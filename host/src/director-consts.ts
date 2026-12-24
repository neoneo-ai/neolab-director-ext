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