/**
 * clipBake.mjs —— 动画烘焙共享库（bakeMotionClips.mjs / motionFromVideo.mjs 共用）。
 *
 * 为什么抽出来：FBX 烘焙与视频（m2mr）GLB 烘焙走同一条 canonical 流水线 ——
 *   加载源骨架 → makeGlbClip 世界空间 delta 重定向到 bodyMale → 关键帧抽稀 + 四舍五入压缩
 *   → 写 <name>.clip.json → 合并 motion/index.json。改烘焙口径只改这一处。
 *
 * 顶部 Node polyfill（self/window/document/Image）必须先于 three loaders 就位：
 * lib/core/character.js 静态 import GLTFLoader/FBXLoader，加载器 parse 也用 DOM 构造器 ——
 * 所以 three 相关一律动态 import（polyfill 之后）再转出，消费方静态 import 本文件即可。
 */
import fs from 'node:fs';
import path from 'node:path';

/* ── Node polyfill：FBXLoader/GLTFLoader 需要的浏览器全局（与原 bakeMotionClips 同口径） ── */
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
const clipRegistry = await import('../lib/motion/clipRegistry.js');

export const animGroup = clipRegistry.animGroup;
export const isCyclicalAnim = clipRegistry.isCyclicalAnim;

/** 去 mixamorig 前缀 → 短名（"mixamorig1Hips" → "Hips"） */
function shortBoneName(n) { return String(n ?? '').replace(/^mixamorig\d*[:._\-]*/i, ''); }

/** 文件名 → clip 键（去扩展名 / 小写 / 去空白与非法字符："Sitting Idle.fbx" → "sittingidle"） */
export function clipKeyOf(file) {
  return String(file ?? '')
    .replace(/\.[A-Za-z0-9]+$/, '')
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '');
}

/**
 * 选主动画：先滤掉无 tracks 的与 <0.3s 的姿势捕获（Mixamo 导出的 sad_pose 这类，
 * 当可播放片段会一闪而过），再取最长。Mixamo FBX（单条 "mixamo.com"）与
 * m2mr GLB 都适用；全被滤光时退回「有 tracks 的最长」，一条不剩回 null。
 */
export function pickMainAnimation(animations) {
  const withTracks = (animations ?? []).filter((a) => a.tracks?.length > 0);
  if (!withTracks.length) return null;
  const usable = withTracks.filter((a) => (Number(a.duration) || 0) >= 0.3);
  const pool = usable.length ? usable : withTracks;
  return pool.reduce((a, b) => ((Number(b.duration) || 0) > (Number(a.duration) || 0) ? b : a));
}

/** 加载 canonical 目标素体（bodyMale：rest identity + 米制），用于重定向与单位换算 */
export async function loadCanonicalTarget(modelsDir) {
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

/**
 * GLB 源骨架包（m2mr 的 mixamo_character.glb / Blender 扩展导出的素体动画 GLB）。
 *
 * 单位口径与 character.js prepareGltf 同源：unitComp = 1 / 髖骨世界缩放 ——
 * Mixamo 谱系 GLB 的 0.01 缩放挂在 Armature 节点上（ybot：unitComp=100）；
 * 米制导出（Blender glTF 习惯）scale=1 → unitComp=1。两条都落到「局部位置单位/米」。
 */
export async function loadGlbPack(file, opts = {}) {
  const buf = fs.readFileSync(file);
  const gltf = await new Promise((res, rej) =>
    new GLTFLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '', res, rej));
  const object = gltf.scene;
  object.traverse((o) => {
    if (o.isBone) o.name = String(o.name).replace(/^mixamorig\d*[:._\-]+/, 'mixamorig');
  });
  const bones = [];
  object.traverse((o) => { if (o.isBone) bones.push(o); });
  const hips = bones.find((b) => /Hips$/i.test(b.name));
  if (!hips) throw new Error(`GLB 中未找到 Hips 骨骼（需要 Mixamo 骨架）：${file}`);
  const restQuats = new Map();
  for (const b of bones) {
    const s = shortBoneName(b.name);
    if (s && !restQuats.has(s)) restQuats.set(s, b.quaternion.clone());
  }
  object.updateMatrixWorld(true);
  hips.updateWorldMatrix(true, false);
  const scale = hips.getWorldScale(new THREE.Vector3()).x || 1;
  const unitComp = Math.abs(scale - 1) > 1e-3 ? 1 / scale : 1;

  const packKey = opts.key || clipKeyOf(path.basename(file));
  const main = pickMainAnimation(gltf.animations);
  const animations = [];
  if (main) {
    const renamed = main.clone();
    renamed.name = packKey;
    animations.push(renamed);
  }
  return {
    key: packKey, animations, unitComp, bones, restQuats, root: object,
    sourceAnimName: main?.name ?? null,
  };
}

