# neolab-director-ext — 3D 导演台扩展（画布直渲 + 画布姿势节点，库内联）

[English](README.en.md) | 中文

![导演台：三人跳舞（动图）](docs/img/hero.gif)

本仓库是 [neoneo-ai/neolab](https://github.com/neoneo-ai/neolab) 项目的扩展插件——其 Neo Studio
客户端的 drop-in 扩展（`<data>/plugins/director/`）。**单一插件代码库**承载全部 3D 姿势能力：

- **3D 导演台页**：canvas 直渲 3D 舞台（机位 / 多角色调度 / 道具 / 默认布景 / 姿势面板 / 分镜动画 /
  Blender 出帧）+ 截图导出进素材库 `gallery/Director/`。
- **画布姿势节点（`pose-3d`）**：画布内 3D 舞台 —— 节点即姿势编辑器，取代原独立「3D 姿势」页。
- **画布参考节点**：导演台参考（只读卡面，出图落素材库，画布上摆的是结果不是任务）。

**库内联**：原独立仓库 `3d-pose-art`（three.js 姿势编辑器，最初是 demo、后成库、只服务两个扩展）
现内联进本仓库 `lib/` —— 改一处即生效，不再为一次改动跑三个代码库。

**pose-ext 退役**：`neolab-pose-ext`（独立「3D 姿势」插件）功能上是导演台的子集，已并入本仓库 ——
姿势面板（导演台页内）+ 画布姿势节点（`pose-3d`）。不再单独装 pose 扩展。

## 3D 导演台页

姿势面板带 69 条姿势库（分类检索、手动质量标）；多人调度最多 4 人，视频多人片段按座位 /
中位 x 自动铺人。

| 姿势库：分类卡片、手动质量标 | 姿势多样性：四种素体 × 四种姿势 |
| --- | --- |
| ![姿势库](docs/img/pose-library.jpg) | ![姿势多样性](docs/img/poses-diverse.jpg) |

## 动画片段

59 条动作片段（移动 / 手势 / 头部 / 坐姿 / 舞蹈 / 运动 / 格斗 / 射箭），来源可筛（原语 /
素体动画 / 视频导入）；LLM 文字生成动画并自动挂载。

![动画多样性：四种素体 × 四种动画（侧踢 / 开合跳 / 扭扭舞 / 挥手）](docs/img/animations-diverse.jpg)

单人特写（侧踢 / 霹雳舞 / MMA踢 / 射箭后坐）：

![动画特写四宫格](docs/img/animations-grid.jpg)

## 布景与道具

18 个出厂布景；带座位锚点的布景换场时按座位自动落座；Blender 建景 / 出帧走宿主腿
（`director_scene_build`，spawn Blender，导演台页不必打开）。

| 布景示例：camp 夜营（低多边形野外） | 布景示例：cafe 按座位锚点自动落座 |
| --- | --- |
| ![布景 camp](docs/img/scene-camp.jpg) | ![布景 cafe](docs/img/scene-cafe.jpg) |

## 画布节点

「3D 姿势」节点舞台按节点 id 缓存，画布每轮重建节点元素时姿势不丢；「导演台参考」节点把舞台帧
喂给图像 / 视频生成节点当参考图、首帧、尾帧。

![画布「3D 姿势」节点](docs/img/canvas-pose-node.jpg)

## 安装

1. 把本仓库**内容**拷进（或 clone 到）`<数据根>/plugins/director/` —— 目录名必须等于 manifest 的
   `id`（`director`）。仓库目录本身叫 `neolab-director-ext`，装的时候改名成 `director`。
2. 首次安装需要构建产物（`host/*.js`、`web/page.js`、`web/stage.js` 已随仓库提交，跳过这步也行）：
   ```
   npm install
   npm run build
   ```
3. 生效：`POST /studio/ext/reload`（或重启宿主）。之后创作板块出「3D 导演台」卡，画布「加节点」里出
   「导演台参考」与「3D 姿势」节点。旧的 `pose` 扩展可卸载（能力已并入本扩展）。

## 信任模型

扩展代码在宿主进程内执行（in-process），与 ComfyUI 的 custom node 同一档：**装什么就信什么**。
只装你信任的来源；本扩展只读自己的目录、写 `<数据根>/director/`、`<数据根>/pose/` 与 `gallery/Director/`，
不开额外端口。

## 路由契约

- `GET /director/status` —— `{ installed, caps, export_dir, hint }`
- `POST /director/export-screenshot` —— `{ data: dataURL, name? }` → `{ success, filename, id }`
- `GET /director/shots` · `POST /director/shots/save|load|delete` —— 镜头存档
- `GET /director/hdri` · `GET /director/hdri/file` · `POST /director/blender/render`
- `GET /director/agent/poll` · `POST /director/agent/result` —— agent 命令桥（页轮询领命令，
  轮询即心跳；结果回账。工具侧见下节）
- 兜底 `/director-models/*` —— 内联 `lib/public/`（素体 / 道具资源，stage `assetBase` 用）
- 兜底 `/pose-lib/*` —— `<数据根>/pose/lib`（合并姿势库，只读；导演台姿势面板与画布姿势节点读它）
- 错误形状：`{ success: false, code, error }`

## Agent 工具（manifest.tools → host/tools.js）

六枚：`director_scene_list`（只读）/ `director_scene_save` / `director_scene_load` /
`director_screenshot` / `director_stage` / `director_scene_build`（后五枚 `agent_writes` 写闸；
director_stage 的只读动作豁免；director_scene_build 走宿主腿 spawn Blender，导演台页不必打开）。
3D 舞台在浏览器页里、工具在宿主进程里 ——
中间是命令桥：工具 `requestPage` 入队，页（`web/src/agent-bridge.ts`）每 700ms 轮询领取执行、
结果 POST 回来。页未打开 = 显式拒 `director_page_unavailable`；超时 / 执行失败各有显式码
（`director_page_timeout` / `director_page_action_failed`），不静默等。错误码与路由逐字同源；
宿主加载器把扩展抛的错归一成 AgentToolError（code 逐字上账，审计同面）。

`director_stage` 是 live 场面的通用遥控器：action = 页的动作词表 —— 库命令通道
（`hostCommands` 的 HOST_ACTIONS：cast / 姿势预设 / 道具 / 外观 / 脚本动画 / 播放）+
页级动作（page.ts 的 PAGE_ACTIONS：`pose/list` 姿势库检索（q / group / gender；
结果有顶 —— 默认 16 条、limit 顶 100，truncated 明账不静默截；分组词表
withCategories 显式才给）+ `pose/apply` 套库条目、`member/list` / `member/move` 走位、
`camera/frame|pose|fov|read` 机位、`hdri/set`、`materials/set`、`subjects/visible`、
`actions` 全清单自述）。词表由页自述
（`action="actions"` 全清单、`action="meta/list"` 素体 / 姿势 / 道具 / 外观键），
宿主不复刻 —— 与「词表住库、经出口透出」同一条纪律。
流程剧本 = studio 随包技能 `director_craft`（摆场面链：member/add → pose/list + pose/apply →
member/move → prop/add → camera/frame → director_screenshot）。

## 构建与测试

```
npm install
npm run build        # tsc host（host/src → host/）+ vite page（web/src/page.ts → web/page.js+css）
                     #   + vite stage（lib/stage.js → web/stage.js，画布姿势节点舞台包）
npm run typecheck    # tsc --noEmit：host strict + web strict
npm run test:prepare # tsc host + tsc web/src → .test-build/
npm test             # node --test（host.test.mjs 假 api 跑路由判据）
```

## 开发：改内联库

库在 `lib/`（不再是 git 依赖 / 兄弟仓库）。改 `lib/` 后 `npm run build` 即生效：

```
npm run watch        # vite build --watch（导演台页）；改 lib/ 或页面后重 build
npm run build        # 或手动一次（page + stage 两条产物）
```

- **两条产物各自内联一份 three**：导演台页走 `web/page.js`、画布姿势节点走 `web/stage.js`
  （`canvas/nodes.js` 纯 JS 免构建，运行时动态 import `web/stage.js` 拿 `createStage`）。两者同时
  加载时存在两份 three 实例 —— 各自独立舞台、互不共享状态，功能不受影响（three 打一条控制台警告，
  属已知代价）。
- **画布姿势节点挺过画布重建**：画布 `renderNodes` 每轮重建全部节点元素，舞台按节点 id 缓存、容器
  原样复用（姿势不丢、不重建 WebGL）；节点删除后容器脱离文档，微任务清理 dispose。
- **姿势库**：出厂库内联在 `pose-lib/`，用 `scripts/sync_pose_lib.ps1 -DataRoot <数据根>` 同步进
  `<数据根>/pose/lib`；宿主从数据根伺服 `/pose-lib/`。姿势库运行时只读，「存为姿势」写 `pose/scenes/`。
- **给库加公开键时**：`stage.js` 里 `__poseDebug`（调试钩子）与 `stageApi`（公开出口）形状相近，
  锚点别只靠缩进 —— 加键时锚点要带 `stageApi` 独有的上下文。

## 已知限制

- **素体 / 动画 rig 边界**：canonical 动作片段（预烘 `.clip.json`）以男女素体
  （bodyMale/bodyFemale）为目标 rig；ybot 同轴约定可挂（可能不准）；soldier 是另一套骨架，
  动画面板拦截 canonical 挂载（见 `lib/core/rigProfiles.js`）。
- **视频抽动作（`npm run motion:video`）依赖外部工具链**：[Motion2MixamoRig](https://github.com/MaxLiu22/Motion2MixamoRig)
  （Python + GVHMR/SMPL-X 权重，均不入库）；产物是派生骨骼轨道数据（`.clip.json`），随仓库分发的
  只是骨架轨道，不含源视频 / 权重 / SMPL-X 模型。源视频溯源记在产 clip 那台机器的本地账本
  `motion-sources.local.json`（gitignore）。
- **照片 → 素体 / 网页导入道具**需要本机生成服务（Python + torch + SMPL 等），工具链未随本仓库
  分发；缺服务端点时面板自动禁用并提示，已登记条目与其余功能不受影响。
- **Mixamo / SMPL 衍生资源不入库**：Mixamo 素材授权仅限个人使用；相应素体 GLB 与原始 FBX
  都不随仓库分发（见 `lib/public/models/ATTRIBUTION.md`）。
- **NatuPy 胸部惯性**只支持朝 +Z 的 GLB 素体与成年体型（侧车 params 门禁），程序化骨架不适用。
- **Blender 出帧 / 建景**（`director_scene_build`、布景烘焙）需要本机 Blender ≥4.2
  （发现顺序：`--blender` > `BLENDER_EXE` 环境变量 > 标准安装位 > PATH；非默认盘安装请设 `BLENDER_EXE`）。

## 许可

代码以 [Apache-2.0](LICENSE) 发布；随包分发的第三方资源（three.js、素体 / 道具模型、
姿势库、NatuPy 移植）各有其上游授权，见 [THIRD-PARTY.md](THIRD-PARTY.md) 与
`lib/public/models/ATTRIBUTION.md`、`pose-lib/ATTRIBUTION.md`。

社区文件：[贡献者公约](CODE_OF_CONDUCT.md) · [安全策略](SECURITY.md) · [贡献指南](CONTRIBUTING.md)。

## 目录

```
manifest.json               # id=director，api=1，host=host/index.js，tools=host/tools.js，page=web/page.js，canvas=canvas/nodes.js
host/src/*.ts              # index.ts（路由+兜底）、director.ts（核心）、director-consts.ts、
                           # agent.ts（agent 命令桥）、tools.ts（agent 工具）、
                           # poselib.ts（姿势库伺服）、models.ts（素体伺服）、contract.ts（vendored）
lib/                       # 内联 3d-pose-art 库：stage.js + core/pose/timeline/animation/motion/export/ui
                           #   + lib/public/（素体 / 道具资源）
pose-lib/                  # 出厂姿势库（同步源，scripts/sync_pose_lib.ps1 灌进数据根）
web/src/*.ts               # 导演台页面模块：page/chrome/widgets/context/pose/props/camera/shots/anim/agent-bridge + i18n-ext + ext
web/stage.js               # 舞台独立打包（lib/stage.js → 此处；画布姿势节点运行时动态 import）
canvas/nodes.js            # 画布节点登记：导演台参考 + 3D 姿势（纯 JS 免构建）
vite.config.ts             # 导演台页构建（page.ts → page.js）
vite.stage.config.ts       # 舞台包构建（lib/stage.js → stage.js）
scripts/sync_pose_lib.ps1  # 姿势库同步（pose-lib/ → <数据根>/pose/lib）
docs/img/                  # 文档截图与动图
ext-api.d.ts               # window.__NEO_EXT__ 注入面类型（vendored）
tests/host.test.mjs        # node:test 判据（假 api 跑路由）
```