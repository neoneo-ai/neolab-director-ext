# THIRD-PARTY.md — 随包分发范围的第三方出处说明

本扩展（neolab-director-ext）不随包分发任何第三方 3D 场景资源（v1 骨架）。
3D 场景包待接入 `dist/`（3d-pose-art 同谱系构建），构建时的第三方出处按
`studio/tools/build_pose_package.ps1` 的模板源填写：

- three.js（MIT）：3D 渲染运行时（待接入时声明）
- CC0 标准素体 / 内置道具：场景包随包子集（待同步时声明）

v1 只含本扩展自己的代码（host/web/canvas/tests），无第三方二进制或模型文件。
