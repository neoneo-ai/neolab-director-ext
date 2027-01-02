/**
 * motionVideo.test.mjs —— 视频→动作烘焙链路判据（scripts/clipBake.mjs 共享库 + motionFromVideo 口径）。
 * 跑法：node --test tests/motionVideo.test.mjs（纯 Node + 仓库内 GLB，不需 host 构建 / m2mr）。
 *
 * 不覆盖：m2mr 子进程本身（外部 Python 管线，机器上未装时无法跑）——
 * 本文件保的是「GLB 进来 → canonical .clip.json 出去」这段确定性烘焙。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  bakeSourceToClipJson, clipKeyOf, decimateKeyframes, loadCanonicalTarget,
  loadGlbPack, measureUnitCompByLengths, pickMainAnimation, updateMotionIndex, writeClipFile,
} from '../scripts/clipBake.mjs'
import { qaClip } from '../scripts/clipQa.mjs'
import { intArg, listMultiPeople } from '../scripts/motionFromVideo.mjs'

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const modelsDir = path.join(repoRoot, 'lib', 'public', 'models')
const ybotGlb = path.join(modelsDir, 'ybot.glb')

test('clipKeyOf：去扩展名 / 小写 / 去空白与非法字符', () => {
  assert.equal(clipKeyOf('Sitting Idle.fbx'), 'sittingidle')
  assert.equal(clipKeyOf('dance video 2.mp4'), 'dancevideo2')
  assert.equal(clipKeyOf('mixamo_character.glb'), 'mixamo_character')
  assert.equal(clipKeyOf('a-b_c.fbx'), 'a-b_c')
  assert.equal(clipKeyOf(''), '')
})

test('pickMainAnimation：滤空 tracks 与 <0.3s 姿势捕获，取最长', () => {
  const mk = (name, duration, trackCount) => ({ name, duration, tracks: new Array(trackCount).fill({}) })
  assert.equal(pickMainAnimation([mk('Take 001', 3, 0), mk('mixamo.com', 2, 54)]).name, 'mixamo.com')
  assert.equal(pickMainAnimation([mk('sad_pose', 0.06, 201), mk('walk', 0.97, 201)]).name, 'walk')
  assert.equal(pickMainAnimation([mk('a', 5, 3), mk('b', 9, 3)]).name, 'b')
  assert.equal(pickMainAnimation([]), null)
  assert.equal(pickMainAnimation(undefined), null)
})

test('decimateKeyframes：恒定轨道只留首帧；线性轨道只留首尾', () => {
  const constQ = Array.from({ length: 10 }, (_, i) => ({ time: i * 0.1, value: [0, 0, 0, 1] }))
  assert.equal(decimateKeyframes(constQ, 'quaternion').length, 1)

  const linPos = Array.from({ length: 11 }, (_, i) => ({ time: i * 0.1, value: [i * 0.01, 0, 0] }))
  const out = decimateKeyframes(linPos, 'position')
  assert.equal(out.length, 2)
  assert.equal(out[0].value[0], 0)
  assert.equal(out[1].value[0], 0.1)
})

test('loadGlbPack：ybot → 骨骼 / unitComp≈100 / 单动画改名 / rest 快照', async () => {
  const pack = await loadGlbPack(ybotGlb, { key: 'ybot' })
  assert.ok(pack.bones.length > 50, `骨骼数 ${pack.bones.length}`)
  /* ybot：Armature scale 0.01 → unitComp = 1/0.01 = 100（character.js 同口径） */
  assert.ok(pack.unitComp > 90 && pack.unitComp < 110, `unitComp ${pack.unitComp}`)
  assert.equal(pack.animations.length, 1)
  assert.equal(pack.animations[0].name, 'ybot')
  assert.ok(pack.sourceAnimName, '保留源动画原名')
  assert.notEqual(pack.sourceAnimName, 'ybot')
  assert.ok(pack.restQuats.size > 50)
})

test('loadGlbPack：缺 Hips 的 GLB 显式报错（不是 Mixamo 骨架）', async () => {
  /* 静态道具 GLB（无骨骼）走错误路：显式拒，不静默烘出废 clip */
  const prop = path.join(modelsDir, 'props', 'axe_wood.glb')
  if (!fs.existsSync(prop)) return /* 缺件跳过，不当失败 */
  await assert.rejects(() => loadGlbPack(prop, { key: 'axe' }), /Hips/)
})

