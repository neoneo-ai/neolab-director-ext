/**
 * clipQa.mjs —— canonical 动作片段数值质检（烘后闸门，2026-12-31 接入）。
 *
 * 烘焙链（motionFromVideo / bakeMotionClips）产出 .clip.json 后、进 index.json 前过一遍：
 *   - hard fail（拒收，不进 index）：NaN/Inf、炸骨（>60°/帧）、瞬移（Hips >0.5m/帧）
 *   - warn（不阻断，打印报告）：hip pop（Hips 二阶差分 >0.1 m/frame²）、
 *     foot skate 代理（FK 踝世界 Y <0.12m 且水平速度 >1.5 m/s，报帧段）
 *   - info（打印供趋势对比）：腿抖动指标（PR #11 口径：4 根腿骨逐帧角二阶差分 median）
 *
 * FK 重放：loadCanonicalTarget（bodyMale，rest identity + 米制）建骨骼层级，按 fps 采样
 * 轨道（quaternion slerp / position lerp，与 clipBake.truncateClipJson 的 sample 同口径），
 * updateMatrixWorld 后取骨世界位置 —— 与播放端 ClipPlayer 同一套语义。重放完恢复 rest，
 * 同一 target 可复用于多条 clip。
 *
 * 阈值是初始值：全量存量 clip 跑一遍（npm run motion:qa）标定后微调。
 *
 * 跑法：node scripts/clipQa.mjs <clip.json> [...]（缺省 = lib/public/motion/*.clip.json 全量）
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadCanonicalTarget } from './clipBake.mjs';
import * as THREE from 'three';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MODELS_DIR = path.join(HERE, '..', 'lib', 'public', 'models');
const MOTION_DIR = path.join(HERE, '..', 'lib', 'public', 'motion');

/* 阈值（初始值，全量存量标定后微调） */
const EXPLOSION_DEG = 60;      // 炸骨：任一骨逐帧四元数角增量 > 60°/帧
const TELEPORT_M = 0.5;        // 瞬移：Hips 位置逐帧增量 > 0.5m
const HIP_POP_M2 = 0.1;        // hip pop：Hips 二阶差分 > 0.1 m/frame²
const ANKLE_GROUND_Y = 0.12;   // foot skate：踝世界 Y 低于此值视为贴地
const SKATE_SPEED = 1.5;       // foot skate：贴地时水平速度 > 1.5 m/s
const LEG_BONES = ['LeftUpLeg', 'LeftLeg', 'RightUpLeg', 'RightLeg'];

/** 去 mixamorig 前缀 → 短名（与 clipBake / motionClips 同规则） */
function shortBoneName(n) { return String(n ?? '').replace(/^mixamorig\d*[:._\-]*/i, ''); }

function median(arr) {
  const s = [...arr].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
}

/** 轨道在时刻 t 的采样值（quaternion slerp / position lerp；与 truncateClipJson.sample 同口径） */
function sampleTrack(track, time) {
  const keys = track.keys ?? [];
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
}

/** 轨道按 fps 逐帧采样成 Quaternion[] / Vector3[] */
function sampleSeries(track, fps, duration) {
  const n = Math.max(2, Math.round(duration * fps) + 1);
  const out = [];
  for (let i = 0; i < n; i++) {
    const val = sampleTrack(track, i / fps);
    if (!val) continue;
    out.push(track.channel === 'quaternion'
      ? new THREE.Quaternion(val[0], val[1], val[2], val[3])
      : new THREE.Vector3(val[0], val[1], val[2]));
  }
  return out;
}

let cachedTarget = null;
async function getTarget() {
  if (!cachedTarget) cachedTarget = await loadCanonicalTarget(MODELS_DIR);
  return cachedTarget;
}

/**
 * FK 重放：按 fps 把 clip 写到骨骼上，逐帧记录 Hips / 踝骨世界位置。
 * 结束恢复 rest 变换（同一 target 可复用于多条 clip / 后续烘焙）。
 */
async function fkFrames(clip, target, fps) {
  const boneMap = new Map();
  for (const b of target.bones) {
    const s = shortBoneName(b.name);
    if (s && !boneMap.has(s)) boneMap.set(s, b);
  }
  const restPos = new Map(), restQuat = new Map();
  for (const [s, b] of boneMap) {
    restPos.set(s, b.position.clone());
    restQuat.set(s, b.quaternion.clone());
  }
  const qTracks = new Map(), pTracks = new Map();
  for (const t of clip.tracks ?? []) {
    if (t.channel === 'quaternion') qTracks.set(t.bone, t);
    else if (t.channel === 'position') pTracks.set(t.bone, t);
  }
  const duration = Number(clip.duration) || 0;
  const n = Math.max(2, Math.round(duration * fps) + 1);
  const frames = [];
  for (let i = 0; i < n; i++) {
    const time = i / fps;
    for (const [s, b] of boneMap) {
      const qt = qTracks.get(s);
      if (qt) {
        const v = sampleTrack(qt, time);
        if (v) b.quaternion.set(v[0], v[1], v[2], v[3]);
      } else {
        b.quaternion.copy(restQuat.get(s));
      }
      const pt = pTracks.get(s);
      if (pt) {
        const v = sampleTrack(pt, time);
        if (v) b.position.set(v[0], v[1], v[2]);
      } else {
        b.position.copy(restPos.get(s));
      }
    }
    target.root.updateMatrixWorld(true);
    const rec = { hips: null, feet: {} };
    const hips = boneMap.get('Hips');
    if (hips) rec.hips = hips.getWorldPosition(new THREE.Vector3());
    for (const side of ['Left', 'Right']) {
      const foot = boneMap.get(`${side}Foot`);
      if (foot) rec.feet[side] = foot.getWorldPosition(new THREE.Vector3());
    }
    frames.push(rec);
  }
  /* 恢复 rest（矩阵同步，供后续消费方） */
  for (const [s, b] of boneMap) {
    b.position.copy(restPos.get(s));
    b.quaternion.copy(restQuat.get(s));
  }
  target.root.updateMatrixWorld(true);
  return frames;
}

