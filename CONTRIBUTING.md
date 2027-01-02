# 贡献指南

[English](CONTRIBUTING.en.md) | 中文

感谢关注 neolab-director-ext。贡献前请读一遍本文件与 `AGENTS.md`（开发约定 / 踩坑记录）。

## 报告问题

- 用 GitHub Issues 报告 bug：附上复现步骤、期望 vs 实际、环境（宿主版本 / Node 版本 / 操作系统）。
- 3D 舞台相关问题请尽量附截图或录屏；「改了没生效」类问题先按 `AGENTS.md` 的 reload 坑排查
  （构建产物是否刷新、页面是否真 reload）。

## 提交 PR

1. **先开 issue 讨论**较大的改动（新能力 / 改路由契约 / 改库出口形状），避免方向性返工。
2. 分支从 `master` 切出，命名随意但建议 `feat/...` / `fix/...` 前缀。
3. 提交信息沿用仓库风格：`type(scope): 中文摘要`（如 `feat(motion): ...`、`fix(host): ...`）。
4. **改动必须过三道闸**（见下），全绿再提 PR。
5. 涉及 `lib/`（内联库）的改动，注意 `web/page.js` 与 `web/stage.js` 两条产物都要重新构建；
   构建产物随仓库提交，PR 里要包含重建后的产物。

## 本地开发三道闸

```
npm install
npm run typecheck    # tsc --noEmit：host strict + web strict
npm run test:prepare # tsc host + tsc web/src → .test-build/
npm test             # node --test（host 路由判据 + 库单测）
npm run build        # 产物重建（host/*.js + web/page.js + web/stage.js）
```

- `tests/host.test.mjs` 用假 api 跑宿主路由判据；库侧单测在 `tests/*.test.mjs`。
- 改烘焙口径（单位 / 重定向 / 压缩）时同步看 `scripts/clipQa.mjs` 的质检阈值。

## 代码约定

- **注释解释「为什么」**，不复述代码；踩过的坑写进 `AGENTS.md` 对应小节。
- 宿主路由 / agent 工具的错误码逐字同源（`{ success: false, code, error }`），不静默等、不吞错。
- 库出口形状（`stageApi` / `__poseDebug`）加键时锚点要带独有上下文（见 [docs/START.md](docs/START.md)「给库加公开键时」）。
- 词表住库、经出口透出，宿主不复刻（`director_stage` 的 action 词表由页自述）。

## 资源与授权

- 新增素体 / 道具 / 姿势 / 动画资源前，**先确认上游授权允许随仓库再分发**，并登记进相应的
  `ATTRIBUTION.md`（`lib/public/models/`、`pose-lib/`）。
- Mixamo / SMPL 衍生资源、来源不明的本地导入产物**不入库**（授权仅限个人使用）。
- 视频抽动作的中间产物落 `.scratch-m2mr/`（已 gitignore），不提交。

## 许可

贡献即同意你的贡献按 [Apache-2.0](LICENSE) 发布。