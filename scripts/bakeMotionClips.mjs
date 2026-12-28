/**
 * bakeMotionClips.mjs —— 把 Mixamo FBX 动画预烘成 .clip.json（纯数据，落盘即用）。
 *
 * 用法：node scripts/bakeMotionClips.mjs
 *
 * 为什么烘：FBX 每个 ~34MB（网格+贴图），运行时还要 FBXLoader 解析 + 世界空间 delta 重定向。
 * 烘好后只剩骨骼四元数/位置轨道（几十 KB），运行时直接 fetch JSON → 挂片段。
 *
 * 步骤（每个 lib/public/models/*.fbx）：
 *   1. FBXLoader 解析 → 取第一条有 tracks 的动画（FBX 内部都叫 "mixamo.com"）
 *   2. 骨骼名归一（mixamorig:xxx → mixamorigXxx），动画改名 = 文件名派生 key
 *   3. makeGlbClip 重定向到「canonical 目标」（bodyMale：rest quats 全 identity、米制）
 *      —— 得到与 bodyMale 一致的局部四元数（任何 identity-rest 素体可直接播）
 *   4. 写 lib/public/motion/<key>.clip.json + index.json 清单（registry 读它，不扫 FBX）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/* FBXLoader 在 Node 需要浏览器全局对象 */
globalThis.self = globalThis;
globalThis.window = globalThis;
class FakeElement {
  constructor() { this.style = {}; this._l = {}; }
  addEventListener(t, f) { (this._l[t] ??= []).push(f); }
  removeEventListener() {}
  dispatchEvent() {}
}
globalThis.document = {
  createElement: () => new FakeElement(),
  createElementNS: () => new FakeElement(),
  createTextNode: () => new FakeElement(),
};
class FakeImage extends FakeElement {
  set src(v) { setTimeout(() => this.dispatchEvent?.('load'), 0); }
}
globalThis.Image = FakeImage;

const THREE = await import('three');
const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js');
const { GLTFLoader } = await import('three/addons/loaders/GLTFLoader.js');
const { makeGlbClip } = await import('../lib/motion/motionClips.js');
const { animGroup, isCyclicalAnim } = await import('../lib/motion/clipRegistry.js');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modelsDir = path.join(__dirname, '..', 'lib', 'public', 'models');
const outDir = path.join(__dirname, '..', 'lib', 'public', 'motion');

function shortBoneName(n) { return String(n ?? '').replace(/^mixamorig\d*[:._\-]*/i, ''); }
function packKeyOf(file) { return file.replace(/\.fbx$/i, '').toLowerCase().replace(/\s+/g, ''); }

/** 加载 canonical 目标素体（bodyMale：rest identity + 米制），用于重定向与单位换算 */
async function loadCanonicalTarget() {
  const buf = fs.readFileSync(path.join(modelsDir, 'bodyMale.glb'));
  const gltf = await new Promise((res, rej) =>
    new GLTFLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '', res, rej));
  const bones = [];
  gltf.scene.traverse((o) => {
    if (!o.isBone) return;
    o.name = String(o.name).replace(/^mixamorig\d*[:._\-]+/, 'mixamorig');
    bones.push(o);
  });
  const restQuats = new Map();
  for (const b of bones) {
    const s = shortBoneName(b.name);
    if (s && !restQuats.has(s)) restQuats.set(s, b.quaternion.clone());
  }
  const hips = bones.find((b) => /Hips$/i.test(b.name));
  let unitComp = 1;
  if (hips) {
    hips.updateWorldMatrix(true, false);
    unitComp = 1 / (hips.getWorldScale(new THREE.Vector3()).x || 1);
  }
  return { key: 'bodyMale', unitComp, root: gltf.scene, bones, restQuats };
}

async function loadFBXPack(file) {
  const buf = fs.readFileSync(path.join(modelsDir, file));
  const object = new FBXLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
  object.traverse((o) => {
    if (o.isBone) o.name = String(o.name).replace(/^mixamorig\d*[:._\-]*/, 'mixamorig');
  });
  const packKey = packKeyOf(file);
  const rawAnims = object.animations ?? [];
  const main = rawAnims.find((a) => a.tracks?.length > 0);
  if (!main) return null;
  const renamed = main.clone();
  renamed.name = packKey;
  const bones = [];
  object.traverse((o) => { if (o.isBone) bones.push(o); });
  const restQuats = new Map();
  for (const b of bones) {
    const s = shortBoneName(b.name);
    if (s && !restQuats.has(s)) restQuats.set(s, b.quaternion.clone());
  }
  /* Mixamo FBX：Armature 无缩放（world scale=1）但位置是厘米 → unitComp=100 */
  return { key: packKey, animations: [renamed], unitComp: 100, bones, restQuats, root: object };
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const target = await loadCanonicalTarget();
  const fbxFiles = fs.readdirSync(modelsDir).filter((f) => /\.fbx$/i.test(f)).sort();
  console.log(`baking ${fbxFiles.length} FBX → ${path.relative(process.cwd(), outDir)}`);

  const clips = [];
  for (const file of fbxFiles) {
    const srcChar = await loadFBXPack(file);
    if (!srcChar) { console.log(`  ${file}: 无有效动画，跳过`); continue; }
    const packKey = srcChar.key;
    const key = `${packKey}_glb`;
    const result = makeGlbClip(srcChar, key, target, { id: `glb-${packKey}-${key}`, name: packKey });
    if (!result) { console.log(`  ${file}: makeGlbClip 返回 null，跳过`); continue; }
    const clip = result.clip;
    /* 体积压缩：数值四舍五入（时间 4 位、值 5 位），去掉 easing:null 键 */
    const round = (v, d) => { const m = 10 ** d; return Math.round(v * m) / m; };
    for (const t of clip.tracks) {
      for (const k of t.keys) {
        k.time = round(k.time, 4);
        k.value = k.value.map((v) => round(v, 5));
        if (k.easing === null || k.easing === undefined) delete k.easing;
      }
    }
    /* 纯数据落盘：id/name/duration/tracks/source（与 importThreeClip 输出同形） */
    const out = {
      id: clip.id,
      name: clip.name,
      duration: Number(clip.duration.toFixed(4)),
      tracks: clip.tracks,
      source: { ...(clip.source ?? {}), type: 'glb', character: packKey, originalName: packKey },
    };
    const outFile = `${packKey}.clip.json`;
    fs.writeFileSync(path.join(outDir, outFile), JSON.stringify(out));
    const sizeKb = (fs.statSync(path.join(outDir, outFile)).size / 1024).toFixed(1);
    clips.push({
      file: outFile,
      key,
      label: packKey,
      group: animGroup(packKey),
      cyclical: isCyclicalAnim(packKey),
      character: packKey,
      duration: Number(clip.duration.toFixed(3)),
      tracks: clip.tracks.length,
    });
    console.log(`  ${file} → ${outFile}  ${sizeKb} KB, ${clip.duration.toFixed(2)}s, ${clip.tracks.length} tracks`);
  }

  fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify({ version: 1, clips }, null, 2));
  console.log(`\nindex.json: ${clips.length} clips`);
}

main().catch((e) => { console.error(e); process.exit(1); });