/**
 * 质检一条 canonical clip。
 * @param {object} clipJson .clip.json 解析结果（纯数据）
 * @param {object} [opts] { fps = 30, target = loadCanonicalTarget 结果（缺省自加载） }
 * @returns {{ ok: boolean, hard: object[], warn: object[], info: object }}
 */
export async function qaClip(clipJson, { fps = 30, target = null } = {}) {
  const tracks = Array.isArray(clipJson?.tracks) ? clipJson.tracks : [];
  const hard = [];
  const warn = [];

  /* 时长：clip.duration 与各轨道末键时间的最大值 */
  let duration = Number(clipJson?.duration) || 0;
  for (const t of tracks) {
    for (const k of t.keys ?? []) duration = Math.max(duration, Number(k.time) || 0);
  }

  /* 1. NaN/Inf（含 time）——坏数据不再往下走 */
  const nanHits = [];
  for (const t of tracks) {
    (t.keys ?? []).forEach((k, i) => {
      if (!Number.isFinite(k.time)) nanHits.push(`${t.bone}.${t.channel}#${i} time=${k.time}`);
      for (let c = 0; c < (k.value ?? []).length; c++) {
        if (!Number.isFinite(k.value[c])) nanHits.push(`${t.bone}.${t.channel}#${i} value[${c}]=${k.value[c]}`);
      }
    });
  }
  if (nanHits.length) {
    hard.push({
      check: 'nan',
      detail: `${nanHits.length} 处非有限值：${nanHits.slice(0, 3).join('；')}${nanHits.length > 3 ? ' …' : ''}`,
    });
    return { ok: false, hard, warn, info: { duration, fps, tracks: tracks.length } };
  }

  /* 2. 炸骨：任一骨逐帧四元数角增量 > 60°/帧 */
  const quatSeries = new Map();
  for (const t of tracks) {
    if (t.channel !== 'quaternion') continue;
    const series = sampleSeries(t, fps, duration);
    quatSeries.set(t.bone, series);
    let maxDeg = 0, maxFrame = -1;
    for (let i = 1; i < series.length; i++) {
      const deg = series[i].angleTo(series[i - 1]) * 180 / Math.PI;
      if (deg > maxDeg) { maxDeg = deg; maxFrame = i; }
    }
    if (maxDeg > EXPLOSION_DEG) {
      hard.push({ check: 'explosion', bone: t.bone, frame: maxFrame, detail: `${maxDeg.toFixed(1)}°/frame @f${maxFrame}` });
    }
  }

  /* 3+4. Hips 瞬移 / hip pop（canonical 父链 identity，Hips 局部位置即世界位置） */
  const hipsTrack = tracks.find((t) => t.bone === 'Hips' && t.channel === 'position')
    ?? tracks.find((t) => t.bone === 'Root' && t.channel === 'position');
  if (hipsTrack) {
    const series = sampleSeries(hipsTrack, fps, duration);
    let maxStep = 0, stepFrame = -1;
    for (let i = 1; i < series.length; i++) {
      const d = series[i].distanceTo(series[i - 1]);
      if (d > maxStep) { maxStep = d; stepFrame = i; }
    }
    if (maxStep > TELEPORT_M) {
      hard.push({ check: 'teleport', bone: hipsTrack.bone, frame: stepFrame, detail: `${maxStep.toFixed(2)}m/帧 @f${stepFrame}` });
    }
    let maxPop = 0, popFrame = -1;
    for (let i = 1; i + 1 < series.length; i++) {
      const a = series[i - 1], b = series[i], c = series[i + 1];
      const d = Math.hypot(a.x - 2 * b.x + c.x, a.y - 2 * b.y + c.y, a.z - 2 * b.z + c.z);
      if (d > maxPop) { maxPop = d; popFrame = i; }
    }
    if (maxPop > HIP_POP_M2) {
      warn.push({ check: 'hipPop', bone: hipsTrack.bone, frame: popFrame, detail: `${maxPop.toFixed(3)} m/frame² @f${popFrame}` });
    }
  }

  /* 5. foot skate 代理（FK 重放；有 hard fail 时跳过——拒收的 clip 不必再查运动质量） */
  if (!hard.length) {
    const tgt = target ?? (await getTarget());
    const frames = await fkFrames(clipJson, tgt, fps);
    for (const side of ['Left', 'Right']) {
      const ranges = [];
      let runStart = -1;
      for (let i = 1; i < frames.length; i++) {
        const p = frames[i].feet[side], q = frames[i - 1].feet[side];
        if (!p || !q) continue;
        const near = p.y < ANKLE_GROUND_Y;
        const speed = Math.hypot(p.x - q.x, p.z - q.z) * fps;
        if (near && speed > SKATE_SPEED) {
          if (runStart < 0) runStart = i - 1;
        } else if (runStart >= 0) {
          ranges.push([runStart, i - 1]);
          runStart = -1;
        }
      }
      if (runStart >= 0) ranges.push([runStart, frames.length - 1]);
      if (ranges.length) {
        warn.push({
          check: 'footSkate', side,
          detail: ranges.map(([a, b]) => (a === b ? `f${a}` : `f${a}-${b}`)).join(', '),
        });
      }
    }
  }

  /* 6. 腿抖动指标（info，PR #11 口径） */
  const legJitter = {};
  for (const bone of LEG_BONES) {
    const series = quatSeries.get(bone);
    if (!series || series.length < 3) continue;
    const omega = [];
    for (let i = 1; i < series.length; i++) omega.push(series[i].angleTo(series[i - 1]) * 180 / Math.PI);
    const accel = [];
    for (let i = 1; i < omega.length; i++) accel.push(Math.abs(omega[i] - omega[i - 1]));
    legJitter[bone] = median(accel);
  }

  const info = {
    duration: Number(duration.toFixed(3)),
    fps,
    frames: Math.max(2, Math.round(duration * fps) + 1),
    tracks: tracks.length,
    keys: tracks.reduce((s, t) => s + (t.keys?.length ?? 0), 0),
    legJitter,
  };
  return { ok: hard.length === 0, hard, warn, info };
}