/**
 * FBX 源骨架包（Mixamo 动画包，lib/public/models/*.fbx）。
 *
 * 单位：按 hips rest 世界高度推「源单位/米」。Mixamo FBX 各文件尺度不一（旧批 hips≈100=cm，
 * 新批 hips≈10=dm），硬编码 100 会把新批压陷进地板。hips rest 应≈1m，故 unitComp=hipsWorldY。
 */
export async function loadFBXPack(file, modelsDir) {
  const buf = fs.readFileSync(path.join(modelsDir, file));
  const object = new FBXLoader().parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength), '');
  object.traverse((o) => {
    if (o.isBone) o.name = String(o.name).replace(/^mixamorig\d*[:._\-]*/, 'mixamorig');
  });
  const packKey = clipKeyOf(file);
  const main = pickMainAnimation(object.animations);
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
  object.updateMatrixWorld(true);
  const hips = bones.find((b) => /Hips$/i.test(b.name));
  let unitComp = 100;
  if (hips) {
    const y = hips.getWorldPosition(new THREE.Vector3()).y;
    if (y > 1e-3) unitComp = y;
  }
  return {
    key: packKey, animations: [renamed], unitComp, bones, restQuats, root: object,
    sourceAnimName: main.name,
  };
}

/**
 * 诊断（**不接入烘焙**）：量同一解剖段在源与目标骨架上的 rest 世界长度比。
 *
 * 段：Hips→LeftUpLeg / Hips→RightUpLeg / Hips→Neck 的 rest 世界距离（加载态即 rest，不套
 * 动画；两包骨骼都已 updateMatrixWorld）。返回 median(target_len / src_len) 与各段明细；
 * 源缺任一段 → null。
 *
 * ⚠ 这**不是单位缩放**：量到的是两套骨架的体型比例差（ybot vs bodyMale ~10%）。单位缩放只能
 * 靠 GLB 的 Armature scale 节点（loadGlbPack：1/髖骨世界缩放）或 FBX 的髖高≈1m 假设
 * （loadFBXPack：髖骨 rest 世界 Y）来定。2026-12-31 实测：拿本函数的值覆盖 unitComp 会把
 * ybot 烘成 hips≈94m（正确 1.04m，正确值 100 由 Armature scale 精确给出）——故
 * bakeSourceToClipJson **不**调用它，仅作诊断 / 核对（判据见 tests/motionVideo.test.mjs）。
 */
export function measureUnitCompByLengths(sourceChar, targetChar) {
  const SEGMENTS = [['Hips', 'LeftUpLeg'], ['Hips', 'RightUpLeg'], ['Hips', 'Neck']];
  const shortOf = (b) => String(b?.name ?? '').replace(/^mixamorig\d*[:._\-]*/i, '');
  const worldOf = (pack, short) => {
    const b = (pack.bones ?? []).find((x) => shortOf(x) === short);
    return b ? b.getWorldPosition(new THREE.Vector3()) : null;
  };
  const lensOf = (pack) => {
    pack.root?.updateMatrixWorld(true);
    return SEGMENTS.map(([a, b]) => {
      const pa = worldOf(pack, a);
      const pb = worldOf(pack, b);
      return pa && pb ? pa.distanceTo(pb) : null;
    });
  };
  const srcLens = lensOf(sourceChar);
  const tgtLens = lensOf(targetChar);
  if (srcLens.some((v) => v == null) || tgtLens.some((v) => v == null)) return null;
  const ratios = srcLens.map((s, i) => tgtLens[i] / s);
  const sorted = [...ratios].sort((a, b) => a - b);
  const med = sorted.length % 2 ? sorted[(sorted.length - 1) / 2] : (sorted[sorted.length / 2 - 1] + sorted[sorted.length / 2]) / 2;
  return {
    unitComp: med,
    segments: SEGMENTS.map(([a, b], i) => ({ segment: `${a}->${b}`, src: srcLens[i], tgt: tgtLens[i], ratio: ratios[i] })),
  };
}

