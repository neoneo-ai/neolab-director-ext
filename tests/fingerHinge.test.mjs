/* tests/fingerHinge.test.mjs — cleanFingerHinges 判据：
 * ① 侧偏噪声被丢弃（同一屈伸角加不同侧偏 → 输出相同）；
 * ② 屈伸超 ROM 被钳到上限（输出测地角 = ROM）；
 * ③ 非手指轨道原样保留。 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { loadCanonicalTarget, cleanFingerHinges } from '../scripts/clipBake.mjs';

const MODELS = path.join(process.cwd(), 'lib', 'public', 'models');
const target = await loadCanonicalTarget(MODELS);

const DEG = Math.PI / 180;
function quatAxisAngle(axis, ang) {
  const s = Math.sin(ang / 2);
  return [axis.x * s, axis.y * s, axis.z * s, Math.cos(ang / 2)];
}

// 与实现同口径的铰链轴（测试内独立复算，保证断言不循环依赖实现内部变量）
function hingeOf(boneName) {
  const byShort = new Map(target.bones.map((b) => [b.name.replace(/^mixamorig/, ''), b]));
  const bone = byShort.get(boneName);
  const restWorld = (b) => {
    const p = b.position.clone();
    let cur = b.parent;
    while (cur && cur !== target.root) { p.add(cur.position); cur = cur.parent; }
    return p;
  };
  const child = (bone.children ?? []).find((c) => c.isBone);
  const d = child ? restWorld(child).sub(restWorld(bone)).normalize() : restWorld(bone).clone().normalize();
  const palmN = { x: 0, y: -1, z: 0 };
  let axis = {
    x: d.y * palmN.z - d.z * palmN.y,
    y: d.z * palmN.x - d.x * palmN.z,
    z: d.x * palmN.y - d.y * palmN.x,
  };
  const n = Math.hypot(axis.x, axis.y, axis.z) || 1;
  axis = { x: axis.x / n, y: axis.y / n, z: axis.z / n };
  const rot = (v, a) => {
    const c = Math.cos(a), s = Math.sin(a);
    const dot = v.x * axis.x + v.y * axis.y + v.z * axis.z;
    const cx = { y: axis.z * v.z - axis.y * v.z, z: axis.x * v.y - axis.z * v.x, x: axis.y * v.x - axis.x * v.y };
    return { x: v.x * c + cx.x * s + axis.x * dot * (1 - c), y: v.y * c + cx.y * s + axis.y * dot * (1 - c), z: v.z * c + cx.z * s + axis.z * dot * (1 - c) };
  };
  const sign = rot(d, Math.PI / 2).y * -1 > 0 ? 1 : -1;
  return { x: axis.x * sign, y: axis.y * sign, z: axis.z * sign };
}

function geoDeg(q) {
  const w = Math.min(1, Math.abs(q[3]));
  return (2 * Math.acos(w) * 180) / Math.PI;
}

test('finger hinges: lateral noise dropped, ROM clamped, other tracks kept', () => {
  const axis = hingeOf('LeftHandIndex1');
  const flex = 150 * DEG; // 超 ROM（Index1 上限 90）
  const base = quatAxisAngle(axis, flex);
  // 侧偏噪声：绕垂直轴的小旋转
  const perp = { x: -axis.y, y: axis.x, z: 0 };
  const nq = Math.hypot(perp.x, perp.y, perp.z) || 1;
  const lat = quatAxisAngle({ x: perp.x / nq, y: perp.y / nq, z: perp.z / nq }, 30 * DEG);
  const mul = (a, b) => [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
  const noisy = mul(lat, base);
  const clip = {
    tracks: [
      { bone: 'LeftHandIndex1', channel: 'quaternion', keys: [{ time: 0, value: base.slice() }, { time: 1, value: noisy.slice() }] },
      { bone: 'Hips', channel: 'quaternion', keys: [{ time: 0, value: [0, 0, 0, 1] }] },
    ],
  };
  const touched = cleanFingerHinges(clip, target);
  assert.equal(touched, 2);
  const trk = clip.tracks[0];
  // ① 两个输入（纯屈伸 vs 加侧偏噪声）输出相同
  assert.deepEqual(trk.keys[0].value, trk.keys[1].value);
  // ② 钳到 Index1 ROM 90°
  assert.ok(Math.abs(geoDeg(trk.keys[0].value) - 90) < 0.01, `geo=${geoDeg(trk.keys[0].value)}`);
  // ③ 非手指轨道不动
  assert.deepEqual(clip.tracks[1].keys[0].value, [0, 0, 0, 1]);
});