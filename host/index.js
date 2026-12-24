// Compiled from host/src/index.ts + director.ts + director-consts.ts (v1 skeleton).
// The ext loads host/index.js directly (manifest.host). ESM: no __dirname — use import.meta.url.
// 路径全部走 api.paths（ bindEnv 模式，与 pose-ext 同口径）：测试假 api 注 tmp 目录。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const API = '/director'

// bindEnv：apply 时把 api.paths capturing 进模块级变量（与 pose-ext bindEnv 同口径）。
let P = null
function bindEnv(api) {
  P = api.paths
}
function dataDir() { return P.dataDir() }
function galleryDir() { return P.galleryDir() }
function packageDistDir() { return path.join(__dirname, '..', 'dist') }
function directorDir() {
  const dir = path.join(dataDir(), 'director')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
function exportDir() {
  const dir = path.join(galleryDir(), 'Director')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

class DirectorError extends Error {
  constructor(code, message, status = 400) {
    super(message)
    this.code = code
    this.status = status
    this.name = 'DirectorError'
  }
}

function statusPayload() {
  const installed = fs.existsSync(packageDistDir())
  return {
    installed,
    dist_source: 'packaged',
    dist_dir: packageDistDir(),
    caps: { stage: installed, screenshot: true, export: true },
    export_dir: exportDir(),
    hint: installed ? '' : '3D 场景包未构建：先跑 npm run build，再同步场景包。',
  }
}
function uniquePath(dir, stem, ext) {
  let candidate = path.join(dir, stem + ext)
  let n = 1
  while (fs.existsSync(candidate)) {
    n += 1
    candidate = path.join(dir, `${stem}_${n}${ext}`)
  }
  return candidate
}
function exportScreenshot(dataUrl, name = '') {
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl ?? '').trim())
  if (!m) throw new DirectorError('director_export_invalid', '截图不是 dataURL（期望 data:image/png;base64,…）')
  const ext = m[1] === 'png' ? '.png' : '.jpg'
  const base = path.basename(String(name || 'shot')).replace(/\.[^.]+$/, '') || 'shot'
  const dest = uniquePath(exportDir(), base, ext)
  fs.writeFileSync(dest, Buffer.from(m[2], 'base64'))
  return { filename: path.basename(dest), id: `gallery/Director/${path.basename(dest)}` }
}

const EXT_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.mp4': 'video/mp4',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
  '.wasm': 'application/wasm',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
}

function serveFrom(prefix, rootDir, rel) {
  const target = path.join(rootDir, rel)
  const resolved = path.resolve(target)
  const root = path.resolve(rootDir)
  if (!resolved.startsWith(root + path.sep) && resolved !== root) {
    throw new Error(`path_forbidden: ${rel}`)
  }
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
    throw new Error(`ext_static_missing: ${rel}`)
  }
  const ext = path.extname(resolved).toLowerCase()
  return { body: fs.readFileSync(resolved), type: EXT_TYPES[ext] || 'application/octet-stream' }
}

function sendJson(reply, payload, status = 200) {
  reply.status(status).type('application/json').send(payload)
}
function fail(reply, text, status = 400, code = 'director_bad_request') {
  sendJson(reply, { success: false, code, error: text }, status)
}
function jsonBody(req) {
  try {
    const body = req.body
    const text = Buffer.isBuffer(body) ? body.toString('utf8')
      : body === null || body === undefined ? '' : String(body)
    const data = JSON.parse(text)
    return data ?? {}
  } catch {
    throw new DirectorError('director_bad_request', '请求体不是 JSON')
  }
}

export default {
  apply(api) {
    bindEnv(api)
    api.log.info(`director extension applied (id=${api.id}, dir=${api.dir})`)

    api.fallback((req, reply) => {
      const url = req.url || ''
      if (!url.startsWith('/director-dist/')) return false
      const rel = url.slice('/director-dist/'.length).split('?')[0]
      try {
        const { body, type } = serveFrom('/director-dist', api.dir, rel)
        reply.type(type).send(body)
        return true
      } catch (exc) {
        fail(reply, String(exc instanceof Error ? exc.message : exc), 404, 'director_static_missing')
        return true
      }
    })

    api.http.get(`${API}/status`, (_req, reply) => {
      sendJson(reply, statusPayload())
    })

    api.http.post(`${API}/export-screenshot`, (req, reply) => {
      try {
        const body = jsonBody(req)
        const res = exportScreenshot(String(body.data ?? ''), String(body.name ?? ''))
        sendJson(reply, { success: true, ...res }, 201)
      } catch (exc) {
        if (exc instanceof DirectorError) {
          fail(reply, exc.message, exc.status, exc.code)
          return
        }
        throw exc
      }
    })
  },
}
