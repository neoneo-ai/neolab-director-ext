# neolab-director-ext — 3D 导演台扩展（v1 骨架，iframe-free）

Neo-Studio 的 drop-in 扩展（`<data>/plugins/director/`）：导演台页面（**canvas 直渲** 3D 舞台 +
截图导出进素材库 `gallery/Director/`）+ 画布参考节点（只读，不铺运行腿 —— 与 pose-ext
同口径：出图落素材库，画布上摆的是结果不是任务）。

**与 pose-ext 的分工**：两个扩展都**不走 iframe** —— 各自在页面自己的 `<canvas>` 上用
`createStage` 直渲 3D（three.js）。pose-ext 管摆「人」（姿势 / 素体 / 参考图导出）；
导演台管摆「镜头与场面」（机位 / 多角色调度 / 道具 / 默认布景 / 分镜截图）。

**能力现状**：画布直渲（素体 / 多人调度 / 机位 / 道具 / 姿势面板 / 默认布景）+ 截图导出进素材库
`gallery/Director/`；宿主侧给状态 / 截图导出两条路由 + 模型伺服（`/director-models/`）。
后端调用走 `fetch` 直接打本扩展自己的 `/director/*` 路由 —— studio 的 engine 客户端不内置
director 方法（与 pose-ext 复用 studio 已内置的 pose 方法不同）。

## 安装

1. 把本仓库**内容**拷进（或 clone 到）`<数据根>/plugins/director/` —— 目录名必须等于 manifest 的
   `id`（`director`）。仓库目录本身叫 `neolab-director-ext`，装的时候改名成 `director`。
2. 首次安装需要构建产物（`host/*.js` 与 `web/page.js` 已随仓库提交，跳过这步也行）：
   ```
   npm install
   npm run build
   ```
3. 生效：`POST /studio/ext/reload`（或重启宿主）。之后创作板块出「3D 导演台」卡，
   画布「加节点」里出「导演台参考」节点。

## 信任模型

扩展代码在宿主进程内执行（in-process），与 ComfyUI 的 custom node 同一档：**装什么就信什么**。
只装你信任的来源；本扩展只读自己的目录、写 `<数据根>/director/` 与 `gallery/Director/`，不开额外端口。

## 路由契约（v1）

- `GET /director/status` —— `{ installed, caps, export_dir, hint }`（installed 必须是真布尔，页面形状闸认）
- `POST /director/export-screenshot` —— `{ data: dataURL, name? }` → `{ success, filename, id }`（id = `gallery/Director/<文件>`）
- 错误形状：`{ success: false, code, error }`（`DirectorError` 的 status/code 原样保留）

## 构建与测试

```
npm install          # typescript + vite（esbuild 的 postinstall 若被 allow-scripts 拦，npm approve-scripts esbuild）
npm run build        # tsc host（host/src → host/）+ vite（web/src/page.ts → web/page.js + web/page.css）
npm run typecheck    # tsc --noEmit：host strict + web strict
npm run test:prepare # tsc host + tsc web/src → .test-build/（测试用的编译副本，已 gitignore）
npm test             # node --test（host.test.mjs 假 api 跑路由判据）
```

注意：Node ≥ 23 的 `--test` 不再吃目录参数，`npm test` 用的是 glob 形式 `tests/*.test.mjs`。

## 开发：改 3d-pose-art 库不用发版

库在 `package.json` 里钉的是 git tag（**发版口径**）。但开发期改库**不用**走「改库 → 打 tag →
push → 两个扩展 npm install」那一串：`vite.config.ts` 有一条 `resolve.alias` —— 兄弟仓库
`../3d-pose-art` 在，就把包指到它的 `src/stage.js`；不在（CI / 别的机器）回落 node_modules
里的钉版依赖，构建口径不变。

```
npm run watch        # vite build --watch：改库 / 改页面自动重 build
npm run build        # 或手动一次
```

开发环就是：改库 → 扩展重 build → 刷新浏览器。

- **为什么不会双份 three**：只有库自己 `import three`（两个扩展都不直接引），指到兄弟仓库后
  three 从库自己的 node_modules 解析，全链仍是一份，不会出现双实例。
- **发版**：照旧在库仓库打 tag、把两个扩展的依赖串升到新 tag；alias 只在兄弟仓库存在时生效。
- **注意**：本机 `npm run build` 一律用兄弟仓库源码。要构建「钉在某个 tag」的产物，得让兄弟
  仓库停在那个 tag（或临时移开）。
- **给库加公开键时**：`stage.js` 里 `__poseDebug`（调试钩子）与 `stageApi`（公开出口）形状相近，
  锚点别只靠缩进 —— v0.1.3 就把 `deleteSelected` 加进了 `__poseDebug`，公开出口拿不到，
  消费方报 not a function（v0.1.4 修）。加键时锚点要带 `stageApi` 独有的上下文。

## 目录

```
manifest.json          # id=director，api=1，host=host/index.js，page=web/page.js（css: web/page.css），canvas=canvas/nodes.js
host/src/*.ts          # 宿主侧：index.ts（路由 + 兜底）、director.ts（核心）、director-consts.ts（常量）、contract.ts（vendored）
host/tools.js          # 空工具表（v1 不声明 tools）
web/src/*.ts           # 页面模块：page/chrome/widgets/context + i18n-ext + ext
canvas/nodes.js        # 画布节点登记：导演台参考节点（只读卡面，纯 JS 免构建）
ext-api.d.ts           # window.__NEO_EXT__ 注入面类型（vendored，签名照抄 studio）
tests/host.test.mjs    # node:test 判据（假 api 跑路由）
```
