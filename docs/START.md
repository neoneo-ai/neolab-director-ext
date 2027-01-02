# 快速开始

[← 返回 README](../README.md) · [English](../README.en.md)

## 安装

1. 把本仓库**内容**拷进（或 clone 到）`<数据根>/plugins/director/` —— 目录名必须等于 manifest 的
   `id`（`director`）。仓库目录本身叫 `neolab-director-ext`，装的时候改名成 `director`。
2. 首次安装需要构建产物（`host/*.js`、`web/page.js`、`web/stage.js` 已随仓库提交，跳过这步也行）：
   ```
   npm install
   npm run build
   ```
3. 生效：`POST /studio/ext/reload`（或重启宿主）。之后创作板块出「3D 导演台」卡，画布「加节点」里出
   「导演台参考」与「3D 姿势」节点。

## 先看一个动作

打开导演台，在「动画」面板点一条片段直接挂到当前角色；再拖时间轴看细节：

| 试 | 看什么 |
| --- | --- |
| **扭扭舞（循环）** | 正面看三段舞步、侧面看臂腿反相 |
| **开合跳** | 双臂与双腿同步开合、落地姿势 |
| **侧踢** | 踢腿与身体重心、脚尖朝向 |
| **走路（循环）** | 站相脚钉住不滑（根速与步长已校准） |

姿势面板带 69 条姿势库（分类检索、手动质量标）；多人调度最多 4 人，视频多人片段按座位 /
中位 x 自动铺人。

| 姿势库：分类卡片、手动质量标 | 姿势多样性：四种素体 × 四种姿势 |
| --- | --- |
| ![姿势库](img/pose-library.jpg) | ![姿势多样性](img/poses-diverse.jpg) |

## 布景与道具

18 个出厂布景；带座位锚点的布景换场时按座位自动落座；Blender 建景 / 出帧走宿主腿
（`director_scene_build`，spawn Blender，导演台页不必打开）。

| 布景示例：camp 夜营（低多边形野外） | 布景示例：cafe 按座位锚点自动落座 |
| --- | --- |
| ![布景 camp](img/scene-camp.jpg) | ![布景 cafe](img/scene-cafe.jpg) |

## 画布节点

「3D 姿势」节点舞台按节点 id 缓存，画布每轮重建节点元素时姿势不丢；「导演台参考」节点把舞台帧
喂给图像 / 视频生成节点当参考图、首帧、尾帧。

![画布「3D 姿势」节点](img/canvas-pose-node.jpg)

## 导出

- **截图**：导出菜单 → 截图，进素材库 `gallery/Director/`（`POST /director/export-screenshot`）。
- **视频**：导出菜单 → 导出视频，逐帧离屏多通道（shaded / depth / silhouette / skeleton）→ h264 mp4，
  current 相机 + 亮度标定（墙面浅灰，不全黑）。亮度口径见 [CHECK.md](CHECK.md)。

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
