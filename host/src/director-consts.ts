/**
 * director-consts.ts — 常量与路径绑定。
 * 路径全部走 api.paths（bindEnv 模式，与 pose-ext 同口径）。
 *
 * 阶段 2：3D 场景经 3d-pose-art 库（git 依赖）打进 page.js，不再单独伺服场景包，
 * 故移除 /director-dist 静态伺服与 dist 路径解析（packageDistDir/serveFrom/distSource/EXT_TYPES）。
 */
export const API = '/director'

export const DIRECTOR_ERROR_CODES = {
  bad_request: 'director_bad_request',
  export_invalid: 'director_export_invalid',
  anim_invalid: 'director_anim_invalid',
  not_found: 'director_not_found',
  scene_build_failed: 'director_scene_build_failed',
} as const

// bindEnv：apply 时把 api.paths capturing 进模块级变量；api 本体也留着 ——
// 工具表（tools.js）的 buildScene 要拿扩展目录跑 Blender runner。
let P: import('./contract.js').ExtPaths | null = null
let A: import('./contract.js').ExtApi | null = null
export function bindEnv(api: import('./contract.js').ExtApi): void {
  P = api.paths
  A = api
}
export function dataDir(): string {
  if (!P) throw new Error('bindEnv not called')
  return P.dataDir()
}

export function extDir(): string {
  if (!A) throw new Error('bindEnv not called')
  return A.dir
}

/** 扩展侧读宿主配置：bindEnv 之后可用；api 没带 config 回空壳不炸。 */
export function extConfig(): Record<string, unknown> {
  return A && A.config ? (A.config as Record<string, unknown>) : {}
}

/** 扩展侧日志口：bindEnv 之后可用；api 没带 log 回 null 不炸。 */
export function extLog(): { info(m: string): void; warn(m: string): void; error(m: string): void } | null {
  return A && A.log ? A.log : null
}

export function galleryDir(): string {
  if (!P) throw new Error('bindEnv not called')
  return P.galleryDir()
}