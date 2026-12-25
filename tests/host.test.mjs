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

const PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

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
beforeEach(() => { ctx = makeFakeApi() })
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