test('烘焙全链路：ybot 动画 → canonical clip（米制 + 四元数轨道 + 压缩舍入）+ index 合并', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'clipbake-'))
  const pack = await loadGlbPack(ybotGlb, { key: 'ybot' })
  const target = await loadCanonicalTarget(modelsDir)
  const baked = bakeSourceToClipJson(pack, target, 'ybot')
  assert.ok(baked, 'makeGlbClip 出 clip')
  const { out, clip } = baked
  assert.ok(clip.duration > 0.3, `时长 ${clip.duration}`)
  assert.ok(Array.isArray(clip.tracks) && clip.tracks.length > 10)

  /* 单位：ybot 厘米局部（hips y≈100）→ canonical 米制（hips y≈1） */
  const hipsPos = clip.tracks.find((t) => t.bone === 'Hips' && t.channel === 'position')
  assert.ok(hipsPos, 'Hips position 轨道在')
  for (const k of hipsPos.keys) {
    assert.ok(k.value[1] > 0.2 && k.value[1] < 2, `hips y 应在米制区间：${k.value[1]}`)
  }
  assert.ok(clip.tracks.some((t) => t.bone === 'Hips' && t.channel === 'quaternion'), 'Hips 四元数轨道在')

  /* 压缩舍入：时间 ≤4 位小数、值 ≤5 位小数（JSON 字符串口径） */
  for (const t of clip.tracks) {
    for (const k of t.keys) {
      assert.ok(!/^-?\d*\.\d{5,}/.test(String(k.time)), `time 超 4 位小数：${k.time}`)
      for (const v of k.value) {
        assert.ok(!/^-?\d*\.\d{6,}/.test(String(v)), `value 超 5 位小数：${v}`)
      }
    }
  }
  assert.equal(out.source.type, 'glb')
  assert.equal(out.source.character, 'ybot')

  /* 落盘 + index 合并：新条目在前、旧条目保留、同名替换 */
  fs.writeFileSync(path.join(tmp, 'index.json'), JSON.stringify({
    version: 1,
    clips: [{ file: 'old.clip.json', key: 'old_glb', label: '旧', group: '其他', cyclical: false, character: 'old', duration: 1, tracks: 2 }],
  }, null, 2))
  const sizeKb = writeClipFile(tmp, 'ybot.clip.json', out)
  assert.ok(sizeKb > 0)
  assert.ok(fs.existsSync(path.join(tmp, 'ybot.clip.json')))

  let clips = updateMotionIndex(tmp, [{
    file: 'ybot.clip.json', key: 'ybot_glb', label: 'Y Bot', group: '其他',
    cyclical: false, character: 'ybot', duration: Number(clip.duration.toFixed(3)), tracks: clip.tracks.length,
  }])
  assert.equal(clips.length, 2)
  assert.equal(clips[0].file, 'ybot.clip.json')
  assert.equal(clips[1].file, 'old.clip.json')

  clips = updateMotionIndex(tmp, [{
    file: 'ybot.clip.json', key: 'ybot_glb', label: 'Y Bot', group: '其他',
    cyclical: false, character: 'ybot', duration: 9.9, tracks: 1,
  }])
  assert.equal(clips.length, 2, '同名替换不增殖')
  assert.equal(clips.find((c) => c.file === 'ybot.clip.json').duration, 9.9)

  const parsed = JSON.parse(fs.readFileSync(path.join(tmp, 'index.json'), 'utf8'))
  assert.equal(parsed.version, 1)
  assert.equal(parsed.clips.length, 2)
})

test('intArg：--people 0 解析为 0（多人视频全抽）', () => {
  const saved = [...process.argv]
  process.argv.push('--people', '0')
  try {
    assert.equal(intArg('people', 1), 0)
  } finally {
    process.argv.splice(0, process.argv.length, ...saved)
  }
})

test('listMultiPeople：读 run.json 多人产物并排序', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'multirun-'))
  fs.writeFileSync(path.join(tmp, 'run.json'), JSON.stringify({
    people: [
      { index: 2, n_frames: 100, fps: 30, mixamo_character_glb: 'mixamo_character_p2.glb' },
      { index: 1, n_frames: 110, fps: 30, mixamo_character_glb: 'mixamo_character_p1.glb' },
    ],
  }))
  fs.writeFileSync(path.join(tmp, 'mixamo_character_p1.glb'), '')
  fs.writeFileSync(path.join(tmp, 'mixamo_character_p2.glb'), '')
  assert.deepEqual(
    listMultiPeople(tmp).map((r) => ({ index: r.index, file: r.file, frames: r.nFrames })),
    [
      { index: 1, file: 'mixamo_character_p1.glb', frames: 110 },
      { index: 2, file: 'mixamo_character_p2.glb', frames: 100 },
    ],
  )
})

