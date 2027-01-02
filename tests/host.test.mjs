/**
 * host.test.mjs — 导演台扩展宿主判据（v1 骨架）：编译产物 ../host/index.js + 假 api。
 * 跑法：先 tsc -p tsconfig.host.json，再 node --test tests/。
 */
import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const mod = await import('../host/index.js')
const ext = mod.default
const agentMod = await import('../host/agent.js')
const tools = (await import('../host/tools.js')).default

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

/** 写闸开关的 svc 缝（工具只吃 config.current() 这一面）。 */
function svcWithWrites(on) {
  return { config: { current: () => ({ agent_writes: on }) } }
}

function toolByName(name) {
  const hit = tools.find((t) => t.name === name)
  assert.ok(hit, `工具 ${name} 在表里`)
  return hit
}

function makeFakeApi() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'director-ext-'))
  const routes = { get: new Map(), post: new Map() }
  const fallbacks = []
  const effects = []
  const logs = []
  const api = {
    id: 'director',
    dir: path.join(tmp, 'data', 'plugins', 'director'),
    http: {
      get: (p, h) => routes.get.set(p, h),
      post: (p, h) => routes.post.set(p, h),
    },
    fallback: (fn) => { fallbacks.push(fn) },
    paths: {
      dataDir: () => path.join(tmp, 'data'),
      galleryDir: () => path.join(tmp, 'data', 'gallery'),
      pluginsDir: () => path.join(tmp, 'data', 'plugins'),
      extDir: (id) => path.join(tmp, 'data', 'plugins', id),
      installRoot: () => path.join(tmp, 'install'),
      logsDir: () => path.join(tmp, 'data', 'logs'),
      configsDir: () => path.join(tmp, 'data', 'configs'),
      inputRoot: () => path.join(tmp, 'data', 'input'),
      outRoot: () => path.join(tmp, 'data', 'output'),
      cacheDir: () => path.join(tmp, 'cache'),
    },
    config: {},
    engine: () => null,
    effect: (fn) => { effects.push(fn) },
    log: {
      info: (m) => logs.push(['info', m]),
      warn: (m) => logs.push(['warn', m]),
      error: (m) => logs.push(['error', m]),
    },
  }
  return { api, tmp, routes, fallbacks, effects, logs }
}

// 简化的 reply 记录器
function makeReply() {
  const sent = []
  const reply = {
    status(code) { this._status = code; return this },
    type(t) { this._type = t; return this },
    send(payload) { sent.push({ status: this._status, type: this._type, payload }); return payload },
    header() { return this },
    raw: { writeHead() {}, end() {}, destroy() {} },
    request: { method: 'GET', headers: {} },
    _sent: sent,
  }
  return reply
}

let ctx
beforeEach(() => { ctx = makeFakeApi(); agentMod.resetAgentState() })
afterEach(() => { fs.rmSync(ctx.tmp, { recursive: true, force: true }) })

test('apply：挂状态与导出两条路由 + 模型伺服与姿势库伺服兜底各一条', () => {
  ext.apply(ctx.api)
  assert.ok(ctx.routes.get.has('/director/status'))
  assert.ok(ctx.routes.post.has('/director/export-screenshot'))
  assert.equal(ctx.fallbacks.length, 2)
  assert.ok(ctx.logs.some(([level]) => level === 'info'))
})

test('GET /director/status：installed 是真布尔（形状闸）', () => {
  ext.apply(ctx.api)
  const handler = ctx.routes.get.get('/director/status')
  const reply = makeReply()
  handler({}, reply)
  const body = reply._sent[0].payload
  assert.equal(typeof body.installed, 'boolean')
  assert.ok(body.caps && typeof body.caps.export === 'boolean')
  assert.equal(typeof body.export_dir, 'string')
  assert.ok(body.export_dir.startsWith(ctx.tmp))
})

