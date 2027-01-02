# 参考

[← 返回 README](../README.md) · [English](../README.en.md)

## 路由契约

- `GET /director/status` —— `{ installed, caps, export_dir, hint }`
- `POST /director/export-screenshot` —— `{ data: dataURL, name? }` → `{ success, filename, id }`
- `GET /director/shots` · `POST /director/shots/save|load|delete` —— 镜头存档
- `GET /director/hdri` · `GET /director/hdri/file` · `POST /director/blender/render`
- `GET /director/agent/poll` · `POST /director/agent/result` —— agent 命令桥（页轮询领命令，
  轮询即心跳；结果回账。工具侧见 [AGENT.md](AGENT.md)）
- 兜底 `/director-models/*` —— 内联 `lib/public/`（素体 / 道具资源，stage `assetBase` 用）
- 兜底 `/pose-lib/*` —— `<数据根>/pose/lib`（合并姿势库，只读；导演台姿势面板与画布姿势节点读它）
- 错误形状：`{ success: false, code, error }`

## 目录

```
manifest.json               # id=director，api=1，host=host/index.js，tools=host/tools.js，page=web/page.js，canvas=canvas/nodes.js
host/src/*.ts              # index.ts（路由+兜底）、director.ts（核心）、director-consts.ts、
                            # agent.ts（agent 命令桥）、tools.ts（agent 工具）、
                            # poselib.ts（姿势库伺服）、models.ts（素体伺服）、contract.ts（vendored）
lib/                       # stage.js + core/pose/timeline/animation/motion/export/ui
                            #   + lib/public/（素体 / 道具资源）
pose-lib/                  # 出厂姿势库（同步源，scripts/sync_pose_lib.ps1 灌进数据根）
web/src/*.ts               # 导演台页面模块：page/chrome/widgets/context/pose/props/camera/shots/anim/agent-bridge + i18n-ext + ext
web/stage.js               # 舞台独立打包（lib/stage.js → 此处；画布姿势节点运行时动态 import）
canvas/nodes.js            # 画布节点登记：导演台参考 + 3D 姿势（纯 JS 免构建）
vite.config.ts             # 导演台页构建（page.ts → page.js）
vite.stage.config.ts       # 舞台包构建（lib/stage.js → stage.js）
scripts/sync_pose_lib.ps1  # 姿势库同步（pose-lib/ → <数据根>/pose/lib）
docs/                     # 文档（START / AGENT / MOTIONS / CHECK / REFERENCE）与 docs/img/ 截图与动图
ext-api.d.ts               # window.__NEO_EXT__ 注入面类型（vendored）
tests/host.test.mjs        # node:test 判据（假 api 跑路由）
```

## 许可

代码以 [Apache-2.0](../LICENSE) 发布；随包分发的第三方资源（three.js、素体 / 道具模型、
姿势库、NatuPy 移植）各有其上游授权，见 [../THIRD-PARTY.md](../THIRD-PARTY.md) 与
`lib/public/models/ATTRIBUTION.md`、`pose-lib/ATTRIBUTION.md`。

社区文件：[贡献者公约](../CODE_OF_CONDUCT.md) · [安全策略](../SECURITY.md) · [贡献指南](../CONTRIBUTING.md)。
