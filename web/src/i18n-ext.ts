/**
 * i18n-ext.ts — 导演台页的 EN 覆盖字典。
 *
 * 顶层副作用：把字典并进宿主的查找（__NEO_EXT__.i18n.add）。
 * chrome.ts / props.ts 在模块顶层就调 t()，page.ts 必须先 import 这一份
 * 再 import 它们 —— import 次序就是求值次序，晚一步顶层常量就落中文原文。
 */

export const DIRECTOR_EN: Record<string, string> = {
  /* ---- 导演台 ---- */
  "3D 导演台": "3D Director Console",
  "读取导演台状态…": "Reading director console status…",
  "导演台状态读不到": "Cannot read director console status",
  "3D 导演台未安装": "3D Director Console is not installed",
  "运行": "Run",
  "保存": "Save",
  "取消": "Cancel",
  "确定": "OK",

  /* ---- 画布外壳（照姿势页：两条透明工具条 + 弹层） ---- */
  "角色与外观": "Cast & look",
  "素体": "Base body",
  "视角": "View",
  "fov": "FOV",
  "重置视角": "Reset view",
  "关闭面板（Esc）": "Close panel (Esc)",
  "标准男": "Standard male",
  "标准女": "Standard female",
  "士兵": "Soldier",
  "加角色": "Add cast",
  "减角色": "Remove cast",
  "场上 1 人": "1 on stage",
  "场上 {0} 人": "{0} on stage",
  "截图导出": "Screenshot export",
  "已导出帧：{0}": "Exported frame: {0}",
  "舞台未就绪": "Stage not ready",

  /* ---- 道具面板（从姿势页搬来：姿势页管摆人，导演台管摆镜头与物件） ---- */
  "道具": "Props",
  "搜索道具（名字 / 云端）": "Search props (name / cloud)",
  "道具名（例：椅子 · 回车添加）": "Prop name (e.g. chair · Enter to add)",
  "程序化": "Procedural",
  "注册表": "Registry",
  "云端": "Cloud",
  "全部分类（{0}）": "All categories ({0})",
  "无预览": "No preview",
  "点到画布上：{0}": "Place on canvas: {0}",
  "道具表里没有匹配的道具": "No matching prop in the list",
  "道具表里没有这一件": "The prop list has no such prop",
  "道具名还空着：写 椅子 / 桌子 / 剑 这类名字再回车": "Prop name is empty: type a name like chair / table / sword, then press Enter",
  "道具表里没有「{0}」：可输入 椅子 / 桌子 / 剑 这类名字（共 {1} 项），或点一张卡片": "No “{0}” in the prop list: type a name like chair / table / sword ({1} items), or click a card",
  "{0} 件道具 · 第 {1}/{2} 页": "{0} props · page {1}/{2}",
  "场上道具": "Props on stage",
  "场上没有道具": "No props on stage",
  "挂在 {0}": "Attached to {0}",
  "未挂载": "Not attached",
  "落地": "Ground",
  "删道具": "Remove prop",
  "先选一个道具": "Pick a prop first",
  "道具列表失败：{0}": "Prop list failed: {0}",
  "已放上道具：{0}": "Prop added to the stage: {0}",
  "失败：{0}": "Failed: {0}",
  "画布动作被拒": "The canvas rejected the action",

  /* ---- 姿势面板（只套当前素体；整场替换是姿势页的语义，导演台多角色用不得） ---- */
  "姿势": "Pose",
  "搜索姿势（名字 / 分组）": "Search poses (name / group)",
  "姿势模式：关": "Pose mode: off",
  "姿势模式：开": "Pose mode: on",
  "全部分组（{0}）": "All groups ({0})",
  "{0} 条姿势 · 第 {1}/{2} 页": "{0} poses · page {1}/{2}",
  "套到当前素体：{0}": "Apply to current figure: {0}",
  "已套用到当前素体：{0}": "Applied to current figure: {0}",
  "姿势库里没有匹配的条目": "No matching pose in the library",
  "姿势库未同步：跑 tools\\sync_pose_lib.ps1 后刷新": "Pose library not synced: run tools\\sync_pose_lib.ps1, then refresh",
  "这一条没有场景文件": "This entry has no scene file",
  "这一条里没有骨架主体": "This entry has no rig subject",
  "姿势没套上（控制器未就绪）": "Pose not applied (controller not ready)",
};

// 顶层副作用：并进宿主字典（缺项回落中文原文）。
if (typeof window !== "undefined" && window.__NEO_EXT__?.i18n?.add) {
  window.__NEO_EXT__.i18n.add(DIRECTOR_EN);
}