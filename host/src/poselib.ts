/**
 * poselib.ts — 姿势库伺服：`/pose-lib/*` → `<数据根>/pose/lib/*`（合并后的只读姿势库）。
 *
 * pose-ext 退役后，导演台的姿势面板照旧读 `/pose-lib/`（合并索引 index.json + 整场 scene JSON +
 * 预览图）。库由同步脚本从仓库 pose-lib/ 灌进数据根；数据根没有这一级时返回 null，路由优雅 503
 * 并给同步指引（与导演台姿势面板弹窗的指引同口径）。前缀与 pose-ext 时代同名，前端常量不改。
 */
import fs from 'node:fs'
import path from 'node:path'
import { dataDir } from './director-consts.js'

/** 伺服前缀（末尾恒带 `/`）。 */
export const POSELIB_PREFIX = '/pose-lib'

const TYPES: Record<string, string> = {
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.glb': 'model/gltf-binary',
  '.gltf': 'model/gltf+json',
}

/** 数据根的合并姿势库目录；不存在返回 null。 */
export function poselibRoot(): string | null {
  const root = path.join(dataDir(), 'pose', 'lib')
  return fs.existsSync(root) ? root : null
}

/** 伺服 /pose-lib/ 下单个文件（越界与缺件显式错误，不回空白）。 */
export function servePoseLib(rel: string): { body: Buffer; type: string } {
  const root = poselibRoot()
  if (!root) throw new Error('poselib_unavailable')
  const target = path.resolve(path.join(root, rel))
  if (!target.startsWith(root + path.sep)) throw new Error('path_forbidden')
  if (!fs.existsSync(target) || !fs.statSync(target).isFile()) throw new Error('not_found')
  const type = TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream'
  return { body: fs.readFileSync(target), type }
}