test('listMultiPeople：无 run.json 退回扫 mixamo_character_p*.glb', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'multiscan-'))
  fs.writeFileSync(path.join(tmp, 'mixamo_character_p10.glb'), '')
  fs.writeFileSync(path.join(tmp, 'mixamo_character_p2.glb'), '')
  fs.writeFileSync(path.join(tmp, 'mixamo_character.glb'), '')
  assert.deepEqual(
    listMultiPeople(tmp).map((r) => ({ index: r.index, file: r.file })),
    [
      { index: 2, file: 'mixamo_character_p2.glb' },
      { index: 10, file: 'mixamo_character_p10.glb' },
    ],
  )
})

/* ── clipQa：烘后数值质检闸门 ── */

test('qaClip：ybot 烘焙链产物过 QA（ok，无 hard）', async () => {
  const pack = await loadGlbPack(ybotGlb, { key: 'ybot' })
  const target = await loadCanonicalTarget(modelsDir)
  const baked = bakeSourceToClipJson(pack, target, 'ybot')
  assert.ok(baked, 'makeGlbClip 出 clip')
  const qa = await qaClip(baked.out, { target })
  assert.ok(qa.ok, `hard: ${JSON.stringify(qa.hard)}`)
  assert.ok(qa.info.frames >= 2)
})

test('qaClip：NaN 键 → hard nan（坏数据不进 FK）', async () => {
  const clip = {
    id: 'x', name: 'x', duration: 0.1,
    tracks: [{
      bone: 'Hips', channel: 'quaternion',
      keys: [{ time: 0, value: [0, 0, 0, 1] }, { time: 1 / 30, value: [Number.NaN, 0, 0, 1] }],
    }],
  }
  const qa = await qaClip(clip)
  assert.ok(!qa.ok)
  assert.ok(qa.hard.some((h) => h.check === 'nan'), `hard: ${JSON.stringify(qa.hard)}`)
})

test('qaClip：90° 尖峰 → hard explosion；Hips 瞬移 → hard teleport', async () => {
  /* 90°/帧 尖峰（绕 Z 轴 90°：[0,0,sin45,cos45]） */
  const s = Math.SQRT1_2
  const spike = {
    id: 'x', name: 'x', duration: 1 / 30,
    tracks: [{
      bone: 'LeftUpLeg', channel: 'quaternion',
      keys: [{ time: 0, value: [0, 0, 0, 1] }, { time: 1 / 30, value: [0, 0, s, s] }],
    }],
  }
  const qaSpike = await qaClip(spike)
  assert.ok(!qaSpike.ok)
  assert.ok(qaSpike.hard.some((h) => h.check === 'explosion'), `hard: ${JSON.stringify(qaSpike.hard)}`)

  /* Hips 0.6m/帧 瞬移 */
  const tp = {
    id: 'x', name: 'x', duration: 0.1,
    tracks: [{
      bone: 'Hips', channel: 'position',
      keys: [
        { time: 0, value: [0, 1, 0] },
        { time: 1 / 30, value: [0.6, 1, 0] },
        { time: 2 / 30, value: [0.6, 1, 0] },
      ],
    }],
  }
  const qaTp = await qaClip(tp)
  assert.ok(!qaTp.ok)
  assert.ok(qaTp.hard.some((h) => h.check === 'teleport'), `hard: ${JSON.stringify(qaTp.hard)}`)
})

test('qaClip：Ajian 口径 slide / dip / pop 仅 warn（不拒收）', async () => {
  /* 贴地水平滑行：LeftFoot 局部 x 0→0.12（世界约 12cm，超标定阈值 10cm），y 取 rest 高度 → 全程贴地 */
  const slide = {
    id: 'x', name: 'x', duration: 1,
    tracks: [{ bone: 'LeftFoot', channel: 'position', keys: [
      { time: 0, value: [0, -0.41886, 0] }, { time: 1, value: [0.12, -0.41886, 0] },
    ] }],
  }
  const qaSlide = await qaClip(slide)
  assert.ok(qaSlide.ok, `slide 不应 hard: ${JSON.stringify(qaSlide.hard)}`)
  assert.ok(qaSlide.warn.some((w) => w.check === 'slide'), `warn: ${JSON.stringify(qaSlide.warn)}`)

  /* 单帧尖峰：Hips y 第 15 帧 +0.05 → 三次偏离 0.05m */
  const popKeys = Array.from({ length: 31 }, (_, i) => ({ time: i / 30, value: [0, i === 15 ? 1.05 : 1, 0] }));
  const pop = {
    id: 'x', name: 'x', duration: 1,
    tracks: [{ bone: 'Hips', channel: 'position', keys: popKeys }],
  }
  const qaPop = await qaClip(pop)
  assert.ok(qaPop.ok, `pop 不应 hard: ${JSON.stringify(qaPop.hard)}`)
  assert.ok(qaPop.warn.some((w) => w.check === 'pop'), `warn: ${JSON.stringify(qaPop.warn)}`)

  /* 静止 clip：无 slide / dip / pop */
  const still = {
    id: 'x', name: 'x', duration: 1,
    tracks: [
      { bone: 'Hips', channel: 'position', keys: [{ time: 0, value: [0, 1, 0] }, { time: 1, value: [0, 1, 0] }] },
      { bone: 'LeftFoot', channel: 'position', keys: [{ time: 0, value: [0, -0.41886, 0] }, { time: 1, value: [0, -0.41886, 0] }] },
    ],
  }
  const qaStill = await qaClip(still)
  assert.ok(!qaStill.warn.some((w) => ['slide', 'dip', 'pop'].includes(w.check)), `warn: ${JSON.stringify(qaStill.warn)}`)
})

