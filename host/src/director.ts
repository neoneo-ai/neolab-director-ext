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
import { API, DIRECTOR_ERROR_CODES, bindEnv, dataDir, galleryDir } from './director-consts.js'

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

/** 状态：页面三条闸门（形状闸 / 自动重查 / 桥看门狗）都认 installed 必须是真布尔。
 * 阶段 2：3D 场景经 3d-pose-art 库打进 page.js（客户端直渲），宿主侧 installed 反映「后端扩展就绪」（apply 后恒真）。 */
export function statusPayload(): Record<string, unknown> {
  return {
    installed: true,
    caps: { stage: true, screenshot: true, export: true },
    export_dir: exportDir(),
    hint: '',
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

/* ── 镜头存档（<数据根>/director/shots/）────────────────────────────────────
   一条镜头 = { id, label, updatedAt, meta, file }，file 即 stage.exportSceneFile({})
   的 3dpose.scene/1（素体 + 姿势 + 道具 + 机位都在里面）。id 由 label 归一去重，
   守门与 pose 的 scenes/ 同口径：Windows 禁字符与点号收尾不认。 */

export interface ShotMeta {
  note?: string
  duration?: number
  transition?: string
}

export interface ShotSummary {
  id: string
  label: string
  updatedAt: string
  people: number
  props: number
}

function shotsDir(): string {
  const dir = path.join(directorDir(), 'shots')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

function safeShotName(raw: string): string {
  const base = path.basename(String(raw ?? '')).replace(/[<>:"/\\|?*]/g, '').replace(/\.+$/, '').trim()
  if (!base) throw new DirectorError('director_bad_request', '镜头名不能为空或全为禁字符')
  return base
}

function countSubjects(file: unknown, kind: string): number {
  const subjects = (file as { subjects?: unknown[] } | null)?.subjects
  return Array.isArray(subjects) ? subjects.filter((s) => (s as { kind?: string })?.kind === kind).length : 0
}

export function listShots(): { shots: ShotSummary[] } {
  const dir = shotsDir()
  const shots: ShotSummary[] = []
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue
    try {
      const rec = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as Record<string, unknown>
      shots.push({
        id: String(rec.id ?? path.basename(name, '.json')),
        label: String(rec.label ?? ''),
        updatedAt: String(rec.updatedAt ?? ''),
        people: countSubjects(rec.file, 'rig'),
        props: countSubjects(rec.file, 'prop'),
      })
    } catch {
      /* 坏文件跳过：一条存坏不该让整列表打不开 */
    }
  }
  shots.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
  return { shots }
}

export function saveShot(label: string, file: unknown, meta: ShotMeta = {}): { id: string } {
  if (!file || typeof file !== 'object' || !Array.isArray((file as { subjects?: unknown }).subjects)) {
    throw new DirectorError('director_bad_request', '镜头不是场景文件（要带 subjects 数组）')
  }
  const stem = safeShotName(label)
  const dir = shotsDir()
  let candidate = path.join(dir, `${stem}.json`)
  let n = 1
  while (fs.existsSync(candidate)) {
    n += 1
    candidate = path.join(dir, `${stem}_${n}.json`)
  }
  const rec = {
    id: path.basename(candidate, '.json'),
    label: String(label).trim() || stem,
    updatedAt: new Date().toISOString(),
    meta: meta ?? {},
    file,
  }
  fs.writeFileSync(candidate, JSON.stringify(rec, null, 2))
  return { id: rec.id }
}

export function readShot(id: string): Record<string, unknown> {
  const stem = safeShotName(id)
  const dest = path.join(shotsDir(), `${stem}.json`)
  if (!fs.existsSync(dest)) throw new DirectorError('director_not_found', `镜头不存在：${id}`, 404)
  return JSON.parse(fs.readFileSync(dest, 'utf8')) as Record<string, unknown>
}

export function deleteShot(id: string): { success: true } {
  const stem = safeShotName(id)
  const dest = path.join(shotsDir(), `${stem}.json`)
  if (!fs.existsSync(dest)) throw new DirectorError('director_not_found', `镜头不存在：${id}`, 404)
  fs.unlinkSync(dest)
  return { success: true }
}

export { API, DIRECTOR_ERROR_CODES, bindEnv }
