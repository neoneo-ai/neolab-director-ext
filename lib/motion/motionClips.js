/**
 * motionClips.js —— 动作原语 → 可复用动作片段（纯数据 Clip）。
 *
 * 原语（MOTION）是「曲线已烘进姿态」的密帧源；这里把一段原语采样成 Clip（poseKeys），
 * 供时间轴泳道直接挂用（循环 / 变速 / 多角色叠加），不必经 LLM 现写节拍——
 * 与 scriptAnim 的分工：scriptAnim 吃 LLM 意图写多拍脚本，这里把单原语做成可复用片段。
 *
 * 循环口径：周期原语（rate 有定义）取整周期（u=0 与 u=1 同姿）→ 泳道循环无缝回绕；
 * 单次手势（无 rate）回整段动作，默认不循环（循环会跳回起点）。
 *
 * poseKeys 形状与 clip.js 一致：{ time, pose: { [骨骼短名]: { position, quaternion } }, easing }。
 */
import { MOTION, motionPose } from './primitives.js';
import { Euler, Quaternion } from 'three';

const _euler = new Euler();
const _quat = new Quaternion();
const rad = (d) => (Number(d) || 0) * Math.PI / 180;

/** 欧拉度 → 四元数（与 poseController.applyPresetShape 同口径：rotation.set(X,Y,Z) 默认 XYZ 序） */
function degToQuat(deg) {
  _euler.set(rad(deg[0]), rad(deg[1]), rad(deg[2]), 'XYZ');
  _quat.setFromEuler(_euler);
  return [_quat.x, _quat.y, _quat.z, _quat.w];
}

let nextClipId = 0;

/** 原语是否周期动作（可无缝循环） */
export function isCyclicalClip(key) {
  return MOTION[key]?.rate !== undefined;
}

/**
 * 把一段原语采样成可复用动作片段。
 * @param {string} key MOTION 的键
 * @param {object} opts { seconds, speed, amp, fps }
 *   seconds 周期原语缺省取整周期（1/(speed*rate)），单次原语缺省 2s。
 * @returns {object|null} Clip（纯数据）；原语不存在 null
 */
export function makeMotionClip(key, opts = {}) {
  const def = MOTION[key];
  if (!def) return null;
  const speed = Number.isFinite(Number(opts.speed)) ? Math.min(3, Math.max(0.25, Number(opts.speed))) : 1;
  const amp = Number.isFinite(Number(opts.amp)) ? Math.min(1, Math.max(0, Number(opts.amp))) : 0.8;
  const cyclical = def.rate !== undefined;
  let seconds = Number(opts.seconds);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    seconds = cyclical ? 1 / (speed * (def.rate ?? 1)) : 2;
  }
  if (cyclical) {
    /* 整周期：u=0 与 u=1 同姿，泳道循环无缝 */
    const cycles = Math.max(1, Math.round(seconds * speed * (def.rate ?? 1)));
    seconds = cycles / (speed * (def.rate ?? 1));
  }
  const fps = Number.isFinite(Number(opts.fps)) ? Math.min(60, Math.max(8, Number(opts.fps))) : 24;
  const n = Math.max(2, Math.round(seconds * fps) + 1);
  const poseKeys = [];
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1);
    const frame = motionPose(key, u, { seconds, speed, amp });
    if (!frame) continue;
    /* poseKeys 的记录形状 = { [骨骼短名]: { quaternion } }（clip.js 口径）；
       原语给的是欧拉度，这里换算成四元数，否则播放器解析不到姿势通道、骨骼不动 */
    const pose = {};
    for (const [name, deg] of Object.entries(frame.bones ?? {})) {
      if (!Array.isArray(deg)) continue;
      pose[name] = { quaternion: degToQuat(deg) };
    }
    if (Array.isArray(frame.hips)) pose.Hips = { quaternion: degToQuat(frame.hips) };
    if (!Object.keys(pose).length) continue;
    poseKeys.push({ time: u * seconds, pose, easing: 'linear' });
  }
  if (!poseKeys.length) return null;
  nextClipId += 1;
  return {
    id: `motion-${key}-${nextClipId}`,
    name: `${def.label}${cyclical ? '（循环）' : ''}`,
    duration: seconds,
    tracks: [],
    poseKeys,
    source: { type: 'motion', key, cyclical },
  };
}

/** 片段词表：给控件 / LLM 挑原语用（哪些可无缝循环、建议时长） */
export function motionClipMeta() {
  return Object.entries(MOTION).map(([key, def]) => {
    const cyclical = def.rate !== undefined;
    const speed = 1;
    return {
      key,
      label: def.label,
      group: def.group,
      cyclical,
      seconds: cyclical ? +(1 / (speed * (def.rate ?? 1))).toFixed(2) : 2,
    };
  });
}