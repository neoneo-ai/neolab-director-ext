## 变更 / What changed

<!-- 一段话说清改了什么、为什么。 / One paragraph: what changed and why. -->

## 判据 / Verification

- [ ] 对应闸全绿（`npm test` / `npm run typecheck`；动了 lib / web / host 则重跑 `npm run build` 并把产物一并提交）
- [ ] 可见改动在导演台多截图验证过（问题帧 + 对照帧，见 AGENTS.md「验证纪律」）
- [ ] 动了烘焙链路则 `npm run motion:qa` 通过
- [ ] 中文用户面文档与英文镜像同轮更新（`*.md` ↔ `*.en.md`）
- [ ] 文档 / 脚本 / 产物无本机绝对路径（提交前自查零命中，见 AGENTS.md「仓库卫生」）

<!-- English: tests and typecheck green on the relevant lane (rebuild and commit bundles when lib / web /
host changed), visible changes screenshot-verified on the director stage (problem + control frames),
clipQa passes when the baking pipeline changed, bilingual doc mirrors updated in the same round, and no
machine-local absolute paths in docs, scripts or artifacts (pre-commit scan comes back empty). -->