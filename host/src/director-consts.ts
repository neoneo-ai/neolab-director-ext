/**
 * director-consts.ts — 常量与静态伺服（v1 骨架）。
 * 路径全部走 api.paths（bindEnv 模式，与 pose-ext 同口径）。
 */
import fs from 'node:fs'
import path from 'node:path'

export const API = '/director'

export const DIRECTOR_ERROR_CODES = {
  bad_request: 'director_bad_request',
  export_invalid: 'director_export_invalid',
  not_found: 'director_not_found',
} as const

// bindEnv：apply 时把 api.paths capturing 进模块级变量。
let P: import('./contract.js').ExtPaths | null = null
export function bindEnv(api: import('./contract.js').ExtApi): void {
  P = api.paths
}
export function dataDir(): string {
  if (!P) throw new Error('bindEnv not called')
  return P.dataDir()
}

export function galleryDir(): string {
  if (!P) throw new Error('bindEnv not called')
  return P.galleryDir()
}

export function distSource(): string {
  return 'packaged'
}

export function packageDistDir(): string {
  // dist/ 住在扩展目录本身（manifest.static 的 root 指向它）。
  return path.join(__dirname, '..', '..', 'dist')
}

const EXT_TYPES: Record<string, string> = {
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

/** 静态伺服：前缀 → 扩展目录内的相对名（越界与缺件显式错误，不回空白）。 */
export function serveFrom(prefix: string, rootDir: string, rel: string): { body: Buffer; type: string } {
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