/** 报告文本（motionFromVideo 集成用：hard + warn 全列） */
export function formatQa(outFile, qa) {
  const lines = [`QA ${outFile}: ${qa.ok ? 'ok' : 'HARD FAIL'}${qa.warn.length ? `（${qa.warn.length} warn）` : ''}`];
  for (const h of qa.hard) lines.push(`  hard ${h.check}${h.bone ? ` ${h.bone}` : ''}: ${h.detail}`);
  for (const w of qa.warn) lines.push(`  warn ${w.check}${w.side ? ` ${w.side}` : ''}${w.bone ? ` ${w.bone}` : ''}: ${w.detail}`);
  return lines.join('\n');
}

function printReport(name, qa) {
  const { info } = qa;
  console.log(`[${qa.ok ? 'OK ' : 'FAIL'}] ${name}  ${info.duration.toFixed(2)}s  ${info.frames}f @${info.fps}fps  ${info.tracks} tracks / ${info.keys} keys`);
  for (const h of qa.hard) console.log(`  hard  ${h.check}${h.bone ? ` ${h.bone}` : ''}: ${h.detail}`);
  for (const w of qa.warn) console.log(`  warn  ${w.check}${w.side ? ` ${w.side}` : ''}${w.bone ? ` ${w.bone}` : ''}: ${w.detail}`);
  const j = info.legJitter ?? {};
  if (Object.keys(j).length) {
    const vals = Object.values(j);
    console.log(`  info  legJitter median-of-medians ${median(vals).toFixed(3)} deg/frame²  ${Object.entries(j).map(([b, v]) => `${b} ${v.toFixed(2)}`).join('  ')}`);
  }
}

async function main() {
  const args = process.argv.slice(2).filter((a) => !a.startsWith('--'));
  let files = args;
  if (!files.length) {
    files = fs.readdirSync(MOTION_DIR)
      .filter((f) => f.endsWith('.clip.json'))
      .sort()
      .map((f) => path.join(MOTION_DIR, f));
  }
  if (!files.length) { console.error('没有待检的 clip 文件'); process.exit(2); }
  let bad = 0;
  for (const file of files) {
    let clip;
    try {
      clip = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (e) {
      console.error(`[FAIL] ${path.basename(file)}  读取/解析失败：${e.message}`);
      bad++;
      continue;
    }
    const qa = await qaClip(clip);
    printReport(path.basename(file), qa);
    if (!qa.ok) bad++;
  }
  if (bad) {
    console.error(`\n${bad}/${files.length} 个 clip 有 hard fail（拒收口径）`);
    process.exit(1);
  }
  console.log(`\n${files.length} 个 clip 全部通过（warn 不阻断）`);
}

if (process.argv[1]) {
  const invoked = pathToFileURL(path.resolve(process.argv[1])).href;
  if (invoked === import.meta.url) main().catch((e) => { console.error(e); process.exit(1); });
}