test('qaClip：手指折叠 / 手掌跟随仅 warn（不拒收）', async () => {
  /* 指节绕 X 转 150°：相对 rest 超 120° */
  const fold = {
    id: 'x', name: 'x', duration: 1,
    tracks: [{ bone: 'LeftHandIndex1', channel: 'quaternion', keys: [
      { time: 0, value: [Math.sin(75 * Math.PI / 180), 0, 0, Math.cos(75 * Math.PI / 180)] },
      { time: 1, value: [Math.sin(75 * Math.PI / 180), 0, 0, Math.cos(75 * Math.PI / 180)] },
    ] }],
  }
  const qaFold = await qaClip(fold)
  assert.ok(qaFold.ok, `fingers 不应 hard: ${JSON.stringify(qaFold.hard)}`)
  assert.ok(qaFold.warn.some((w) => w.check === 'fingers'), `warn: ${JSON.stringify(qaFold.warn)}`)

  /* 手掌逐帧转 10°，指基局部反转抵消（世界朝向不动）→ 手掌跟随 warn */
  const handKeys = Array.from({ length: 11 }, (_, i) => {
    const half = (i * 10 * Math.PI / 180) / 2;
    return { time: i / 30, value: [Math.sin(half), 0, 0, Math.cos(half)] };
  })
  const baseKeys = Array.from({ length: 11 }, (_, i) => {
    const half = (-i * 10 * Math.PI / 180) / 2;
    return { time: i / 30, value: [Math.sin(half), 0, 0, Math.cos(half)] };
  })
  const follow = {
    id: 'x', name: 'x', duration: 0.3,
    tracks: [
      { bone: 'LeftHand', channel: 'quaternion', keys: handKeys },
      ...['Index1', 'Middle1', 'Ring1', 'Pinky1', 'Thumb1'].map((s) => ({ bone: `LeftHand${s}`, channel: 'quaternion', keys: baseKeys })),
    ],
  }
  const qaFollow = await qaClip(follow)
  assert.ok(qaFollow.ok, `follow 不应 hard: ${JSON.stringify(qaFollow.hard)}`)
  assert.ok(qaFollow.warn.some((w) => w.check === 'follow'), `warn: ${JSON.stringify(qaFollow.warn)}`)

  /* 静止：无 fingers / follow */
  const still = {
    id: 'x', name: 'x', duration: 1,
    tracks: [{ bone: 'LeftHandIndex1', channel: 'quaternion', keys: [
      { time: 0, value: [0, 0, 0, 1] }, { time: 1, value: [0, 0, 0, 1] },
    ] }],
  }
  const qaStill = await qaClip(still)
  assert.ok(!qaStill.warn.some((w) => ['fingers', 'follow'].includes(w.check)), `warn: ${JSON.stringify(qaStill.warn)}`)
})

test('measureUnitCompByLengths：量到体型比例差（~1.1）而非单位缩放（ybot unitComp=100）——故不接入覆盖', async () => {
  const pack = await loadGlbPack(ybotGlb, { key: 'ybot' })
  const target = await loadCanonicalTarget(modelsDir)
  const m = measureUnitCompByLengths(pack, target)
  assert.ok(m, '测得出比例')
  assert.equal(m.segments.length, 3)
  /* 世界骨长比 ≈ 1.1（ybot vs bodyMale 体型差），远小于单位缩放 100 —— 证明它不能当 unitComp 用
     （2026-12-31 实测：覆盖会把 ybot 烘成 hips≈94m）。单位缩放由 Armature scale 启发式精确给出。 */
  assert.ok(m.unitComp > 0.9 && m.unitComp < 1.3, `实测骨长比 ${m.unitComp}`)
  assert.ok(pack.unitComp > 90 && pack.unitComp < 110, `ybot 启发式 unitComp ${pack.unitComp} ≈ 100`)
})