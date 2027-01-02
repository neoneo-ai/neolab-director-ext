/**
 * hostCommands.test.mjs — 借 ajian 控制思路的发现/描述/校验动作判据。
 * 假 runtime 直喂词表，断言分发口径（先查后用、挂载模板、挂后校验）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHostCommands, HOST_ACTIONS } from '../lib/ui/hostCommands.js';

function fakeRuntime(overrides = {}) {
  return {
    motions: () => [
      { key: 'wave', label: '挥手', group: '手势', cycle: false },
      { key: 'walk', label: '走路', group: '移动', cycle: true },
      { key: 'sitDown', label: '坐下', group: '坐姿', cycle: false },
    ],
    glbMotions: async () => [
      { key: 'waving_glb', label: 'Waving', group: '手势', cyclical: false, source: 'glb', character: 'ybot', duration: 3.2 },
      { key: 'chaotian3renzu_p2_hands_glb', label: '超甜三人组 #2 含手部', group: '舞蹈', cyclical: false, source: 'video', character: 'chaotian3renzu_p2_hands', duration: 15, baked: true },
      { key: 'dance_hands_glb', label: '舞蹈·含手部', group: '舞蹈', cyclical: false, source: 'video', character: 'dance_hands', duration: 15, baked: true },
    ],
    getPropRuntime: () => ({ options: () => [], boneListOf: () => [] }),
    getHips: () => null,
    currentMotion: () => ({ key: 'bodyMale', clipName: '舞蹈·含手部', duration: 15, bound: true, hasLane: true, muted: false }),
    playback: () => ({ time: 0, duration: 15, isPlaying: true }),
    ...overrides,
  };
}

test('HOST_ACTIONS 含发现/描述/校验三动作', () => {
  assert.ok(HOST_ACTIONS.includes('motion/find'));
  assert.ok(HOST_ACTIONS.includes('motion/describe'));
  assert.ok(HOST_ACTIONS.includes('motion/check'));
});

test('motion/find 按 q / group / source 收窄，超顶出 truncated', async () => {
  const cmds = createHostCommands(fakeRuntime());
  const all = await cmds.dispatch('motion/find', {});
  assert.equal(all.ok, true);
  assert.equal(all.data.total, 5); // sitDown 被 FBX 替代跳过后剩 walk + 3 glb + wave? 实际: wave, walk, 3 glb = 5
  assert.equal(all.data.truncated, false);
  const dance = await cmds.dispatch('motion/find', { group: '舞蹈' });
  assert.equal(dance.data.matched, 2);
  assert.ok(dance.data.entries.every((e) => e.group === '舞蹈'));
  const video = await cmds.dispatch('motion/find', { source: 'video' });
  assert.equal(video.data.matched, 2);
  const limited = await cmds.dispatch('motion/find', { group: '舞蹈', limit: 1 });
  assert.equal(limited.data.entries.length, 1);
  assert.equal(limited.data.truncated, true);
});

test('motion/describe 分类：原语参数化 / baked-video 挂载模板 / 多人 _p<i> 标记', async () => {
  const cmds = createHostCommands(fakeRuntime());
  const prim = await cmds.dispatch('motion/describe', { key: 'wave' });
  assert.equal(prim.ok, true);
  assert.equal(prim.data.kind, 'primitive');
  assert.deepEqual(prim.data.mountArgs, { key: 'wave' });
  assert.ok(prim.data.params.speed);

  const baked = await cmds.dispatch('motion/describe', { key: 'dance_hands_glb' });
  assert.equal(baked.data.kind, 'baked-video');
  assert.deepEqual(baked.data.mountArgs, { source: { kind: 'glb', character: 'dance_hands', key: 'dance_hands_glb' } });
  assert.equal(baked.data.multi, null);

  const multi = await cmds.dispatch('motion/describe', { key: 'chaotian3renzu_p2_hands_glb' });
  assert.equal(multi.data.multi.base, 'chaotian3renzu');
  assert.equal(multi.data.multi.index, 2);
  assert.equal(multi.data.multi.variant, 'hands');

  const missing = await cmds.dispatch('motion/describe', { key: 'nope' });
  assert.equal(missing.ok, false);
  assert.match(missing.error, /没有/);
});

test('timeline/script：静态拍带 move 报 move-on-static 警告，walk 拍不报', async () => {
  const staticRuntime = fakeRuntime({
    scriptApply: async () => ({ beats: [{ source: { kind: 'preset', key: 'stand' }, move: { to: [3, 0] } }], seconds: 2 }),
    playback: () => ({ isPlaying: false }),
  });
  const warned = await createHostCommands(staticRuntime).dispatch('timeline/script', { script: { beats: [] } });
  assert.equal(warned.ok, true);
  assert.equal(warned.data.warnings.length, 1);
  assert.match(warned.data.warnings[0], /move-on-static/);

  const walkRuntime = fakeRuntime({
    scriptApply: async () => ({ beats: [{ source: { kind: 'motion', key: 'walk' }, move: { to: [3, 0] } }], seconds: 2 }),
    playback: () => ({ isPlaying: false }),
  });
  const clean = await createHostCommands(walkRuntime).dispatch('timeline/script', { script: { beats: [] } });
  assert.deepEqual(clean.data.warnings, []);
});

test('motion/check 挂载校验：接管正常 / 静音警告 / 未挂载显式拒', async () => {
  const okCmds = createHostCommands(fakeRuntime());
  const ok = await okCmds.dispatch('motion/check', {});
  assert.equal(ok.ok, true);
  assert.equal(ok.data.clip, '舞蹈·含手部');
  assert.deepEqual(ok.data.warnings, []);

  const muted = createHostCommands(fakeRuntime({
    currentMotion: () => ({ key: 'bodyMale', clipName: 'x', duration: 2, bound: true, hasLane: true, muted: true }),
  }));
  const mutedRes = await muted.dispatch('motion/check', {});
  assert.equal(mutedRes.ok, true);
  assert.equal(mutedRes.data.warnings.length, 1);

  const unbound = createHostCommands(fakeRuntime({
    currentMotion: () => ({ key: 'bodyMale', clipName: null, duration: null, bound: false, hasLane: false, muted: false }),
  }));
  const unboundRes = await unbound.dispatch('motion/check', {});
  assert.equal(unboundRes.ok, false);
  assert.match(unboundRes.error, /没有挂载/);
});
