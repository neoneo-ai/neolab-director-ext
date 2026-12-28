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
 *   4. 关键帧抽稀（RDP，0.5°/1mm 容差，恒定轨道只留首帧）+ 数值四舍五入 + 去 easing:null
 *   5. 写 lib/public/motion/<key>.clip.json + index.json 清单（registry 读它，不扫 FBX）
 *
 * 产物（motion/*.clip.json + index.json，~0.5MB）**随仓库入库**——克隆即用，使用者不用再下载
 * FBX 或跑本脚本；FBX 原件（各 ~34MB）不进仓库（Mixamo 授权仅限个人使用）。新增动画时才需要
 * 下载 FBX 放 models/ 再跑一次。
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

/** packKey → 中文显示名（面板 / LLM 提示用；key 仍用 packKey_glb 保证唯一） */
const PACK_LABELS = {
  boxing: '拳击',
  pointing: '指向',
  punchingbag: '打沙袋',
  sittingidle: '坐姿待机',
  sittingtalking: '坐姿说话',
  standup: '起身',
  waving: '挥手',
  jumpingjacks: '开合跳',
  sneakingforward: '潜行',
  clapping: '鼓掌',
  sidekick: '侧踢',
  throw: '投掷',
  ymcadance: 'YMCA舞',
  twistdance: '扭扭舞',
  mmakick: 'MMA踢',
  chapagiratoria: '卡波耶拉回旋',
  kipup: '弹kick-up',
  martelo2: '锤击',
  pushup: '俯卧撑',
  running: '跑步',
  standingaimidle01: '射箭待机',
  swimming: '游泳',
  punchtoelbowcombo: '肘膝组合',
  fightidle: '格斗待机',
  standingaimrecoil: '射箭后坐',
  armada: 'Armada 舞',
  shrugging: '耸肩',
  armstretching: '伸臂拉伸',
  yawn: '打哈欠',
  /* 新增批（复杂 / AIGC 引导向） */
  beckoning: '招手',
  flair: '霹雳舞花式',
  hiphopdancing: '嘻哈舞',
  hurricanekick: '旋风踢',
  'quick-formal-bow': '正式鞠躬',
  salute: '军礼',
  startplank: '平板支撑',
  thinking: '思考',
  thankful: '感恩',
  cheering: '欢呼',
  cartwheel: '侧手翻',
  'sprint-to-wall-climb': '冲刺攀墙',
  'great-sword-slash': '巨剑连斩',
  'strut-walking': '昂首阔步',
  'aerial-evade': '空中规避',
};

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
  /* 单位：按 hips rest 高度推「源单位/米」。Mixamo FBX 各文件尺度不一（旧批 hips≈100=cm，
     新批 hips≈10=dm），硬编码 100 会把新批压陷进地板。hips rest 应≈1m，故 unitComp=hipsWorldY。 */
  object.updateMatrixWorld(true);
  const hips = bones.find((b) => /Hips$/i.test(b.name));
  let unitComp = 100;
  if (hips) {
    const y = hips.getWorldPosition(new THREE.Vector3()).y;
    if (y > 1e-3) unitComp = y;
  }
  return { key: packKey, animations: [renamed], unitComp, bones, restQuats, root: object };
}

/**
 * 关键帧抽稀（RDP，按播放端采样口径评估误差）：
 *   - 恒定轨道 → 只留首帧（很多骨骼整段不动，30fps 密帧全是重复值）
 *   - 其余 → 递归剔除「相邻保留帧插值能复现到容差内」的中间帧
 * 四元数按 slerp 误差（度）/ 位置按线性误差（毫米）评估。
 */
