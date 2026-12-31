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
  "角色": "Cast",
  "素体": "Base body",
  "视角": "View",
  "fov": "FOV",
  "重置视角": "Reset view",
  "关闭面板（Esc）": "Close panel (Esc)",
  "标准男": "Standard male",
  "标准女": "Standard female",
  "成年女性": "Adult female",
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

  /* ---- 镜头面板（存当前场面 / 载入切场） ---- */
  "镜头": "Shots",
  "镜头名（例：开场全景 · 回车保存）": "Shot name (e.g. opening wide · Enter to save)",
  "备注（可选）": "Note (optional)",
  "存为镜头": "Save as shot",
  "已存镜头": "Saved shots",
  "载入": "Load",
  "删除": "Delete",
  "还没有存过镜头": "No shots saved yet",
  "已存为镜头：{0}": "Saved as shot: {0}",
  "已载入镜头：{0}": "Loaded shot: {0}",
  "已删除镜头：{0}": "Deleted shot: {0}",
  "{0}人/{1}道具": "{0} people / {1} props",
  "镜头列表读不到：{0}": "Cannot read shot list: {0}",
  "先写镜头名": "Write a shot name first",
  "载入这条镜头": "Load this shot",
  "删除这条镜头": "Delete this shot",

  /* ---- 镜头语言 + 输出规格（阶段 2） ---- */
  "景别": "Shot size",
  "远景": "Wide",
  "全身": "Full",
  "中景": "Medium",
  "近景": "Close",
  "特写": "Close-up",
  "角度": "Angle",
  "平视": "Eye level",
  "俯视": "High angle",
  "仰视": "Low angle",
  "命名机位": "Named cameras",
  "机位名（例：开场正面 · 存机位）": "Camera name (e.g. opening front · Save)",
  "存机位": "Save camera",
  "召回这个机位": "Recall this camera",
  "已存机位：{0}": "Saved camera: {0}",
  "先写机位名": "Write a camera name first",
  "输出规格": "Output",

  /* ---- 撤销 / 播放（阶段 3） ---- */
  "编辑": "Edit",
  "撤销": "Undo",
  "重做": "Redo",
  "播放": "Play",
  "暂停": "Pause",
  "循环": "Loop",
  "外观": "Look",

  /* ---- 走位（D8） ---- */
  "走位": "Position",
  "左移": "Move left",
  "右移": "Move right",
  "前移": "Move forward",
  "后移": "Move back",
  "左转": "Turn left",
  "右转": "Turn right",

  /* ---- 参考图平面（D10） ---- */
  "参考图": "Reference",
  "清空参考图": "Clear references",
  "参考图 {0} 张": "{0} reference(s)",
  "参考图已加上": "Reference added",
  "参考图加不上：{0}": "Reference rejected: {0}",
  "场上没有角色": "No character on stage",
  "读文件失败": "Failed to read file",

  /* ---- HDRI 全景背景 ---- */
  "回纯色": "Back to flat",
  "已载入全景背景：{0}": "Loaded panorama: {0}",
  "HDRI 载入失败：{0}": "HDRI load failed: {0}",

  /* ---- 动画面板（AI 写脚本：自然语言 → beats → timeline/script） ---- */
  "动画": "Animation",
  "AI 动画": "AI animation",
  "生成动画": "Generate animation",
  "描述你想要的动画。例：角色走到台心，挥挥手，再转身面向镜头": "Describe the animation. E.g. the character walks to center, waves, then turns to face the camera",
  "读取 LLM 配置…": "Reading LLM config…",
  "LLM：{0}": "LLM: {0}",
  "已配置": "configured",
  "未配置 LLM —— 生成时若提示缺密钥，去 设置 → 模型（LLM）填接口地址与密钥（本机 LM Studio / Ollama 可免密钥）": "LLM not configured — if generation reports a missing key, fill the endpoint and key under Settings → Models (LLM) (local LM Studio / Ollama need no key)",
  "LLM 配置读不到": "Cannot read LLM config",
  "生成动画脚本…": "Generating animation script…",
  "生成中… {0} 字": "Generating… {0} chars",
  "套用脚本…": "Applying script…",
  "已生成 {0} 秒 · {1} 个关键帧": "Generated {0}s · {1} keyframes",
  "丢掉一拍「{0}」：{1}": "Dropped beat “{0}”: {1}",
  "动画已生成，正在播放": "Animation generated, playing",
  "先描述想要的动画": "Describe the animation first",
  "读不到动作词表": "Cannot read the motion vocabulary",
  "脚本套用失败": "Script failed to apply",
  "模型回文不是合法 JSON": "The model reply is not valid JSON",
  "脚本里没有 beats 数组": "No beats array in the script",
  "未配置 LLM 密钥：设置 → 模型（LLM）里填接口地址与密钥": "LLM key not configured: fill the endpoint and key under Settings → Models (LLM)",
  "生成失败：{0}": "Generation failed: {0}",
  "动画生成失败：{0}": "Animation generation failed: {0}",
  "服务不可达：{0}": "Service unreachable: {0}",

  /* ---- 送生成（E12：截图 → director 交接口 → 生视频页首帧） ---- */
  "送生成": "Send to gen",
  "已送生成：开「生视频」页自动进全参考": "Sent to generation: open the Video-gen page to load it as a reference",
  "导演台镜头": "Director shot",

  /* ---- 送到画布（F14 起步：截图 → director-canvas 交接口 → 画布图片节点） ---- */
  "送到画布": "Send to canvas",
  "已送到画布：开画布页自动摆上一张": "Sent to canvas: open the canvas page to place it",

  /* ---- Blender 弹层（一颗钮收全部：直渲 / LLM 写 bpy look 后渲 + flipbook 结果） ---- */
  "Blender": "Blender",
  "渲染": "Render",
  "描述想要的 look（留空直渲）。例：黄昏暖光、柔和阴影、胶片感": "Describe the look (leave blank to render as-is). E.g. warm dusk light, soft shadows, filmic",
  "Blender 出帧：{0} 张": "Blender rendered {0} frame(s)",
  "Blender 渲染失败：{0}": "Blender render failed: {0}",
  "Blender 结果": "Blender result",
  "还没有 Blender 结果": "No Blender result yet",
  "第 {0} / {1} 帧": "Frame {0} / {1}",

  /* ---- 人物显隐（全景档默认关素人，导演台补开关） ---- */
  "人物显": "Show figures",
  "人物隐": "Hide figures",

  /* ---- 材质档（黏土 previz / 源材质出片级 PBR） ---- */
  "源材质": "Source materials",
  "黏土": "Clay",
};

// 顶层副作用：并进宿主字典（缺项回落中文原文）。
if (typeof window !== "undefined" && window.__NEO_EXT__?.i18n?.add) {
  window.__NEO_EXT__.i18n.add(DIRECTOR_EN);
}