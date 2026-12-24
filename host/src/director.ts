/**
 * director.ts — 导演台核心（v1 骨架）：状态 + 截图导出 + 静态伺服。
 *
 * v1 只立骨架：3D 场景与截图采集在页面侧待接入，宿主侧先给
 *   1) /director/status   —— installed / caps / export_dir（页面三条闸门认这一份）；
 *   2) /director/export-screenshot —— 页面交一张 dataURL，落 gallery/Director/（媒体坐标交回）；
 *   3) 静态前缀 /director-dist —— 3D 场景包（待 3d-pose-art 同谱系构建）。
 *
 * 路径全部走 api.paths（bindEnv 模式，与 pose-ext 同口径）。
 * 错误形状 { success: false, code, error }（DirectorError 的 status/code 原样保留）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { API, DIRECTOR_ERROR_CODES, bindEnv, dataDir, distSource, galleryDir, packageDistDir, serveFrom } from './director-consts.js'

export class DirectorError extends Error {
  readonly code: string
  readonly status: number
  constructor(code: string, message: string, status = 400) {
    super(message)
    this.code = code
    this.status = status
    this.name = 'DirectorError'
  }
}

/** 数据根：<数据根>/director/（场景存档住这里，v1 先不写）。 */
export function directorDir(): string {
  const dir = path.join(dataDir(), 'director')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** 导出帧根：gallery/Director/（与 pose-ext 的 gallery/Pose/ 同口径，媒体坐标可取用）。 */
export function exportDir(): string {
  const dir = path.join(galleryDir(), 'Director')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

/** 状态：页面三条闸门（形状闸 / 自动重查 / 桥看门狗）都认 installed 必须是真布尔。 */
export function statusPayload(): Record<string, unknown> {
  const installed = fs.existsSync(packageDistDir())
  return {
    installed,
    dist_source: distSource(),
    dist_dir: packageDistDir(),
    caps: { stage: installed, screenshot: true, export: true },
    export_dir: exportDir(),
    hint: installed ? '' : '3D 场景包未构建：先跑 npm run build，再同步场景包。',
  }
}

/** dataURL → gallery/Director/ 一张 png（base64 解码，落盘名守门：同名追加序号）。 */
export function exportScreenshot(dataUrl: string, name = ''): Record<string, unknown> {
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl ?? '').trim())
  if (!m) throw new DirectorError('director_export_invalid', '截图不是 dataURL（期望 data:image/png;base64,…）')
  const ext = m[1] === 'png' ? '.png' : '.jpg'
  const [stem, safeExt] = splitName(String(name || 'shot'), ext)
  const dest = uniquePath(exportDir(), stem, safeExt)
  fs.writeFileSync(dest, Buffer.from(m[2], 'base64'))
  return { filename: path.basename(dest), id: `gallery/Director/${path.basename(dest)}` }
}

function splitName(name: string, ext: string): [string, string] {
  const base = path.basename(name).replace(/\.[^.]+$/, '')
  return [base || 'shot', ext]
}

function uniquePath(dir: string, stem: string, ext: string): string {
  let candidate = path.join(dir, stem + ext)
  let n = 1
  while (fs.existsSync(candidate)) {
    n += 1
    candidate = path.join(dir, `${stem}_${n}${ext}`)
  }
  return candidate
}

export { API, DIRECTOR_ERROR_CODES, bindEnv, serveFrom }
