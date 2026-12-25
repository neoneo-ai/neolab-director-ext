/**
 * 四元数运算 —— 时间轴层的旋转数学。
 *
 * ## 为什么时间轴目录里只有本文件 import three
 *
 * `clip.js` 的规矩是「纯数据、不 import three」，那条规矩真正要保住的东西是
 * 「轨道编解码在浏览器与 Node 必须一字不差」（否则浏览器导出的时间轴脚本读不懂）。
 * 但**球面插值**属于数学库，不属于渲染层：three 的 `Quaternion#slerp` 已经把最容易写错的
 * 边界处理完了——
 *   · 最短路径（`q` 与 `-q` 表示同一个旋转，不能绕 360°）
 *   · `dot ≈ 1` 时的退化（内部退成线性插值，不会 0/0）
 *   · 结果归一化
 * 自己实现等于把最难测的部分重做一遍。所以这里的取舍是：**纯数据边界靠「只在两个函数里
 * 碰 three」来保住**，而不是靠手写球面插值。three 在 Node 里可直接 import（无 DOM 依赖）。
 *
 * ## 与 ArtCraft 的差异（刻意的修正）
 *
 * ArtCraft 的 lerp 是逐分量线性插值，四元数也被逐分量 lerp 后交给
 * `THREE.Quaternion.set`（`set` 不做归一化）——得到的是非单位四元数，靠密集烘焙的
 * 关键帧把误差摊薄。本项目存的就是骨骼四元数，所以旋转通道必须走 **slerp**。
 *
 * ## 性能约定
 *
 * 播放时每帧要采样 60+ 骨骼的旋转通道，所以本文件的采样路径**零分配**：
 * 复用模块级 scratch 对象，绝不 new Quaternion。
 */

import { Quaternion } from 'three';

/** quaternion 通道的分量数（与 clip.js 的 CHANNEL_SIZE.quaternion 一致） */
export const QUAT_SIZE = 4;

/* 模块级复用对象：采样路径里不分配 */
const QA = new Quaternion();
const QB = new Quaternion();
const TMP_A = [0, 0, 0, 1];
const TMP_B = [0, 0, 0, 1];

/** 非有限数按 0 处理（数据层已校验过，这里是播放路径的兜底） */
const finite = (v) => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** 夹进 [0, 1] */
export function clamp01(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 0;
  return n < 0 ? 0 : n > 1 ? 1 : n;
}

/**
 * 是否为合法四元数（4 个有限分量）。
 * 用于 poseKeys / 关键帧入参校验。
 */
export function isQuatFlat(q) {
  return (
    Array.isArray(q) &&
    q.length === QUAT_SIZE &&
    q.every((n) => Number.isFinite(Number(n)))
  );
}

/**
 * 就地归一化，写进 out。
 * 长度退化（全 0 / 全非有限）时给单位元 (0,0,0,1) = 不旋转，保证下游拿到的永远是单位四元数。
 *
 * @param {number[]} q 输入 [x,y,z,w]
 * @param {number[]} out 输出数组（默认复用内部 scratch，调用方需要保留结果时必须自带 out）
 * @returns {number[]} out
 */
export function normalizeFlat(q, out = TMP_A) {
  const x = finite(q?.[0]);
  const y = finite(q?.[1]);
  const z = finite(q?.[2]);
  const w = finite(q?.[3]);
  const len = Math.sqrt(x * x + y * y + z * z + w * w);
  if (!(len > 1e-9)) {
    out[0] = 0;
    out[1] = 0;
    out[2] = 0;
    out[3] = 1;
    return out;
  }
  out[0] = x / len;
  out[1] = y / len;
  out[2] = z / len;
  out[3] = w / len;
  return out;
}

/**
 * 角距离量级：`1 - |dot|` ∈ [0, 1]。
 * 0 = 同一旋转；越大表示「这一段转得越多」。
 * 概要行 minimap 的直方图用它衡量运动量（按帧数画出来对 GLB 逐帧烘焙的动画是一条平顶）。
 */
export function quatDelta(a, b) {
  const dot = finite(a?.[0]) * finite(b?.[0]) + finite(a?.[1]) * finite(b?.[1]) + finite(a?.[2]) * finite(b?.[2]) + finite(a?.[3]) * finite(b?.[3]);
  return Math.min(1, Math.max(0, 1 - Math.abs(dot)));
}

/** 两四元数之间的夹角（弧度，走最短路径） */
export function quatAngleFlat(a, b) {
  const dot = Math.min(1, Math.max(-1, finite(a?.[0]) * finite(b?.[0]) + finite(a?.[1]) * finite(b?.[1]) + finite(a?.[2]) * finite(b?.[2]) + finite(a?.[3]) * finite(b?.[3])));
  return 2 * Math.acos(Math.min(1, Math.abs(dot)));
}

/**
 * 球面插值 a → b，写进 out。
 *
 * t 会被夹进 [0, 1]：**easing 的过冲绝不允许传进来**——slerp 出界意味着旋转跑飞
 * （这也是我们把 easeProgress 的输出夹在 [0,1] 的原因）。
 *
 * @param {number[]} a 起始 [x,y,z,w]
 * @param {number[]} b 目标 [x,y,z,w]
 * @param {number} t 进度 0..1
 * @param {number[]} [out] 输出数组；缺省返回新数组（采样路径请务必传入缓冲）
 * @returns {number[]} out
 */
export function slerpFlat(a, b, t, out = null) {
  const dst = out ?? [0, 0, 0, 1];
  normalizeFlat(a, TMP_A);
  normalizeFlat(b, TMP_B);
  QA.set(TMP_A[0], TMP_A[1], TMP_A[2], TMP_A[3]);
  QB.set(TMP_B[0], TMP_B[1], TMP_B[2], TMP_B[3]);
  QA.slerp(QB, clamp01(t));
  dst[0] = QA.x;
  dst[1] = QA.y;
  dst[2] = QA.z;
  dst[3] = QA.w;
  return dst;
}

/**
 * 逐分量线性插值（位移通道用；与 ArtCraft 的 lerp 语义一致）。
 *
 * @param {number[]} a
 * @param {number[]} b
 * @param {number} t 进度（不夹区间——位移允许过冲）
 * @param {number[]} [out]
 */
export function lerpFlat(a, b, t, out = null) {
  const n = Math.max(a?.length ?? 0, b?.length ?? 0);
  const tm = Number(t);
  const k = Number.isFinite(tm) ? tm : 0;
  const dst = out ?? new Array(n);
  for (let i = 0; i < n; i++) dst[i] = finite(a?.[i]) + (finite(b?.[i]) - finite(a?.[i])) * k;
  return dst;
}