/**
 * 关键帧抽稀（RDP，按播放端采样口径评估误差）：
 *   - 恒定轨道 → 只留首帧（很多骨骼整段不动，30fps 密帧全是重复值）
 *   - 其余 → 递归剔除「相邻保留帧插值能复现到容差内」的中间帧
 * 四元数按 slerp 误差（度）/ 位置按线性误差（毫米）评估。
 */
export function decimateKeyframes(keys, channel, { quatDeg = 0.5, posMm = 1 } = {}) {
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

/**
 * 体积压缩：抽稀 → 数值四舍五入 → 去掉 easing:null 键。
 * 默认口径 0.5° / 1mm；传 `maxKb` 时逐级放宽抽稀与小数位，直到 JSON 不超过目标体积。
 */
export function compressClip(clip, opts = {}) {
  const round = (v, d) => { const m = 10 ** d; return Math.round(v * m) / m; };
  const original = (clip.tracks ?? []).map((t) => ({ channel: t.channel, keys: t.keys.map((k) => ({ ...k, value: k.value.slice() })) }));
  const sizeOf = () => JSON.stringify(clip).length / 1024;
  const apply = ({ quatDeg, posMm, decimals }) => {
    for (let i = 0; i < (clip.tracks ?? []).length; i++) {
      const src = original[i];
      const track = clip.tracks[i];
      track.keys = decimateKeyframes(
        src.keys.map((k) => ({ ...k, value: k.value.slice() })),
        src.channel,
        { quatDeg, posMm },
      );
      for (const k of track.keys) {
        k.time = round(k.time, Math.min(4, decimals));
        k.value = k.value.map((v) => round(v, decimals));
        delete k.easing;
      }
    }
  };

  let keysBefore = 0;
  for (const t of original) keysBefore += t.keys.length;
  const ladder = [
    { quatDeg: 0.5, posMm: 1, decimals: 5 },
    { quatDeg: 0.8, posMm: 2, decimals: 4 },
    { quatDeg: 1.2, posMm: 4, decimals: 4 },
    { quatDeg: 2.0, posMm: 8, decimals: 3 },
    { quatDeg: 3.0, posMm: 12, decimals: 3 },
  ];
  let used = ladder[0];
  const maxKb = Number(opts.maxKb) || 0;
  for (const step of ladder) {
    used = step;
    apply(step);
    if (!maxKb || sizeOf() <= maxKb) break;
  }
  if (maxKb && sizeOf() > maxKb) apply(ladder[ladder.length - 1]);
  let keysAfter = 0;
  for (const t of clip.tracks ?? []) keysAfter += t.keys.length;
  return { keysBefore, keysAfter, sizeKb: Number(sizeOf().toFixed(1)), thresholds: used };
}

/**
 * 给 canonical clip 的 Hips/Root 位置加逐帧源片布局偏移。
 * track = {fps, xs[], zs[]}，按 time * fps 线性采样，适合多人视频动态走位。
 */
export function applyRootOffsetTrack(clip, track) {
  const xs = Array.isArray(track?.xs) ? track.xs.map(Number) : [];
  const zs = Array.isArray(track?.zs) ? track.zs.map(Number) : [];
  if (xs.length < 2 || zs.length < 2) return false;
  const bone = (clip.tracks ?? []).find((t) => (t.bone === 'Hips' || t.bone === 'Root') && t.channel === 'position');
  if (!bone?.keys?.length) return false;
  const fps = Number(track?.fps) > 0 ? Number(track.fps) : 30;
  const sample = (arr, time) => {
    const f = Math.max(0, Math.min(arr.length - 1, time * fps));
    const i = Math.floor(f);
    const u = f - i;
    const a = Number(arr[i]) || 0;
    const b = Number(arr[Math.min(arr.length - 1, i + 1)]) || 0;
    return a + (b - a) * u;
  };
  for (const key of bone.keys) {
    key.value[0] += sample(xs, Number(key.time) || 0);
    key.value[2] += sample(zs, Number(key.time) || 0);
  }
  return true;
}

/**
 * 源骨架 → canonical .clip.json 纯数据（与 importThreeClip 输出同形）：
 * makeGlbClip 重定向（含单位换算 + 世界空间 delta 传递）→ compressClip 压缩。
 *
 * @param {object} sourceChar loadGlbPack / loadFBXPack 返回值
 * @param {object} targetChar loadCanonicalTarget 返回值
 * @param {string} packKey clip 键（文件 <packKey>.clip.json，轨道 id glb-<packKey>-<packKey>_glb）
 * @param {object} [opts] { name, originalName, extraSource, rootOffsetTrack, maxClipKb, maxDurationSeconds }
 * @returns {{ out: object, clip: object, keysBefore: number, keysAfter: number } | null}
 */
/**
 * 手指骨旋转重投影到解剖屈伸铰链轴 + ROM 钳制。
 *
 * HaMeR/MANO 的手指旋转在源骨架里逐关节轴不一致（小/遮挡手上 hinge 轴歪斜、符号翻转），
 * 烘到 canonical 素体后把掌心 mesh 撕成风车、指节四散。这里对每根手指骨把局部旋转
 * 只保留绕「骨长轴 × 掌法线」铰链轴的分量（丢掉侧偏/扭转噪声），并按关节钳 ROM：
 * 掌指 ≤90°、指间 ≤110°、末节 ≤75°（拇指另表）。canonical rest 全 identity，
 * 铰链轴由 rest 几何直接算出（骨长轴 × 掌法线 (0,-1,0)），符号取「指尖往掌侧弯」为正。
 */
const FINGER_TRACK_RE = /^(Left|Right)Hand(Index|Middle|Ring|Pinky|Thumb)([123])$/;
const FINGER_ROM = {
  Index: [-10, 90], Middle: [-10, 90], Ring: [-10, 90], Pinky: [-10, 90],
  Thumb: null,
};
const FINGER_ROM_THUMB = { 1: [-40, 70], 2: [-20, 100], 3: [-20, 90] };

export function cleanFingerHinges(clip, target) {
  const bones = target.bones ?? [];
  const byShort = new Map();
  for (const b of bones) byShort.set(b.name.replace(/^mixamorig/, ''), b);
  const restWorld = (b) => {
    let p = b.position.clone();
    let cur = b.parent;
    while (cur && cur !== target.root) { p.add(cur.position); cur = cur.parent; }
    return p;
  };
  let touched = 0;
  for (const track of clip.tracks ?? []) {
    if (track.channel !== 'quaternion') continue;
    const m = FINGER_TRACK_RE.exec(track.bone);
    if (!m) continue;
    const [, , finger, jStr] = m;
    const bone = byShort.get(m[1] + 'Hand' + finger + jStr);
    if (!bone) continue;
    const child = (bone.children ?? []).find((c) => c.isBone);
    const d = child
      ? restWorld(child).sub(restWorld(bone)).normalize()
      : restWorld(bone).sub(restWorld(bone.parent ?? target.root)).normalize();
    const palmN = new THREE.Vector3(0, -1, 0);
    let axis = new THREE.Vector3().crossVectors(d, palmN);
    if (axis.lengthSq() < 1e-8) axis = new THREE.Vector3(0, 0, 1);
    axis.normalize();
    const test = d.clone().applyAxisAngle(axis, Math.PI / 2);
    const sign = test.dot(palmN) > 0 ? 1 : -1; // 正 = 指尖往掌侧弯
    axis = axis.multiplyScalar(sign);
    const rom = finger === 'Thumb' ? FINGER_ROM_THUMB[Number(jStr)] : FINGER_ROM[finger];
    for (const k of track.keys) {
      const v = k.value;
      let w = v[3];
      let x = v[0], y = v[1], z = v[2];
      if (w < 0) { w = -w; x = -x; y = -y; z = -z; }
      const s = 2 * Math.atan2(x * axis.x + y * axis.y + z * axis.z, w);
      const c = Math.max(rom[0], Math.min(rom[1], (s * 180) / Math.PI));
      const half = (c * Math.PI) / 360;
      const sh = Math.sin(half);
      k.value = [axis.x * sh, axis.y * sh, axis.z * sh, Math.cos(half)];
      touched += 1;
    }
  }
  return touched;
}

export function bakeSourceToClipJson(sourceChar, targetChar, packKey, opts = {}) {
  const key = `${packKey}_glb`;
  const result = makeGlbClip(sourceChar, key, targetChar, {
    id: `glb-${packKey}-${key}`,
    name: opts.name ?? packKey,
  });
  if (!result) return null;
  const clip = result.clip;
  if (opts.rootOffsetTrack) applyRootOffsetTrack(clip, opts.rootOffsetTrack);
  cleanFingerHinges(clip, targetChar);
  const { keysBefore, keysAfter } = compressClip(clip, { maxKb: opts.maxClipKb });
  if (opts.maxDurationSeconds) truncateClipJson(clip, opts.maxDurationSeconds);
  const out = {
    id: clip.id,
    name: clip.name,
    duration: Number(clip.duration.toFixed(4)),
    tracks: clip.tracks,
    source: {
      ...(clip.source ?? {}),
      type: 'glb',
      character: packKey,
      originalName: opts.originalName ?? packKey,
      ...(opts.extraSource ?? {}),
    },
  };
  return { out, clip, keysBefore, keysAfter };
}

/**
 * 裁短 canonical clip：末尾超过 `seconds` 的轨道补插一个终止键。
 * 只动 tracks / duration，不重做压缩，适合视频来源的 15s 上限。
 */
export function truncateClipJson(out, seconds) {
  const limit = Number(seconds);
  const original = Number(out.duration) || 0;
  if (!Number.isFinite(limit) || limit <= 0) return original;
  const cut = Math.min(original, limit);
  if (cut >= original - 1e-4) return original;
  const at = Number(cut.toFixed(4));

  const sample = (track, time) => {
    const keys = track.keys;
    if (!keys.length) return null;
    if (time <= keys[0].time) return keys[0].value.slice();
    const last = keys[keys.length - 1];
    if (time >= last.time) return last.value.slice();
    let lo = 0, hi = keys.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (keys[mid].time <= time) lo = mid; else hi = mid;
    }
    const a = keys[lo], b = keys[hi];
    const span = b.time - a.time;
    const u = span > 0 ? (time - a.time) / span : 0;
    if (track.channel === 'quaternion') {
      const qa = new THREE.Quaternion(a.value[0], a.value[1], a.value[2], a.value[3]);
      const qb = new THREE.Quaternion(b.value[0], b.value[1], b.value[2], b.value[3]);
      const q = qa.slerp(qb, u);
      return [q.x, q.y, q.z, q.w];
    }
    return a.value.map((v, i) => v + (b.value[i] - v) * u);
  };

  let maxTime = 0;
  for (const track of out.tracks ?? []) {
    const keys = track.keys ?? [];
    if (!keys.length) continue;
    const maxKey = keys[keys.length - 1].time;
    if (maxKey <= at + 1e-4) {
      maxTime = Math.max(maxTime, maxKey);
      continue;
    }
    const value = sample(track, at);
    const kept = keys.filter((k) => k.time <= at + 1e-4);
    const last = kept[kept.length - 1];
    if (last && Math.abs(last.time - at) <= 1e-4) {
      last.time = at;
    } else if (value) {
      kept.push({ time: at, value: value.map((v) => Math.round(Number(v) * 1e5) / 1e5), easing: null });
    }
    track.keys = kept;
    maxTime = Math.max(maxTime, kept.length ? kept[kept.length - 1].time : 0);
  }
  out.duration = Number(Math.max(0, Math.min(original, Math.max(cut, maxTime))).toFixed(4));
  return out.duration;
}

/** 写 .clip.json（mkdir -p），返回体积 KB（1 位小数） */
export function writeClipFile(outDir, outFile, out) {
  fs.mkdirSync(outDir, { recursive: true });
  const p = path.join(outDir, outFile);
  fs.writeFileSync(p, JSON.stringify(out));
  return Number((fs.statSync(p).size / 1024).toFixed(1));
}

/**
 * 合并 index.json：新条目在前（同 file 名替换旧条目），本次未烘的既有条目原样保留
 * （增量烘焙不必恢复全部源文件）。返回合并后的完整 clips 数组。
 */
export function updateMotionIndex(outDir, entries) {
  fs.mkdirSync(outDir, { recursive: true });
  const idxFile = path.join(outDir, 'index.json');
  let existing = [];
  try { existing = JSON.parse(fs.readFileSync(idxFile, 'utf8')).clips ?? []; } catch { existing = []; }
  const byFile = new Map(entries.map((e) => [e.file, e]));
  const clips = [...byFile.values()];
  for (const c of existing) if (!byFile.has(c.file)) clips.push(c);
  fs.writeFileSync(idxFile, JSON.stringify({ version: 1, clips }, null, 2));
  return clips;
}