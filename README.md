# neolab-director-ext — 3D 导演台扩展（v1 骨架，iframe-free）

Neo-Studio 的 drop-in 扩展（`<data>/plugins/director/`）：导演台页面（**canvas 直渲** 3D 舞台 +
截图导出进素材库 `gallery/Director/`）+ 画布参考节点（只读，不铺运行腿 —— 与 pose-ext
同口径：出图落素材库，画布上摆的是结果不是任务）。

**与 pose-ext 的区别**：pose-ext 把 3D 包做成独立 SPA 用 iframe 嵌入（postMessage 桥）；
导演台**不走 iframe** —— 三个直接在页面自己的 `<canvas>` 上渲染（three.js 直渲，v1 先占 2D
占位，截图走 `canvas.toDataURL()`），不需要 iframe + postMessage 桥。

**v1 骨架说明**：3D 场景与截图采集待接入（three.js 场景待接入页面 canvas）；
宿主侧先给状态 / 截图导出两条路由，页面侧先占位。后端调用走 `fetch` 直接打本扩展
自己的 `/director/*` 路由 —— studio 的 engine 客户端不内置 director 方法（与 pose-ext
复用 studio 已内置的 pose 方法不同）。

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
