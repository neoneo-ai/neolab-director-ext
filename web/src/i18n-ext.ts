/**
 * i18n-ext.ts — 导演台页的 EN 覆盖字典。
 *
 * 顶层副作用：把字典并进宿主的查找（__NEO_EXT__.i18n.add）。
 * director-bridge.ts 在模块顶层就调 t()，page.ts 必须先 import 这一份
 * 再 import director-bridge —— import 次序就是求值次序。
 */

export const DIRECTOR_EN: Record<string, string> = {
  /* ---- 导演台 ---- */
  "3D 导演台": "3D Director Console",
  "读取导演台状态…": "Reading director console status…",
  "导演台状态读不到": "Cannot read director console status",
  "3D 导演台未安装": "3D Director Console is not installed",
  "截图导出": "Screenshot export",
  "截图": "Screenshot",
  "导出帧": "Export frame",
  "场景包未构建": "Scene package not built",
  "舞台占位": "Stage placeholder",
  "运行": "Run",
  "保存": "Save",
  "取消": "Cancel",
  "确定": "OK",
};

// 顶层副作用：并进宿主字典（缺项回落中文原文）。
if (typeof window !== "undefined" && window.__NEO_EXT__?.i18n?.add) {
  window.__NEO_EXT__.i18n.add(DIRECTOR_EN);
}
