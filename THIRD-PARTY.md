# THIRD-PARTY.md — 随包分发范围的第三方出处说明

[English](THIRD-PARTY.en.md) | 中文

本扩展（neolab-director-ext）是单一插件代码库：3d-pose-art 姿势编辑器库已内联进 `lib/`，
素体/道具资源内联进 `lib/public/`，出厂姿势库内联进 `pose-lib/`。随包分发的第三方出处：

- **three.js（MIT）** — 3D 渲染运行时。库（`lib/`）自己 `import three`，从本仓库 node_modules 解析；
  分别内联进两条产物 `web/page.js`（导演台页）与 `web/stage.js`（画布姿势节点舞台包）。
  两者同时加载时存在两份 three 实例（各自独立的舞台，互不共享状态，功能不受影响；three 会打一条
  「multiple instances」控制台警告，属已知代价）。
- **CC0 标准素体 / 内置道具** — `lib/public/models/`（bodyMale/bodyFemale 等 GLB + props），
  由宿主 `/director-models/` 伺服。逐文件来源与授权登记在 `lib/public/models/ATTRIBUTION.md`。
- **MakeHuman Community 姿势包（CC0 / CC-BY 混合）** — `pose-lib/`（出厂姿势库 100 条 + 缩略图），
  逐条授权写在场景文件 `meta.source` 里，汇总见 `pose-lib/ATTRIBUTION.md`。
- **NatuPy（MIT）** — 胸部惯性物理的 JS 移植参考与系数数据，见 `lib/public/natupy/LICENSE`。
- **3d-pose-art 库本体** — 原独立仓库（demo → 库），现内联为本仓库 `lib/`（本仓库自有代码，
  原仓库 MIT 谱系）。不再以 git 依赖 / 兄弟仓库形式引入。

个人姿势数据（`<数据根>/pose/scenes/`、合并姿势库 `<数据根>/pose/lib/`）不随包分发，运行时读写。