function decimateKeyframes(keys, channel, { quatDeg = 0.5, posMm = 1 } = {}) {
  const n = keys.length;
  if (n <= 2) return keys;
  const tol = channel === 'quaternion' ? quatDeg : posMm;

  const errOf = (a, b, t) => {
    const span = b.time - a.time;
    const alpha = span > 0 ? (t.time - a.time) / span : 0;
    if (channel === 'quaternion') {
      const qa = new THREE.Quaternion(a.value[0], a.value[1], a.value[2], a.value[3]);
      const qb = new THREE.Quaternion(b.value[0], b.value[1], b.value[2], b.value[3]);
      const q = qa.clone().slerp(qb, alpha);
      const qt = new THREE.Quaternion(t.value[0], t.value[1], t.value[2], t.value[3]);
      const dot = Math.min(1, Math.abs(q.dot(qt)));
      return (Math.acos(dot) * 2 * 180) / Math.PI;
    }
    let mm = 0;
    for (let c = 0; c < t.value.length; c++) {
      const v = a.value[c] * (1 - alpha) + b.value[c] * alpha;
      mm = Math.max(mm, Math.abs(t.value[c] - v) * 1000);
    }
    return mm;
  };

  /* 恒定轨道：整轨偏离首帧都不超过容差 → 只留首帧 */
  let maxDev = 0;
  for (let i = 1; i < n; i++) maxDev = Math.max(maxDev, errOf(keys[0], keys[0], keys[i]));
  if (maxDev <= tol) return [keys[0]];

  const keep = new Uint8Array(n);
  keep[0] = 1;
  keep[n - 1] = 1;
  const stack = [[0, n - 1]];
  while (stack.length) {
    const [i, j] = stack.pop();
    let worst = -1;
    let wi = -1;
    for (let k = i + 1; k < j; k++) {
      const e = errOf(keys[i], keys[j], keys[k]);
      if (e > worst) { worst = e; wi = k; }
    }
    if (worst > tol && wi > 0) {
      keep[wi] = 1;
      stack.push([i, wi], [wi, j]);
    }
  }
  const out = [];
  for (let i = 0; i < n; i++) if (keep[i]) out.push(keys[i]);
  return out;
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const target = await loadCanonicalTarget();
  const fbxFiles = fs.readdirSync(modelsDir).filter((f) => /\.fbx$/i.test(f)).sort();
  console.log(`baking ${fbxFiles.length} FBX → ${path.relative(process.cwd(), outDir)}`);

  /* 增量：读现有 index，保留未在本次重烘的条目（不必为加一条而恢复全部 FBX） */
  let existing = [];
  try { existing = JSON.parse(fs.readFileSync(path.join(outDir, 'index.json'), 'utf8')).clips ?? []; } catch { existing = []; }
  const byFile = new Map(existing.map((c) => [c.file, c]));
  const clips = [];
  for (const file of fbxFiles) {
    const srcChar = await loadFBXPack(file);
    if (!srcChar) { console.log(`  ${file}: 无有效动画，跳过`); continue; }
    const packKey = srcChar.key;
    const key = `${packKey}_glb`;
    const result = makeGlbClip(srcChar, key, target, { id: `glb-${packKey}-${key}`, name: packKey });
    if (!result) { console.log(`  ${file}: makeGlbClip 返回 null，跳过`); continue; }
    const clip = result.clip;
    /* 体积压缩：抽稀（0.5° / 1mm 容差）→ 数值四舍五入（时间 4 位、值 5 位）→ 去掉 easing:null 键 */
    const round = (v, d) => { const m = 10 ** d; return Math.round(v * m) / m; };
    let keysBefore = 0;
    let keysAfter = 0;
    for (const t of clip.tracks) {
      keysBefore += t.keys.length;
      t.keys = decimateKeyframes(t.keys, t.channel);
      keysAfter += t.keys.length;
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
    byFile.delete(outFile);
    clips.push({
      file: outFile,
      key,
      label: PACK_LABELS[packKey] ?? packKey,
      group: animGroup(packKey),
      cyclical: isCyclicalAnim(packKey),
      character: packKey,
      duration: Number(clip.duration.toFixed(3)),
      tracks: clip.tracks.length,
    });
    console.log(`  ${file} → ${outFile}  ${sizeKb} KB, ${clip.duration.toFixed(2)}s, ${clip.tracks.length} tracks, keys ${keysBefore}→${keysAfter}`);
  }

  /* 保留未重烘的既有条目 */
  for (const c of byFile.values()) clips.push(c);
  fs.writeFileSync(path.join(outDir, 'index.json'), JSON.stringify({ version: 1, clips }, null, 2));
  console.log(`\nindex.json: ${clips.length} clips`);
}

main().catch((e) => { console.error(e); process.exit(1); });
