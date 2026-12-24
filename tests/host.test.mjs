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

test('apply：挂状态与导出两条路由 + 静态兜底', () => {
  ext.apply(ctx.api)
  assert.ok(ctx.routes.get.has('/director/status'))
  assert.ok(ctx.routes.post.has('/director/export-screenshot'))
  assert.equal(ctx.fallbacks.length, 1)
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

test('静态兜底：/director-dist/ 前缀越界与缺件显式错误', () => {
  ext.apply(ctx.api)
  const fallback = ctx.fallbacks[0]
  // 不在前缀内：返回 false（让别的兜底接）
  const reply0 = makeReply()
  assert.equal(fallback({ url: '/other/x' }, reply0), false)
  // 前缀内但文件不存在：404 显式
  const reply1 = makeReply()
  assert.equal(fallback({ url: '/director-dist/nope.js' }, reply1), true)
  assert.equal(reply1._sent[0].payload.success, false)
})
