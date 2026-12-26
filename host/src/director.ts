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
  if (!stem.toLowerCase().endsWith('.glb')) throw new DirectorError('director_bad_request', '布景名要以 .glb 结尾')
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

/* ── Blender 渲染腿（最小闭环的 host 侧）：glb → headless blender → 帧落 gallery ───────
   浏览器够不到 blender.exe，只能 host spawn。glb 由页面 stage.exportSceneGLB() 交出（base64），
   渲染脚本在扩展 scripts/blender/（render_scene.py + run_render.mjs）。帧复制进 gallery/Director/
   交回媒体坐标，画布 / 生视频 / 手都能取用。 */

function runRunner(runner: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [runner, ...args], { stdio: ['ignore', 'pipe', 'pipe'] })
    let tail = ''
    child.stdout.on('data', (d) => { tail = (tail + String(d)).slice(-4000) })
    child.stderr.on('data', (d) => { tail = (tail + String(d)).slice(-4000) })
    child.on('error', reject)
    child.on('close', (code) => {
      if (code === 0) resolve()
      else reject(new DirectorError('director_blender_failed', `Blender 渲染失败（exit ${code}）：${tail.slice(-500)}`, 500))
    })
  })
}

/* ── llm_window 协调（与生图 / 生视频同一本账）────────────────────────────────────
 * 本地 LLM 驻显存，Cycles GPU 渲染跟它抢资源：渲染前开窗口（卸 LLM 驻留）、终态后恢复 ——
 * 口径同 engine_proxy / providers。管理器是机器级单例（同一 ESM 实例），扩展侧按候选路径
 * 动态 import studio dist 拿 sharedManager；拿不到就记一行、照渲染（不挡建景 / 渲染腿）。 */
type LlmWindowMod = {
  sharedManager?: { open(o: { mode: string }): Promise<unknown>; release(): Promise<unknown> }
} | null
let llmMod: LlmWindowMod = null
let llmTried = false

async function loadLlmWindow(): Promise<LlmWindowMod> {
  if (llmTried) return llmMod
  llmTried = true
  const cands = [
    '../../neolab/studio/host/dist/core/llm_window.js',
    '../../../neolab/studio/host/dist/core/llm_window.js',
  ]
  for (const c of cands) {
    try {
      llmMod = (await import(c)) as LlmWindowMod
      return llmMod
    } catch { /* 下一候选 */ }
  }
  extLog()?.warn?.('llm_window：拿不到共享管理器（studio dist 不在候选路径），GPU 渲染照跑不协调')
  return null
}

async function withLlmWindow<T>(fn: () => Promise<T>): Promise<T> {
  const mode = String(extConfig().llm_window ?? 'auto')
  if (mode === 'off') return fn()
  const llm = await loadLlmWindow()
  if (!llm?.sharedManager) return fn()
  let opened = false
  try {
    opened = Boolean(await llm.sharedManager.open({ mode }))
  } catch {
    opened = false
  }
  if (opened) extLog()?.info?.(`llm_window 已开（${mode}）：GPU 渲染期间 LLM 驻留让位`)
  try {
    return await fn()
  } finally {
    if (opened) {
      void llm.sharedManager.release().catch(() => undefined)
      extLog()?.info?.('llm_window 已恢复')
    }
  }
}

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
  return withLlmWindow(() => new Promise((resolve, reject) => {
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
  }))
}

export async function renderBlender(
  glbBase64: string,
  opts: { frames?: number; fps?: number; engine?: string; name?: string; look?: string; hdri?: string; hdriName?: string; extDir: string },
): Promise<Record<string, unknown>> {
  const raw = String(glbBase64 ?? '').trim()
  const b64 = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw
  if (!/^[A-Za-z0-9+/=]+$/.test(b64) || b64.length < 16) {
    throw new DirectorError('director_export_invalid', 'glb 不是 base64（期望 stage.exportSceneGLB() 的 binary）')
  }
  const stem = safeShotName(opts.name || 'scene')
  const dir = path.join(directorDir(), 'blender')
  fs.mkdirSync(dir, { recursive: true })
  const glbPath = path.join(dir, `${stem}.glb`)
  fs.writeFileSync(glbPath, Buffer.from(b64, 'base64'))
  const out = path.join(dir, `${stem}_frames`)
  fs.mkdirSync(out, { recursive: true })
  const runner = path.join(opts.extDir, 'scripts', 'blender', 'run_render.mjs')
  if (!fs.existsSync(runner)) throw new DirectorError('director_blender_failed', `缺渲染脚本：${runner}`, 500)
  const lookArgs: string[] = []
  const look = String(opts.look ?? '').trim()
  if (look) {
    const lookPath = path.join(dir, `${stem}_look.py`)
    fs.writeFileSync(lookPath, look)
    lookArgs.push('--look', lookPath)
  }
  const hdriArgs: string[] = []
  const hdriName = path.basename(String(opts.hdriName ?? ''))
  const hdriB64 = String(opts.hdri ?? '').trim()
  if (hdriName && !hdriB64) {
    // 库名直读（<数据根>/director/hdri 下的 symlink 目标）：Blender 本地读盘，零上传。
    const libPath = path.join(hdriDir(), hdriName)
    if (!fs.existsSync(libPath)) throw new DirectorError('director_not_found', `HDRI 库里没有：${hdriName}`, 404)
    hdriArgs.push('--hdri', libPath)
  } else if (hdriB64) {
    const hdriPath = path.join(dir, `${stem}_hdri${path.extname(hdriName) || '.hdr'}`)
    fs.writeFileSync(hdriPath, Buffer.from(hdriB64, 'base64'))
    hdriArgs.push('--hdri', hdriPath)
  }
  await withLlmWindow(() => runRunner(runner, [
    '--glb', glbPath,
    '--out', out,
    '--frames', String(Math.max(1, Number(opts.frames) || 1)),
    '--fps', String(Math.max(1, Number(opts.fps) || 24)),
    '--engine', String(opts.engine || 'WORKBENCH'),
    ...lookArgs,
    ...hdriArgs,
  ]))
  const pngs = fs.readdirSync(out).filter((f) => f.endsWith('.png')).sort()
  if (!pngs.length) throw new DirectorError('director_blender_failed', 'Blender 跑完但没出帧', 500)
  const frames = pngs.map((f) => {
    const dest = uniquePath(exportDir(), `${stem}_${f.replace(/\.png$/, '')}`, '.png')
    fs.copyFileSync(path.join(out, f), dest)
    return `gallery/Director/${path.basename(dest)}`
  })
  return { glb: glbPath, out, frames }
}

export { API, DIRECTOR_ERROR_CODES, bindEnv }