test('POST /director/export-screenshot：dataURL 解码落 gallery/Director/，坏 dataURL 显式拒', () => {
  ext.apply(ctx.api)
  const handler = ctx.routes.post.get('/director/export-screenshot')
  // 好的 dataURL
  const reply1 = makeReply()
  handler({ body: Buffer.from(JSON.stringify({ data: `data:image/png;base64,${PNG_B64}`, name: 'shot' })) }, reply1)
  const body1 = reply1._sent[0].payload
  assert.equal(body1.success, true)
  assert.match(body1.id, /^gallery\/Director\//)
  assert.ok(fs.existsSync(path.join(ctx.tmp, 'data', 'gallery', 'Director', body1.filename)))
  // 坏的 dataURL
  const reply2 = makeReply()
  handler({ body: Buffer.from(JSON.stringify({ data: 'not-a-dataurl' })) }, reply2)
  const body2 = reply2._sent[0].payload
  assert.equal(body2.success, false)
  assert.equal(body2.code, 'director_export_invalid')
})

/* ── 动画参考帧导出（anim-ref-loop）：/director/anim/export ─────────────────── */

/** 可区分的 dataURL：base64 尾段编帧号，落盘后读回可对账（base64 往返稳定）。 */
function mkFrameData(i) {
  return `data:image/png;base64,AAAAAAAA${String(i).padStart(4, '0')}`
}

test('POST /director/anim/export：路由在账；落盘 <name>/frame_*.png + ids 回包（≤9 全写、sampled=false）', () => {
  ext.apply(ctx.api)
  assert.ok(ctx.routes.post.has('/director/anim/export'))
  const handler = ctx.routes.post.get('/director/anim/export')
  const frames = [0, 1, 2].map((i) => ({ time: i, data: mkFrameData(i) }))
  const reply = makeReply()
  handler({ body: Buffer.from(JSON.stringify({ name: '挥手', fps: 24, seconds: 2, frames })) }, reply)
  const body = reply._sent[0].payload
  assert.equal(body.success, true)
  assert.equal(body.dir, 'gallery/Director/挥手')
  assert.equal(body.sampled, false)
  assert.equal(body.fps, 24)
  assert.equal(body.seconds, 2)
  assert.deepEqual(body.ids, [
    'gallery/Director/挥手/frame_0000.png',
    'gallery/Director/挥手/frame_0001.png',
    'gallery/Director/挥手/frame_0002.png',
  ])
  const dirAbs = path.join(ctx.tmp, 'data', 'gallery', 'Director', '挥手')
  assert.ok(fs.existsSync(path.join(dirAbs, 'frame_0000.png')))
  assert.ok(fs.existsSync(path.join(dirAbs, 'frame_0002.png')))
  assert.equal(fs.readFileSync(path.join(dirAbs, 'frame_0001.png')).toString('base64'), 'AAAAAAAA0001')
})

test('POST /director/anim/export：>9 帧均匀采样到 9（含首尾），sampled=true', () => {
  ext.apply(ctx.api)
  const handler = ctx.routes.post.get('/director/anim/export')
  const frames = Array.from({ length: 20 }, (_, i) => ({ time: i / 24, data: mkFrameData(i) }))
  const reply = makeReply()
  handler({ body: Buffer.from(JSON.stringify({ name: '走一圈', fps: 24, seconds: 20 / 24, frames })) }, reply)
  const body = reply._sent[0].payload
  assert.equal(body.success, true)
  assert.equal(body.sampled, true)
  assert.equal(body.ids.length, 9)
  const dirAbs = path.join(ctx.tmp, 'data', 'gallery', 'Director', '走一圈')
  // 首尾帧必在：frame_0000 = time 0 那张，frame_0008 = time 19/24 那张
  assert.equal(fs.readFileSync(path.join(dirAbs, 'frame_0000.png')).toString('base64'), 'AAAAAAAA0000')
  assert.equal(fs.readFileSync(path.join(dirAbs, 'frame_0008.png')).toString('base64'), 'AAAAAAAA0019')
  // 乱序进也按 time 升序采样；同名目录加序号（与 uniquePath / saveShot 同口径：首撞后缀 _2）
  const shuffled = [...frames].reverse()
  const reply2 = makeReply()
  handler({ body: Buffer.from(JSON.stringify({ name: '走一圈', fps: 24, seconds: 1, frames: shuffled })) }, reply2)
  assert.equal(reply2._sent[0].payload.ids[0], 'gallery/Director/走一圈_2/frame_0000.png')
  assert.equal(fs.readFileSync(path.join(ctx.tmp, 'data', 'gallery', 'Director', '走一圈_2', 'frame_0000.png')).toString('base64'), 'AAAAAAAA0000')
})

test('POST /director/anim/export：name 守门（禁字符剥掉 / 空名回落 anim）+ 同名目录加序号', () => {
  ext.apply(ctx.api)
  const handler = ctx.routes.post.get('/director/anim/export')
  const one = (name) => {
    const reply = makeReply()
    handler({ body: Buffer.from(JSON.stringify({ name, frames: [{ time: 0, data: mkFrameData(0) }] })) }, reply)
    return reply._sent[0].payload
  }
  assert.equal(one('a<b>c:d').dir, 'gallery/Director/abcd')
  assert.equal(one('..').dir, 'gallery/Director/anim')      // 点号收尾不认 → 空回落 anim
  assert.equal(one('   ').dir, 'gallery/Director/anim_2')   // 空名同回落 → 同名目录加序号（首撞 _2，同 uniquePath 口径）
  assert.equal(one('dup').dir, 'gallery/Director/dup')
  assert.equal(one('dup').dir, 'gallery/Director/dup_2')    // 同名目录加序号
})

test('POST /director/anim/export：空 frames / 坏 dataURL 显式拒 director_anim_invalid', () => {
  ext.apply(ctx.api)
  const handler = ctx.routes.post.get('/director/anim/export')
  const reply1 = makeReply()
  handler({ body: Buffer.from(JSON.stringify({ name: 'x', frames: [] })) }, reply1)
  assert.equal(reply1._sent[0].payload.success, false)
  assert.equal(reply1._sent[0].payload.code, 'director_anim_invalid')
  const reply2 = makeReply()
  handler({ body: Buffer.from(JSON.stringify({ name: 'x' })) }, reply2)   // frames 缺省 = 空
  assert.equal(reply2._sent[0].payload.code, 'director_anim_invalid')
  const reply3 = makeReply()
  handler({ body: Buffer.from(JSON.stringify({ name: 'x', frames: [{ time: 0, data: 'nope' }] })) }, reply3)
  assert.equal(reply3._sent[0].payload.success, false)
  assert.equal(reply3._sent[0].payload.code, 'director_anim_invalid')
})

test('GET /director/status：不再带 dist 字段（库化后场景打进 page.js）', () => {
  ext.apply(ctx.api)
  const handler = ctx.routes.get.get('/director/status')
  const reply = makeReply()
  handler({}, reply)
  const body = reply._sent[0].payload
  assert.equal(body.installed, true)
  assert.equal(body.dist_source, undefined)
  assert.equal(body.dist_dir, undefined)
  assert.equal(body.caps.stage, true)
})

test('模型伺服兜底：/director-models/ 解析库 public/，非前缀放行、缺件显式 404、真文件伺服', () => {
  ext.apply(ctx.api)
  const fallback = ctx.fallbacks[0]
  // 非前缀：返回 false（让别的兜底接）
  assert.equal(fallback({ url: '/other/x' }, makeReply()), false)
  // 前缀内但文件不存在：显式 404
  const miss = makeReply()
  assert.equal(fallback({ url: '/director-models/models/nope.glb' }, miss), true)
  assert.equal(miss._sent[0].payload.success, false)
  assert.equal(miss._sent[0].payload.code, 'director_models_missing')
  // 真文件：解析到内联 lib/public，伺服 bodyMale.dirs.json（Buffer + json MIME）
  const hit = makeReply()
  assert.equal(fallback({ url: '/director-models/models/bodyMale.dirs.json' }, hit), true)
  const sent = hit._sent[0]
  assert.ok(Buffer.isBuffer(sent.payload) && sent.payload.length > 0, 'body 是非空 Buffer')
  assert.equal(sent.type, 'application/json')
})

test('姿势库伺服兜底：/pose-lib/ 解析数据根 pose/lib，缺级显式 503、真文件伺服', () => {
  ext.apply(ctx.api)
  const fallback = ctx.fallbacks[1]
  // 非前缀：返回 false（让别的兜底接）
  assert.equal(fallback({ url: '/other/x' }, makeReply()), false)
  // 数据根没有 pose/lib：显式 503（给同步指引）
  const noRoot = makeReply()
  assert.equal(fallback({ url: '/pose-lib/index.json' }, noRoot), true)
  assert.equal(noRoot._sent[0].payload.success, false)
  assert.equal(noRoot._sent[0].payload.code, 'director_poselib_unavailable')
  // 灌一级库 + 真文件：伺服 index.json（Buffer + json MIME）
  fs.mkdirSync(path.join(ctx.tmp, 'data', 'pose', 'lib'), { recursive: true })
  fs.writeFileSync(path.join(ctx.tmp, 'data', 'pose', 'lib', 'index.json'), '{"entries":[]}')
  const hit = makeReply()
  assert.equal(fallback({ url: '/pose-lib/index.json' }, hit), true)
  const sent = hit._sent[0]
  assert.ok(Buffer.isBuffer(sent.payload) && sent.payload.length > 0, 'body 是非空 Buffer')
  assert.equal(sent.type, 'application/json')
  // 越界：显式拒
  const esc = makeReply()
  assert.equal(fallback({ url: '/pose-lib/../../secret.json' }, esc), true)
  assert.equal(esc._sent[0].payload.success, false)
})

/* ── D3：agent 命令桥 + 工具表 ─────────────────────────────────────────────── */

test('apply：agent 命令桥两条路由在账（poll GET + result POST）', () => {
  ext.apply(ctx.api)
  assert.ok(ctx.routes.get.has('/director/agent/poll'))
  assert.ok(ctx.routes.post.has('/director/agent/result'))
})

test('director_scene_list：只读不受写闸 —— 空目录回 {shots: []}', async () => {
  ext.apply(ctx.api)
  const out = await toolByName('director_scene_list').run({ config: { current: () => ({}) } }, {})
  assert.deepEqual(out.shots, [])
})

test('写闸：agent_writes 未开 —— 四枚写工具显式拒 agent_writes_disabled', async () => {
  ext.apply(ctx.api)
  const svc = svcWithWrites(false)
  await assert.rejects(() => toolByName('director_scene_save').run(svc, { label: 'x' }),
    (exc) => exc.code === 'agent_writes_disabled')
  await assert.rejects(() => toolByName('director_scene_load').run(svc, { id: 'x' }),
    (exc) => exc.code === 'agent_writes_disabled')
  await assert.rejects(() => toolByName('director_screenshot').run(svc, {}),
    (exc) => exc.code === 'agent_writes_disabled')
  await assert.rejects(() => toolByName('director_scene_build').run(svc, { name: 'x', spec: {} }),
    (exc) => exc.code === 'agent_writes_disabled')
})

test('director_scene_save：给了 file 直存（不要页）—— 随后清单里出现', async () => {
  ext.apply(ctx.api)
  const svc = svcWithWrites(true)
  const out = await toolByName('director_scene_save').run(svc, { label: '开场', note: 'n', file: { subjects: [] } })
  assert.equal(out.label, '开场')
  assert.ok(out.id)
  await assert.rejects(() => toolByName('director_scene_save').run(svc, { label: '  ' }),
    (exc) => exc.code === 'director_bad_request')
  const list = await toolByName('director_scene_list').run(svc, {})
  assert.equal(list.shots.length, 1)
  assert.equal(list.shots[0].id, out.id)
})

test('页未打开：无 file 存 / 读 / 截图显式拒 director_page_unavailable', async () => {
  ext.apply(ctx.api)
  const svc = svcWithWrites(true)
  const saved = await toolByName('director_scene_save').run(svc, { label: 'shot', file: { subjects: [] } })
  await assert.rejects(() => toolByName('director_scene_save').run(svc, { label: 'x' }),
    (exc) => exc.code === 'director_page_unavailable')
  await assert.rejects(() => toolByName('director_scene_load').run(svc, { id: saved.id }),
    (exc) => exc.code === 'director_page_unavailable')
  await assert.rejects(() => toolByName('director_screenshot').run(svc, {}),
    (exc) => exc.code === 'director_page_unavailable')
})

test('命令桥往返：工具入队 → 页轮询领到 → 结果回账 → 截图落 gallery/Director/', async () => {
  ext.apply(ctx.api)
  const svc = svcWithWrites(true)
  const pollHandler = ctx.routes.get.get('/director/agent/poll')
  const resultHandler = ctx.routes.post.get('/director/agent/result')
  const first = makeReply()
  pollHandler({}, first) // 心跳：页活了
  const runPromise = toolByName('director_screenshot').run(svc, { name: 'smoke' })
  const second = makeReply()
  pollHandler({}, second)
  const cmds = second._sent[0].payload.commands
  assert.equal(cmds.length, 1)
  assert.equal(cmds[0].kind, 'snapshot')
  const resultReply = makeReply()
  resultHandler({
    body: Buffer.from(JSON.stringify({ id: cmds[0].id, ok: true, data: { dataUrl: `data:image/png;base64,${PNG_B64}` } })),
  }, resultReply)
  assert.equal(resultReply._sent[0].payload.matched, true)
  const out = await runPromise
  assert.match(out.id, /^gallery\/Director\//)
  assert.ok(fs.existsSync(path.join(ctx.tmp, 'data', 'gallery', 'Director', out.filename)))
})

test('命令桥往返：scene/export 序列化 live 舞台 → 存镜头（人数 / 道具计数进清单）', async () => {
  ext.apply(ctx.api)
  const svc = svcWithWrites(true)
  const pollHandler = ctx.routes.get.get('/director/agent/poll')
  const resultHandler = ctx.routes.post.get('/director/agent/result')
  pollHandler({}, makeReply())
  const runPromise = toolByName('director_scene_save').run(svc, { label: 'live' })
  const second = makeReply()
  pollHandler({}, second)
  const cmds = second._sent[0].payload.commands
  assert.equal(cmds[0].kind, 'scene/export')
  resultHandler({
    body: Buffer.from(JSON.stringify({
      id: cmds[0].id, ok: true, data: { file: { subjects: [{ kind: 'rig' }, { kind: 'prop' }] } },
    })),
  }, makeReply())
  await runPromise
  const list = await toolByName('director_scene_list').run(svc, {})
  assert.equal(list.shots.length, 1)
  assert.equal(list.shots[0].people, 1)
  assert.equal(list.shots[0].props, 1)
})

test('命令桥往返：scene/apply 读档套场 → 回镜头与套用计数', async () => {
  ext.apply(ctx.api)
  const svc = svcWithWrites(true)
  const saved = await toolByName('director_scene_save').run(svc, { label: '镜头', file: { subjects: [] } })
  const pollHandler = ctx.routes.get.get('/director/agent/poll')
  const resultHandler = ctx.routes.post.get('/director/agent/result')
  pollHandler({}, makeReply())
  const runPromise = toolByName('director_scene_load').run(svc, { id: saved.id })
  const second = makeReply()
  pollHandler({}, second)
  const cmds = second._sent[0].payload.commands
  assert.equal(cmds[0].kind, 'scene/apply')
  assert.equal(cmds[0].args.id, saved.id)
  resultHandler({
    body: Buffer.from(JSON.stringify({ id: cmds[0].id, ok: true, data: { rigsApplied: 1, propsApplied: 0, people: 1 } })),
  }, makeReply())
  const out = await runPromise
  assert.equal(out.id, saved.id)
  assert.equal(out.label, '镜头')
  assert.equal(out.people, 1)
})

test('命令桥：页执行失败 → director_page_action_failed（页给的原因原样上抛）', async () => {
  ext.apply(ctx.api)
  const svc = svcWithWrites(true)
  const pollHandler = ctx.routes.get.get('/director/agent/poll')
  const resultHandler = ctx.routes.post.get('/director/agent/result')
  pollHandler({}, makeReply())
  const runPromise = toolByName('director_screenshot').run(svc, {})
  const second = makeReply()
  pollHandler({}, second)
  const cmds = second._sent[0].payload.commands
  resultHandler({
    body: Buffer.from(JSON.stringify({ id: cmds[0].id, ok: false, error: '舞台未就绪' })),
  }, makeReply())
  await assert.rejects(() => runPromise, (exc) =>
    exc.code === 'director_page_action_failed' && exc.message.includes('舞台未就绪'))
})

test('命令桥：结果带未知 id → matched false（超时已收回，不算错）', () => {
  ext.apply(ctx.api)
  const reply = makeReply()
  ctx.routes.post.get('/director/agent/result')(
    { body: Buffer.from(JSON.stringify({ id: 'nope', ok: true })) }, reply)
  assert.equal(reply._sent[0].payload.matched, false)
})

test('命令桥超时：页不回话 → 显式拒 director_page_timeout', async () => {
  ext.apply(ctx.api)
  agentMod.pollCommands() // 心跳
  await assert.rejects(() => agentMod.requestPage('snapshot', {}, 30),
    (exc) => exc.code === 'director_page_timeout')
})

/* ── D3 补：director_stage 通用动作工具 ────────────────────────────────────── */

test('工具表六枚在账：scene_list / scene_save / scene_load / screenshot / stage / scene_build', () => {
  const names = tools.map((t) => t.name)
  assert.deepEqual(names, [
    'director_scene_list', 'director_scene_save', 'director_scene_load',
    'director_screenshot', 'director_stage', 'director_scene_build',
  ])
})

test('director_scene_build：闸开但 runner 不在（假扩展目录）→ director_scene_build_failed 不静默', async () => {
  ext.apply(ctx.api)
  const svc = svcWithWrites(true)
  await assert.rejects(() => toolByName('director_scene_build').run(svc, {
    name: 'probe',
    spec: { objects: [{ kind: 'box', size: [1, 1, 1], pos: [0, 0, 0.5] }] },
  }), (exc) => exc.code === 'director_scene_build_failed')
})

test('director_stage：写闸关着 —— 改场面的动作显式拒，只读动作不受闸（走到页检查）', async () => {
  ext.apply(ctx.api)
  const svc = svcWithWrites(false)
  await assert.rejects(() => toolByName('director_stage').run(svc, { action: 'member/add', args: { key: 'bodyFemale' } }),
    (exc) => exc.code === 'agent_writes_disabled')
  await assert.rejects(() => toolByName('director_stage').run(svc, { action: 'pose/apply', args: { id: 'x' } }),
    (exc) => exc.code === 'agent_writes_disabled')
  // 只读动作过了闸：页未开才轮到 director_page_unavailable
  await assert.rejects(() => toolByName('director_stage').run(svc, { action: 'meta/list' }),
    (exc) => exc.code === 'director_page_unavailable')
  await assert.rejects(() => toolByName('director_stage').run(svc, { action: 'pose/list', args: { q: '站' } }),
    (exc) => exc.code === 'director_page_unavailable')
})

test('director_stage：motion/find / describe / check 只读不受写闸（走到页检查）', async () => {
  ext.apply(ctx.api)
  const svc = svcWithWrites(false)
  await assert.rejects(() => toolByName('director_stage').run(svc, { action: 'motion/find', args: { q: '舞蹈' } }),
    (exc) => exc.code === 'director_page_unavailable')
  await assert.rejects(() => toolByName('director_stage').run(svc, { action: 'motion/describe', args: { key: 'walk' } }),
    (exc) => exc.code === 'director_page_unavailable')
  await assert.rejects(() => toolByName('director_stage').run(svc, { action: 'motion/check', args: {} }),
    (exc) => exc.code === 'director_page_unavailable')
})

test('director_stage：空 action 显式拒 director_bad_request', async () => {
  ext.apply(ctx.api)
  const svc = svcWithWrites(true)
  agentMod.pollCommands()
  await assert.rejects(() => toolByName('director_stage').run(svc, { action: '  ' }),
    (exc) => exc.code === 'director_bad_request')
})

test('director_stage 往返：动作 + 入参原样进页，页回的数据原样交回', async () => {
  ext.apply(ctx.api)
  const svc = svcWithWrites(true)
  const pollHandler = ctx.routes.get.get('/director/agent/poll')
  const resultHandler = ctx.routes.post.get('/director/agent/result')
  pollHandler({}, makeReply())
  const runPromise = toolByName('director_stage').run(svc, { action: 'member/add', args: { key: 'bodyFemale' } })
  const second = makeReply()
  pollHandler({}, second)
  const cmds = second._sent[0].payload.commands
  assert.equal(cmds.length, 1)
  assert.equal(cmds[0].kind, 'stage/action')
  assert.equal(cmds[0].args.action, 'member/add')
  assert.deepEqual(cmds[0].args.args, { key: 'bodyFemale' })
  resultHandler({
    body: Buffer.from(JSON.stringify({ id: cmds[0].id, ok: true, data: { members: [{ id: 1, key: 'bodyFemale' }] } })),
  }, makeReply())
  const out = await runPromise
  assert.deepEqual(out.members, [{ id: 1, key: 'bodyFemale' }])
})

test('director_stage：页上动作失败 → director_page_action_failed（库给的原因原样上抛）', async () => {
  ext.apply(ctx.api)
  const svc = svcWithWrites(true)
  const pollHandler = ctx.routes.get.get('/director/agent/poll')
  const resultHandler = ctx.routes.post.get('/director/agent/result')
  pollHandler({}, makeReply())
  const runPromise = toolByName('director_stage').run(svc, { action: 'prop/add', args: { key: 'nope' } })
  const second = makeReply()
  pollHandler({}, second)
  const cmds = second._sent[0].payload.commands
  resultHandler({
    body: Buffer.from(JSON.stringify({ id: cmds[0].id, ok: false, error: '缺少道具 key' })),
  }, makeReply())
  await assert.rejects(() => runPromise, (exc) =>
    exc.code === 'director_page_action_failed' && exc.message.includes('缺少道具 key'))
})
