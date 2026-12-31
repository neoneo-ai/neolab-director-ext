import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_RIG, RIG_PROFILES, rigProfile } from '../lib/core/rigProfiles.js';

test('rigProfiles: soldier 不可选、不可挂 canonical、无 idle、A-Pose + bind 翻转', () => {
  const p = rigProfile('soldier');
  assert.equal(p.selectable, false);
  assert.equal(p.canonical.compatible, false);
  assert.equal(p.canonical.warn, true);
  assert.equal(p.idleClips, false);
  assert.equal(p.presetAxisFix, 'apose');
  assert.equal(p.bindFlip, true);
});

test('rigProfiles: ybot 可选、可挂 canonical 但提示、无 idle', () => {
  const p = rigProfile('ybot');
  assert.equal(p.selectable, true);
  assert.equal(p.canonical.compatible, true);
  assert.equal(p.canonical.warn, true);
  assert.ok(p.canonical.note.length > 0);
  assert.equal(p.idleClips, false);
});

test('rigProfiles: ch38 / ch07 是 A-Pose 但可挂 canonical / 可选 / 有 idle', () => {
  for (const key of ['ch38', 'ch07']) {
    const p = rigProfile(key);
    assert.equal(p.presetAxisFix, 'apose');
    assert.equal(p.canonical.compatible, true);
    assert.equal(p.canonical.warn, false);
    assert.equal(p.selectable, true);
    assert.equal(p.idleClips, true);
  }
});

test('rigProfiles: 未登记 key 回默认全开，且返回独立对象', () => {
  const p = rigProfile('brandNewBody');
  assert.deepEqual(
    {
      selectable: p.selectable,
      compatible: p.canonical.compatible,
      warn: p.canonical.warn,
      idleClips: p.idleClips,
      presetAxisFix: p.presetAxisFix,
      bindFlip: p.bindFlip,
    },
    {
      selectable: DEFAULT_RIG.selectable,
      compatible: DEFAULT_RIG.canonical.compatible,
      warn: DEFAULT_RIG.canonical.warn,
      idleClips: DEFAULT_RIG.idleClips,
      presetAxisFix: DEFAULT_RIG.presetAxisFix,
      bindFlip: DEFAULT_RIG.bindFlip,
    },
  );
  p.canonical.warn = true;
  assert.equal(rigProfile('brandNewBody').canonical.warn, false);
  assert.equal(RIG_PROFILES.brandNewBody, undefined);
});