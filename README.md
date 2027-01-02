# neolab-director-ext — 3D 导演台扩展（画布直渲 + 画布姿势节点）

[English](README.en.md) | 中文

![导演台：三人跳舞（动图）](docs/img/hero.gif)

**Start here** · 把下面这段贴进你的 AI coding agent：

```text
Set up neolab-director-ext from https://github.com/neoneo-ai/neolab-director-ext
or use my local clone. Read AGENTS.md and .agents/skills/director-motion/SKILL.md.
Install into <data>/plugins/director, run npm run build, then reload the extension.
Find the three-person dance clip (motion/find), mount it (motion/clip), check it
(motion/check), then export a preview video. I handle character licenses myself.
```

本仓库是 [neoneo-ai/neolab](https://github.com/neoneo-ai/neolab) 项目的扩展插件——其 Neo Studio
客户端的 drop-in 扩展（`<data>/plugins/director/`）。**单一插件代码库**承载全部 3D 姿势能力：

- **3D 导演台页**：canvas 直渲 3D 舞台（机位 / 多角色调度 / 道具 / 默认布景 / 姿势面板 / 分镜动画 /
  Blender 出帧）+ 截图导出进素材库 `gallery/Director/`。
- **画布姿势节点（`pose-3d`）**：画布内 3D 舞台 —— 节点即姿势编辑器，取代原独立「3D 姿势」页。
- **画布参考节点**：导演台参考（只读卡面，出图落素材库，画布上摆的是结果不是任务）。

## 它做什么

- **摆场面**：姿势库 69 条、18 个布景（座位锚点自动落座）、道具、机位、HDRI。
- **挂动作**：74 条动作词表条目（67 预烘 clip + 原语 / 素体自带动画），多人视频按 `medianX` 自动铺人。
- **生成动画**：LLM 写 beats 脚本 → 本地确定性展开成关键帧（根运动按步态校准，不滑）。
- **导出**：截图进素材库；逐帧离屏多通道视频（shaded / depth / silhouette / skeleton），
  current 相机 + 亮度标定（墙面浅灰，不全黑）。
- **检查**：`motion:qa` 闸 + `motion/check` 挂载校验，数值探针与截图互补。

## 文档

| 文档 | 内容 |
| --- | --- |
| [快速开始](docs/START.md) | 安装、启动、先看一个动作、构建与测试 |
| [快捷键](docs/KEYBOARD.md) | WASD 移视角、时间轴与姿势编辑快捷键、拖拽手感 |
| [Agent 控制](docs/AGENT.md) | find → describe → clip → check、工具与命令桥 |
| [动作与动画](docs/MOTIONS.md) | 74 条片段、命令行、rig 边界 |
| [检查与验证](docs/CHECK.md) | clipQa 口径、截图纪律、步态与亮度校准 |
| [参考](docs/REFERENCE.md) | 路由契约、目录、许可 |

## 安装（速览）

1. 把本仓库**内容**拷进（或 clone 到）`<数据根>/plugins/director/`（目录名 = manifest 的 `id`）。
2. `npm install && npm run build`（构建产物已随仓库提交，可跳过）。
3. `POST /studio/ext/reload` 生效。详情见 [快速开始](docs/START.md)。

## 往哪里去

更顺滑的片段过渡、遮挡手的手部质量、步态与根运动的进一步对齐。有能复现的小例子最有价值 ——
见 [贡献指南](CONTRIBUTING.md)。

代码以 [Apache-2.0](LICENSE) 发布；第三方资源见 [THIRD-PARTY.md](THIRD-PARTY.md)。

