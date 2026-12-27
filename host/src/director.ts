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
import { spawn } from 'node:child_process'
import { API, DIRECTOR_ERROR_CODES, bindEnv, dataDir, extConfig, extDir, extLog, galleryDir } from './director-consts.js'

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

/** HDRI 库根：<数据根>/director/hdri（一个 symlink，指到真 HDRI 目录——代码只认这条本地路径，
 *  不硬编码 UNC；链接断了渲染照跑，只是没环境光）。 */
export function hdriDir(): string {
  return path.join(dataDir(), 'director', 'hdri')
}

/** 列 HDRI 库里的 .exr / .hdr（名字 + 字节数）；目录不在回空表。 */
export function listHdri(): { hdris: Array<{ name: string; size: number }> } {
  const dir = hdriDir()
  const hdris: Array<{ name: string; size: number }> = []
  if (!fs.existsSync(dir)) return { hdris }
  for (const name of fs.readdirSync(dir)) {
    if (!/\.(exr|hdr)$/i.test(name)) continue
    try {
      hdris.push({ name, size: fs.statSync(path.join(dir, name)).size })
    } catch { /* 坏条目跳过 */ }
  }
  hdris.sort((a, b) => a.name.localeCompare(b.name))
  return { hdris }
}

/** 读库裡一个 HDRI 的字节（basename 守门防穿越）：three.js 侧从这条 URL 载同一份光。 */
export function readHdri(name: string): Buffer {
  const stem = path.basename(String(name ?? ''))
  if (!stem) throw new DirectorError('director_bad_request', 'HDRI 名不合法')
  const dest = path.join(hdriDir(), stem)
  if (!fs.existsSync(dest)) throw new DirectorError('director_not_found', `HDRI 库里没有：${stem}`, 404)
  return fs.readFileSync(dest)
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

/* ── 动画参考帧导出（anim-ref-loop）：一条动画一个目录 ────────────────────────
 * 页面逐帧取画布（anim/frames）→ 本路由落盘 gallery/Director/<name>/frame_%04d.png。
 * 采样：>9 枚均匀取 9（含首尾）—— 引擎 ref_images 上限 9（REF_LIMITS），超出明账不静默截。 */

/** 参考帧上限：与引擎 REF_LIMITS.ref_images 同数（schema.py），超了引擎也吃不下。 */
export const MAX_REF_FRAMES = 9

/** 目录名守门：basename + 剥 Windows 禁字符 + 点号收尾不认（safeShotName 同口径），空回落 anim。 */
function safeAnimDirName(raw: string): string {
  const base = path.basename(String(raw ?? '')).replace(/[<>:"/\\|?*]/g, '').replace(/\.+$/, '').trim()
  return base || 'anim'
}

/** 唯一目录名：同名追加序号（与 uniquePath 同口径）。 */
function uniqueDirName(parent: string, stem: string): string {
  let candidate = path.join(parent, stem)
  let n = 1
  while (fs.existsSync(candidate)) {
    n += 1
    candidate = path.join(parent, `${stem}_${n}`)
  }
  return candidate
}

export interface AnimFrame {
  time: number
  data: string
}

/**
 * 动画参考帧落盘：frames 按 time 升序，>MAX_REF_FRAMES 均匀采样（含首尾），
 * 每枚解码成 png 写进 <name>/frame_%04d.png。回 {dir, ids, fps, seconds, sampled} ——
 * 只回媒体坐标不回像素（工具结果预算）。空帧 / 坏 dataURL 显式拒 director_anim_invalid。
 */
export function exportAnimFrames(
  name: string,
  fps: number,
  seconds: number,
  frames: AnimFrame[],
): Record<string, unknown> {
  const list = Array.isArray(frames) ? frames : []
  if (!list.length) throw new DirectorError('director_anim_invalid', '帧序列为空（anim/frames 没取到帧）')
  const sorted = [...list]
    .map((f, i) => ({
      time: Number.isFinite(Number(f?.time)) ? Number(f.time) : i,
      data: String(f?.data ?? ''),
    }))
    .sort((a, b) => a.time - b.time)
  const dataUrl = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=]+)$/
  for (let i = 0; i < sorted.length; i++) {
    if (!dataUrl.test(sorted[i].data.trim())) {
      throw new DirectorError('director_anim_invalid', `第 ${i} 帧不是 dataURL（期望 data:image/png;base64,…）`)
    }
  }
  const n = sorted.length
  const sampled = n > MAX_REF_FRAMES
  const picked: number[] = []
  if (sampled) {
    for (let i = 0; i < MAX_REF_FRAMES; i++) {
      const idx = Math.round((i * (n - 1)) / (MAX_REF_FRAMES - 1))
      if (!picked.includes(idx)) picked.push(idx)
    }
  } else {
    for (let i = 0; i < n; i++) picked.push(i)
  }
  const parent = exportDir()
  const dirName = uniqueDirName(parent, safeAnimDirName(name))
  fs.mkdirSync(dirName, { recursive: true })
  const ids: string[] = []
  for (let i = 0; i < picked.length; i++) {
    const m = dataUrl.exec(sorted[picked[i]].data.trim()) as RegExpExecArray
    const file = `frame_${String(i).padStart(4, '0')}.png`
    fs.writeFileSync(path.join(dirName, file), Buffer.from(m[2], 'base64'))
    ids.push(`gallery/Director/${path.basename(dirName)}/${file}`)
  }
  const fpsNum = Number.isFinite(fps) && fps > 0 ? fps : 24
  const secondsNum = Number.isFinite(seconds) && seconds > 0 ? seconds : n / fpsNum
  return {
    dir: `gallery/Director/${path.basename(dirName)}`,
    ids,
    fps: fpsNum,
    seconds: secondsNum,
    sampled,
  }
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

/* ── 布景场景库（Blender 布景 → 导演台）：两处根合并，同名数据根优先 ────────────────
 * ① <扩展目录>/scripts/blender/scenes/out/*.glb —— build_interior / build_stage 的出厂产物；
 * ② <数据根>/director/scenes/*.glb —— 布景面板「上传 .glb」写的（用户自己的布景）。
 * 列表两处合并（同名用户版覆盖出厂版）；读文件先认数据根。web/src/sets.ts 是消费方。 */

function scenesShipDir(extDir: string): string {
  return path.join(extDir, 'scripts', 'blender', 'scenes', 'out')
}

function scenesDir(): string {
  const dir = path.join(directorDir(), 'scenes')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}

export interface SceneSummary {
  name: string
  size: number
  source: 'builtin' | 'user'
}

export function listScenes(extDir: string): { scenes: SceneSummary[] } {
  const found = new Map<string, SceneSummary>()
  const scan = (dir: string, source: SceneSummary['source']) => {
    if (!fs.existsSync(dir)) return
    for (const name of fs.readdirSync(dir)) {
      if (!name.toLowerCase().endsWith('.glb')) continue
      try {
        found.set(name, { name, size: fs.statSync(path.join(dir, name)).size, source })
      } catch { /* 坏条目跳过 */ }
    }
  }
  scan(scenesShipDir(extDir), 'builtin')
  scan(scenesDir(), 'user')   // 后扫覆盖先扫：同名用户版赢
  const scenes = [...found.values()].sort((a, b) => a.name.localeCompare(b.name))
  return { scenes }
}

function scenePath(name: string, extDir: string): string {
  const stem = path.basename(String(name ?? ''))
  // .seats.json 是布景的座位锚点侧车（scene_util.write_seats 出）：与 glb 同一条
  // 路由伺服 —— 页面侧 loadSet 用读 cast 的同一份 reqJson 取它。
  const low = stem.toLowerCase()
  if (!low.endsWith('.glb') && !low.endsWith('.seats.json')) {
    throw new DirectorError('director_bad_request', '布景名要以 .glb（或侧车 .seats.json）结尾')
  }
  for (const dir of [scenesDir(), scenesShipDir(extDir)]) {
    const dest = path.join(dir, stem)
    if (fs.existsSync(dest)) return dest
  }
  throw new DirectorError('director_not_found', `布景库里没有：${stem}`, 404)
}

export function readScene(name: string, extDir: string): Buffer {
  return fs.readFileSync(scenePath(name, extDir))
}

/** base64 glb → <数据根>/director/scenes/<name>.glb（名字守门：禁字符剥掉、强制 .glb 后缀、同名加序号）。 */
export function saveScene(name: string, glbBase64: string): { name: string } {
  const raw = String(glbBase64 ?? '').trim()
  const b64 = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw
  if (!/^[A-Za-z0-9+/=]+$/.test(b64) || b64.length < 16) {
    throw new DirectorError('director_export_invalid', 'glb 不是 base64（期望文件的 base64）')
  }
  let stem = path.basename(String(name ?? '')).replace(/[<>:"/\\|?*]/g, '').replace(/\.+$/, '').trim()
  if (!stem) stem = 'set'
  if (!/\.glb$/i.test(stem)) stem = `${stem.replace(/\.gltf$/i, '') || 'set'}.glb`
  const dir = scenesDir()
  let candidate = path.join(dir, stem)
  let n = 1
  while (fs.existsSync(candidate)) {
    n += 1
    candidate = path.join(dir, `${stem.replace(/\.glb$/i, '')}_${n}.glb`)
  }
  fs.writeFileSync(candidate, Buffer.from(b64, 'base64'))
  return { name: path.basename(candidate) }
}

/* ── 布景随场人物（cast）：一套布景可以带「几个人 + 姿势 + 走位」，存成 <stem>.cast.json。
 *  导演台装载布景后若有 cast 就套回去（多人 / 带姿势），没存过就保持场上素体。 ── */
function castStem(name: string): string {
  const stem = path.basename(String(name ?? '')).replace(/[<>:"/\\|?*]/g, '').replace(/\.glb$/i, '').replace(/\.+$/, '').trim()
  if (!stem) throw new DirectorError('director_bad_request', '布景名缺失')
  return stem
}

export function readSceneCast(name: string, extDir: string): Record<string, unknown> | null {
  const stem = castStem(name)
  for (const dir of [scenesDir(), scenesShipDir(extDir)]) {
    const dest = path.join(dir, `${stem}.cast.json`)
    if (fs.existsSync(dest)) {
      try { return JSON.parse(fs.readFileSync(dest, 'utf8')) as Record<string, unknown> } catch { return null }
    }
  }
  return null
}

export function saveSceneCast(name: string, file: unknown): { name: string } {
  const stem = castStem(name)
  const dir = scenesDir()
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, `${stem}.cast.json`), JSON.stringify(file ?? {}, null, 2))
  return { name: `${stem}.cast.json` }
}

/* ── llm_window 协调已拆（2026-12-26 实测）───────────────────────────────────────
 * Blender headless 建景对 GPU 的占用很小（OPTIX 整程利用率峰值 ~11%、显存增量 ~1GB 量级），
 * 为它卸 / 装本地 LLM 驻留不划算 —— 建景腿直接跑。
 * 要再协调：在建景腿前后开 / 还 studio 的 sharedManager（llm_window）。
 * 旧「描述 look → LLM 写 bpy → 直渲」渲染腿同日撤（run_render.mjs / render_scene.py 删）。 */

/** 一句话建景（agent 工具 director_scene_build 的宿主腿）：声明式 spec → build_spec.py
 *  headless Blender 建景 + 预览帧 + 导 glb 进布景库（<扩展目录>/scripts/blender/scenes/out/），
 *  布景面板与 listScenes 直接认。spec 同落 <name>.spec.json 留档可复改。写闸在工具侧。 */
export function buildScene(
  name: string,
  spec: unknown,
  opts: { samples?: number; resx?: number; resy?: number; frames?: number; timeoutMs?: number } = {},
): Promise<{ name: string; glb: string; png: string; glbBytes: number }> {
  const stem = path.basename(String(name ?? '')).replace(/[<>:"/\\|?*]/g, '').replace(/\.+$/, '').trim() || 'scene'
  const outDir = scenesShipDir(extDir())
  fs.mkdirSync(outDir, { recursive: true })
  const specPath = path.join(outDir, `${stem}.spec.json`)
  fs.writeFileSync(specPath, JSON.stringify(spec ?? {}, null, 2))
  const argv = [
    path.join(extDir(), 'scripts', 'blender', 'run_scene.mjs'),
    '--spec', specPath,
    '--out', outDir,
  ]
  if (opts.samples) argv.push('--samples', String(opts.samples))
  if (opts.resx) argv.push('--resx', String(opts.resx))
  if (opts.resy) argv.push('--resy', String(opts.resy))
  if (opts.frames && opts.frames > 1) argv.push('--frames', String(opts.frames))
  const timeout = opts.timeoutMs ?? 300_000
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, argv, { cwd: extDir(), stdio: ['ignore', 'pipe', 'pipe'] })
    let tail = ''
    const timer = setTimeout(() => { child.kill(); }, timeout)
    child.stdout.on('data', (d) => { tail = (tail + String(d)).slice(-4000) })
    child.stderr.on('data', (d) => { tail = (tail + String(d)).slice(-4000) })
    child.on('error', (err) => { clearTimeout(timer); reject(new DirectorError('director_scene_build_failed', String(err), 500)) })
    child.on('close', (code) => {
      clearTimeout(timer)
      if (code !== 0) {
        reject(new DirectorError('director_scene_build_failed', `Blender 建景失败（exit ${code}）：${tail.slice(-400)}`, 500))
        return
      }
      const glb = path.join(outDir, `${stem}.glb`)
      const png = path.join(outDir, `${stem}.png`)
      if (!fs.existsSync(glb)) {
        reject(new DirectorError('director_scene_build_failed', `没产出 glb：${tail.slice(-400)}`, 500))
        return
      }
      resolve({ name: `${stem}.glb`, glb, png, glbBytes: fs.statSync(glb).size })
    })
  })
}

export { API, DIRECTOR_ERROR_CODES, bindEnv }
