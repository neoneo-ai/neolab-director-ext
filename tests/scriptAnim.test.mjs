/**
 * scriptAnim.test.mjs — rootTrackAt 位移口径判据：
 * 只有 locomotion 原语（walk / run）驱动 holder 位移，静态 / 手势拍带 move
 * 只改朝向、不平移 —— 否则腿不动身体滑行（生成首段实测）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeScript, rootTrackAt, calibrateLocomotionBeats, keyCountFor } from '../lib/timeline/scriptAnim.js';

/** 校准后自然步速（4×腿长×周期数×sin摆幅）必须等于位移/秒数，否则站相脚滑 */
const naturalSpeed = (beat) => 4 * 0.94 * beat.speed * (beat.source.key === 'walk' ? 0.9 : 1.6) * Math.sin(beat.amp * (beat.source.key === 'walk' ? 28 : 36) * Math.PI / 180);

const start = { x: 0, z: 0, rotationY: 0 };

test('静态拍带 move 不平移（只改朝向）', () => {
  const { beats } = normalizeScript({ beats: [
    { source: { kind: 'preset', key: 'stand' }, seconds: 2, move: { to: [3, 0] } },
  ] });
  assert.equal(beats.length, 1);
  const mid = rootTrackAt(beats, start, 1);
  assert.equal(mid.x, 0);
  assert.equal(mid.z, 0);
  const end = rootTrackAt(beats, start, 2);
  assert.equal(end.x, 0);
  assert.equal(end.z, 0);
});

test('walk 拍带 move 仍平移（腿在迈步）', () => {
  const { beats } = normalizeScript({ beats: [
    { source: { kind: 'motion', key: 'walk' }, seconds: 2, move: { to: [3, 0] } },
  ] });
  const mid = rootTrackAt(beats, start, 1);
  assert.equal(mid.x, 1.5);
  assert.equal(mid.z, 0);
  const end = rootTrackAt(beats, start, 2);
  assert.equal(end.x, 3);
});

test('校准：第一拍 walk 到 5m/3s 时步速对齐根速（原 amp 0.8 只支持 ~1.23）', () => {
  const { beats } = normalizeScript({ beats: [
    { source: { kind: 'motion', key: 'walk' }, seconds: 3, speed: 1, amp: 0.8, move: { to: [0, 5] } },
  ] });
  assert.equal(calibrateLocomotionBeats(beats, start), 1);
  assert.ok(Math.abs(naturalSpeed(beats[0]) - 5 / 3) < 0.01, `步速 ${naturalSpeed(beats[0])} 应≈1.667`);
});

test('校准：慢速 walk 用 amp 下限 + 降周期数对齐根速；无 move 不动', () => {
  const { beats } = normalizeScript({ beats: [
    { source: { kind: 'motion', key: 'walk' }, seconds: 3, speed: 1, amp: 0.8, move: { to: [0, 1] } },
    { source: { kind: 'motion', key: 'walk' }, seconds: 2, speed: 1, amp: 0.8 },
  ] });
  assert.equal(calibrateLocomotionBeats(beats, start), 1);
  assert.ok(Math.abs(naturalSpeed(beats[0]) - 1 / 3) < 0.01);
  assert.equal(beats[1].amp, 0.8);
  assert.equal(beats[1].speed, 1);
});

test('校准：第二拍按上一拍终点算位移（回程 5m 同样对齐）', () => {
  const { beats } = normalizeScript({ beats: [
    { source: { kind: 'motion', key: 'walk' }, seconds: 3, move: { to: [0, 5] } },
    { source: { kind: 'motion', key: 'walk' }, seconds: 3, move: { to: [0, 0] } },
  ] });
  assert.equal(calibrateLocomotionBeats(beats, start), 2);
  assert.ok(Math.abs(naturalSpeed(beats[1]) - 5 / 3) < 0.01);
});

test('keyCountFor：walk 3s 至少 12 帧（每周期 4 帧，站相不靠弦插值）', () => {
  const { beats } = normalizeScript({ beats: [
    { source: { kind: 'motion', key: 'walk' }, seconds: 3, speed: 1 },
  ] });
  assert.equal(keyCountFor(beats[0]), 12);
});

test('静态拍不改写下一拍起点：walk 从上一拍实际终点出发', () => {
  const { beats } = normalizeScript({ beats: [
    { source: { kind: 'preset', key: 'stand' }, seconds: 1, move: { to: [5, 0] } },
    { source: { kind: 'motion', key: 'walk' }, seconds: 2, move: { to: [2, 0] } },
  ] });
  // 第二拍中点应从 (0,0) 向 (2,0) 平移一半 = 1，不是从 5 出发
  const mid = rootTrackAt(beats, start, 2);
  assert.equal(mid.x, 1);
});
