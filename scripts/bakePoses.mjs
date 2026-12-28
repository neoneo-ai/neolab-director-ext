/**
 * bakePoses.mjs —— 把 Mixamo「姿势」FBX（单帧）转成姿势库场景文件（3dpose.scene/1）。
 *
 * 用法：node scripts/bakePoses.mjs <pose.fbx> [label]
 *
 * Mixamo 的 pose 下载是 1 帧骨架（0.03s @30fps）。这里复用 makeGlbClip 的世界空间 delta
 * 重定向到 canonical（bodyMale：rest identity + 米制），取唯一关键帧的局部四元数作为
 * bones:{短名:{q}}，写 pose-lib/poses/dance/<id>.scene.json 并补 index.json 条目。
 * 数据根同步由外部脚本完成（仓库 pose-lib/ 是源）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

globalThis.self = globalThis;
globalThis.window = globalThis;
class FE { constructor(){this.style={};} addEventListener(){} removeEventListener(){} dispatchEvent(){} }
globalThis.document = { createElement:()=>new FE(), createElementNS:()=>new FE(), createTextNode:()=>new FE() };
class FI extends FE { set src(v){ setTimeout(()=>{},0); } }
globalThis.Image = FI;

const THREE = await import('three');
const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js');
const { makeGlbClip } = await import('../lib/motion/motionClips.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const modelsDir = path.join(root, 'lib', 'public', 'models');
const poseLibDir = path.join(root, 'pose-lib');
const REF_SCENE = path.join(poseLibDir, 'poses', 'calm', 'elvaerwyn-yoga-star-pose-1.scene.json');

function short(n){ return String(n).replace(/^mixamorig\d*[:._\-]*/i, ''); }

const [, , fbxArg, labelArg] = process.argv;
if (!fbxArg) { console.error('用法：node scripts/bakePoses.mjs <pose.fbx> [label]'); process.exit(1); }
const fbxPath = path.resolve(fbxArg);
const label = labelArg ?? path.basename(fbxPath).replace(/\.fbx$/i, '');
const id = label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'mixamo-pose';

// canonical target bodyMale
const gb = fs.readFileSync(path.join(modelsDir, 'bodyMale.glb'));
const body = await new Promise((res, rej) => new GLTFLoader().parse(gb.buffer.slice(gb.byteOffset, gb.byteOffset + gb.byteLength), '', res, rej));
const tb = [];
body.scene.traverse((o) => { if (o.isBone) { o.name = String(o.name).replace(/^mixamorig\d*[:._\-]+/, 'mixamorig'); tb.push(o); } });
const target = { key: 'bodyMale', unitComp: 1, root: body.scene, bones: tb };

// pose fbx
const pb = fs.readFileSync(fbxPath);
const fbx = new FBXLoader().parse(pb.buffer.slice(pb.byteOffset, pb.byteOffset + pb.byteLength), '');
fbx.traverse((o) => { if (o.isBone) o.name = String(o.name).replace(/^mixamorig\d*[:._\-]*/, 'mixamorig'); });
const anim = (fbx.animations ?? []).find((a) => a.tracks?.length > 0);
if (!anim) { console.error('无有效动画/姿势'); process.exit(1); }
anim.name = 'pose';
const sb = []; fbx.traverse((o) => { if (o.isBone) sb.push(o); });
const rq = new Map();
for (const b of sb) { const s = short(b.name); if (s && !rq.has(s)) rq.set(s, b.quaternion.clone()); }

const { clip } = makeGlbClip({ key: id, animations: [anim], unitComp: 100, root: fbx, bones: sb, restQuats: rq }, 'pose_glb', target);

// bones: { short: { q } } from single frame
const bones = {};
let hipsPos = [0, 1, 0];
for (const t of clip.tracks) {
  const k = t.keys[0];
  if (t.channel === 'quaternion') bones[t.bone] = { q: [k.value[0], k.value[1], k.value[2], k.value[3]] };
  if (t.bone === 'Hips' && t.channel === 'position') hipsPos = [k.value[0], k.value[1], k.value[2]];
}

// reuse rig block from reference bodyMale scene
const ref = JSON.parse(fs.readFileSync(REF_SCENE, 'utf8'));
const refRig = ref.subjects.find((s) => s.kind === 'rig');

const scene = {
  format: '3dpose.scene/1',
  meta: {
    id, key: id, label,
    categories: ['Mixamo', 'dance'],
    tags: ['mixamo', 'pose', 'dance'],
    notes: `Mixamo 单帧姿势导入（${path.basename(fbxPath)}）：世界空间 delta 重定向到 canonical 后取唯一关键帧。`,
    source: { type: 'mixamo-pose', url: null, image: null, license: 'Mixamo（个人使用）' },
    author: 'Mixamo',
    charKey: 'bodyMale',
    peopleCount: 1, propCount: 0, imageCount: 0, locationCount: 0,
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  },
  view: ref.view,
  subjects: [{
    kind: 'rig', id: 'rig-1', label: '标准男性素体（CC0）', personIndex: 0, charKey: 'bodyMale',
    rig: refRig.rig,
    bones,
    root: { position: hipsPos, rotationY: 0, groundShift: 0 },
    derived: refRig.derived ?? {},
    /* 库校验要「基座 → { bones, root, rig }」：骨骼表直接放条目层会被 reindex 整条剔掉 */
    posesByChar: { bodyMale: { bones }, bodyFemale: { bones } },
  }],
};

const relPath = `poses/dance/${id}.scene.json`;
fs.mkdirSync(path.join(poseLibDir, 'poses', 'dance'), { recursive: true });
fs.writeFileSync(path.join(poseLibDir, relPath), JSON.stringify(scene, null, 2));

// append index entry
const idxPath = path.join(poseLibDir, 'index.json');
const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
const entry = {
  id, label, path: relPath, kind: 'scene',
  people: 1, props: 0, locations: 0, locationScale: null,
  categories: ['Mixamo', 'dance'], groups: ['other'],
  tags: ['mixamo', 'pose', 'dance'], charKey: 'bodyMale', gender: 'female',
  bones: Object.keys(bones).length, boneCount: refRig.rig.boneCount,
  source: 'mixamo-pose', sourceUrl: null, sourceImage: null, preview: null,
  updatedAt: new Date().toISOString(),
};
idx.entries = (idx.entries ?? []).filter((e) => e.id !== id);
idx.entries.push(entry);
idx.count = idx.entries.length;
fs.writeFileSync(idxPath, JSON.stringify(idx, null, 2));
console.log(`wrote ${relPath} + index entry (${Object.keys(bones).length} bones)`);
