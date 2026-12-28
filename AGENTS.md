# AGENTS.md — neolab-director-ext 工作约定

改代码 / 排查「改了没生效」时先读这页。

## 改完怎么生效（reload 坑，2026-12-27 踩过一轮）

- **host/*.js**：`npm run build`（tsc host）后跑 `node scripts/ext-reload.mjs` 即生效——宿主重导
  index.js（`?gen=` 破 ESM 缓存）。不用重启 studio。
- **web/page.js / web/stage.js**：vite 产物。**页面是 SPA，哈希跳转不重导 ESM 模块**：改完 web
  必须真 reload（`location.reload()` / 重开标签），只点页内按钮或切 hash 拿到的还是旧模块。
  「代码明明在 bundle 里却不跑」十有八九是这一步。
- **studio 加载的是副本** `<数据根>/plugins/director/`：ext-reload 会同步副本；副本里
  `web/page.js`、`host/*.js` 是否最新，以 `npm run build` + `ext-reload` 之后为准，别只看仓库目录。
- **宿主 ESM 缓存只破 index.js**：往 `host/src/director.ts` 加新导出后 ext-reload 读不到
  （依赖模块还是旧缓存）。新增路由 / 侧车逻辑尽量落在 `host/src/index.ts` 自给自足
  （fs 直读），或干脆重启 studio。
- **暂停态下拖时间轴不重绘**：渲染只在 `renderDirty || isPlaying || 尺寸/外观变` 时跑；改播放头要标
  `renderDirty = true`（`stage.js` 的 `seekGlobalTime` 已标）。没标的话骨骼变了、画布停在旧帧，
  看着像「调了时间没反应」。排查姿势对不对时，hover/动一下鼠标也会触发重绘 —— 先确认不是旧帧。
- **热重载新增 POST 路由曾永远 404**：studio 的 `setNotFound` 原先对非 GET 直接回 404、不走兜底链，
  而 ext-reload 热新增的路由（POST）只能挂兜底分发位 → 新 POST 路由收不到请求（GET 没事）。
  2026-12-28 已修 studio `host/src/plugins/static.ts`（兜底链不分方法先问）；撞上「老 studio 里新路由
  404 而旧路由正常」即此坑，修前唯一出路是重启 studio。

## 页面里的 stage 门面（sets.ts / 面板拿到的对象）

- **没有 `instances` getter**（那是库内部对象上的）：人数 / 清单用 `members()`；
  裁人 `removeMember()`；摆位 `setMemberTransform(id, {x, z, rotationY})`；
  套姿势 `applyPresetToMember(id, key)`；批量 `setMembers(n)`。
- 换场景清场（sets.ts loadSet）就是走 `members()` / `removeMember()` 裁回 1 人再
  `setMemberTransform` 回原点 + `applyPresetToMember(…, "stand")`；用错 getter 会恒为 0、裁不动。

## 布景侧车（seats / cast）

- 座位锚点 `<stem>.seats.json`、随场人物 `<stem>.cast.json` 由 `host/src/index.ts` 的
  `readSidecar / writeSidecar` 直读直写（数据根 scenes 目录 + 出厂 out 目录两处找）。
- 建景脚本里 `seat(x, z, rotY, pose, label)` 登记锚点、`write_seats(out, NAME)` 落侧车
  （`reset_scene()` 会清 SEATS 注册表）；深座（沙发）锚点要往座前沿偏 ~0.35，否则坐姿小腿插进座箱。
- 姿势库**手动质量标**另落 `<数据根>/pose/lib/quality-manual.json`（路由 `GET/POST /director/pose/quality`，
  `host/src/index.ts` 自给自足）：与启发式标（`scripts/poseQuality.mjs` 写 index.json 的 `quality`）分文件，
  重跑启发式 / robocopy 同步都不冲掉手标；面板「隐藏 / 只看低质」与卡片角标按「手标优先、落回启发式」生效。
- **姿势管理页**：深链 `#/director?admin=true`（普通用户看不到）——姿势面板变选卡批理：点卡选/取消、
  批量标低质 / 取消标 / 删除（`POST /director/pose/delete`，仓库 + 数据根同删索引 + 场景 + 预览，
  未进索引的 id 按实验库直删场景文件；git 可回滚）。实验库 = 数据根 `poses/` 下没进索引的遗留场景
  （`GET /director/pose/experimental` 扫出，面板勾「实验库」显示，不进 git：`data/` 被 studio .gitignore）。

## Mixamo 动画导入（预烘 .clip.json，2026-12-28 踩过一轮）

流程：从 mixamo.com 下载 FBX（**不要 skin，只动画**）放 `lib/public/models/` →
`npm run motion:bake`（`scripts/bakeMotionClips.mjs`）→ 写 `lib/public/motion/<pack>.clip.json` +
`motion/index.json` → 硬刷新页面。**烘好的产物随仓库入库**（克隆即用，使用者不用下载 FBX / 跑转换）；
FBX 原件不进仓库（Mixamo 仅限个人使用）。运行时**不解析 FBX**（`clipRegistry` 读 index.json，
`addMotionClip` fetch clip json → `prepareBakedClip`），ybot/soldier 的 GLB 自带动画仍走
`makeGlbClip` 现导。新增动画时才需要 FBX + `motion:bake`。**bake 是增量的**：只烘 `models/` 里
在场的 FBX，`index.json` 里其余条目原样保留 —— 加一条新动画只需放那一个 FBX 跑 bake，
**不必恢复/保留全部旧 FBX**（烘完即可删 FBX，产物 .clip.json + index.json 入库）。

踩过的坑（别再来一遍）：

- **FBX 内部动画名都叫 `mixamo.com`**（另有一个 0 tracks 的 `Take 001`）：用**文件名**派生
  key（`waving`），空动画过滤；`< 0.3s` 的是 Mixamo 导出的「姿势捕获」（sad_pose 等），
  当可播放片段会一闪而过 —— `clipRegistry.scanAnimations` 已过滤。
- **单位陷阱**：Mixamo FBX 骨骼世界 scale = 1 但 position 轨道值的尺度**逐文件不同** —— 旧批
  Hips y ≈ 100（厘米）、新批 Hips y ≈ 10（分米），硬编码 `unitComp:100` 会把新批压陷进地板
  （hips 被缩到 0.08~0.1m）。`bakeMotionClips.loadFBXPack` 改为按 **hips rest 世界高度**推
  「源单位/米」（hips rest 应≈1m，故 `unitComp = hipsWorldY`），不要写死。ybot/soldier GLB 是
  Armature scale 0.01（unitComp = 100）；bodyMale/bodyFemale 米制（unitComp = 1）。统一按
  `value × (targetUnitComp / sourceUnitComp)` 换算，**只换 position，不要换 quaternion**
  （scale 通道 importThreeClip 已按设计丢弃）。
- **rest pose 朝向不一致**：Mixamo FBX 的骨骼 rest 局部旋转非 identity（如 LeftUpLeg 绕 Z
  ~180°），bodyMale 全 identity。直接把源 local quaternion 抄到目标会四肢错位 —— 必须做
  **世界空间 delta 重定向**（`motionClips.retargetQuatsWorld`）：
  `Δ_world(t) = W_src(t) × inv(W_src_rest)`；`W_tgt(t) = Δ_world(t) × W_tgt_rest`；
  `q_tgt_local(t) = inv(W_tgt_parent(t)) × W_tgt(t)`。rest 全 identity 的源（ybot GLB）此变换
  退化为恒等，兼容老路径。**验证要看骨骼指向向量**（子骨相对父骨的偏移方向），别比世界
  quaternion —— 两套骨架的骨骼局部轴约定本来就不同。
- **目标 rest 必须用加载时快照**：角色挂载后 stage 会 `applyPreset('stand')` 摆站姿，骨骼
  quaternion 已不是 rest。`character.js` 的 `prepareGltf` 在加载瞬间存 `restQuats`
  （shortName → Quaternion），重定向只用它；当场 `getWorldQuaternion` 读到的会是站姿。
- **`.clip.json` 是 canonical 形态**（bodyMale 基准：rest identity + 米制），`prepareBakedClip`
  在运行时按目标 unitComp 缩放 position；目标 rest 非 identity（ch38 这类 Mixamo 素体）再做
  canonical→rest 对齐；identity-rest 素体（bodyMale/bodyFemale/ybot/soldier）直接可用。
- **Node 端调试 FBX**：`FBXLoader` 需要 DOM 全局（`self/window/document/Image`，见
  `bakeMotionClips.mjs` 头部 polyfill）；`GLTFExporter` 在 Node 导不出带骨骼/动画的 GLB
  （实测 0 字节）—— 别走「FBX → GLB」那条路，直接用 `makeGlbClip` 烘 clip.json。
- **同 id 片段替换**：`addMotionClip` 里 `active.clips` 同 id 的老 clip 要被新对象替换
  （`selectAnimation(clipId)` 用 `.find` 拿第一个匹配，追加式 push 会命中旧对象）。
- **Clip 体积已做三级压缩**（`bakeMotionClips.mjs`）：① 关键帧抽稀（RDP，slerp 口径 0.5° / 位置 1mm 容差；
  恒定轨道只留首帧）② 数值四舍五入 ③ 去 `easing:null`。7 条合计 **~0.5MB**（抽稀前 4.9MB / keys 4 万→8 千）；
  sittingtalking 45s 是最长的一条（279KB）。实测重建误差 ≤0.499° / 0.99mm。新增动画注意别把抽稀关掉。

## 素体 / 动画 rig 边界与角色切换（2026-12-28 踩过一轮）

- **rig 边界**：canonical clip（预烘 .clip.json）的目标 rig 是**男女素体 bodyMale/bodyFemale**，
  这两个互换一切照跑（clip / 站姿 / 换模型）。**ybot 同轴约定、canonical 片段正常可用**；
  **soldier 是另一套骨架**：root 与 Hips 之间带 -90° 俯仰的静态 `Character` 节点 + Hips/UpLeg
  等 7 根 bind 翻转（`.scratch-verify/probe-rest.mjs` 可复测），最小重定向路径把这些朝向差
  直接套上去（整身趴地）—— 动画面板在 soldier 上**拦截 canonical 挂载**并 toast 引导换男女素体；
  soldier 自带动画（若有）走 `makeGlbClip`，那条是准的。别把「soldier 上动作趴地」当重定向 bug 追。
- **soldier 已从可选素体移除**（2026-12-28，用户拍板）：`characterOptions()` 过滤掉 soldier
  （下拉 / 加角色 / hostCommands 校验同走此出口）；模型文件与 CHARACTERS 注册保留，老场景 cast
  引用 soldier 仍能加载。原因：root 与 Hips 之间带 -90° 静态 `Character` 节点 + 7 根 bind 翻转
  （`.scratch-verify/probe-rest.mjs` 可复测），最小重定向路径上 canonical 片段整身趴地；矩阵补偿
  路径在 soldier 单套实测正确但让 male/female 进路即回归坏（运行时 restQuats 快照与 bind 不一致）
  —— 已回退。将来真要支持：① 先修「switchCharacter 后点已选中的行不重挂、旧目标 prepared clip
  串进新角色」；② 每素体目视验证后才进白名单。动画面板仍拦截 soldier 挂 canonical（facade /
  agent 路径兜底）。
- **角色面板「素体」下拉 = 切当前角色的模型**（`switchCharacter`；非姿势模式换完自动套 stand，
  不套就停 T-pose）。旧行为只「记下来给下次加角色用」并不换模型，换角色只能加+减绕路。
  **成员卡行**常显（● = 当前；点卡 = `selectMember` 切当前成员）；加/减角色只在要多人时用。
- **没播放器的实例由 `activate()` 补**：addMember 新增实例的首次激活、removeMember 后重新激活、
  点场景中人像切换、批量套姿势 activate 过去 —— 这些腿都走 `activate()`；不补 player 的话
  clip 挂得上、播放头会走、骨骼不动。已有播放器的实例保持原 clips 与泳道绑定，不重建。
- **`createStage({ui:false})` 时 stage 内所有 `ui?.toast` 静默**：导演台页面用 ./ext 自己的
  toast（page.ts），stage 层「已切换素体 / 已添加素体」之类提示从来不显示。要让用户看见的
  新提示放页面层（animation.ts / page.ts），stage 里的 `ui?.toast` 只对 ui:true 消费方有效。
- **动作片段行是 div 不是 button**（`.ns-director-clip-row`；点行 = 选中 + 直接挂到当前角色，
  `▶`/`⏸` 是内嵌子按钮）：e2e / 脚本别用 `querySelectorAll('button')` 找片段，会点空。