# 检查与验证

[← 返回 README](../README.md) · [English](../README.en.md)

数值闸全绿 ≠ 视觉正确：`clipQa` / tests / typecheck 过了不等于结果看着对。
任何可见输出（布景、姿势、动画 clip、素体、NatuPy 形变、Blender 出帧）都要截图验证过才能说「完成」。
多截几张，不是一张照片：同一结果要截问题帧 + 对照帧（出问题的时刻前后），动了素体 / clip 的改动男女素体都过一遍。
验证面是导演台页面（playwright + 127.0.0.1:8765），不要拿 Blender headless 特写渲图当验收面 ——
LBS/导入伪影曾让我们把渲图假象当管线 bug 追。数值探针与截图互补：探针抓亚可见误差，截图抓数值量不出的问题，两样都要做。

## clipQa 口径

`npm run motion:qa`（`scripts/clipQa.mjs`）对预烘 clip 做 FK 重放：

- **hard fail（拒收）**：NaN / 炸骨（>60°/帧）/ 瞬移（Hips >0.5 m/帧）。
- **warn（分诊，不拒收）**：`slide`（脚滑动 ≥0.10 m）、`dip`（低脚位 ≥0.03 m）、`pop`（邻帧偏离 ≥1 cm 且 ≥4× 中位）、
  `fingers`（手指局部旋转 vs rest ≥120°）、`follow`（掌向 ≥20° 而指节基座中位 ≤30°）。
  舞蹈 / 格斗的踢、跳、旋转本来就会触发 warn —— warn 是「值得看一眼」，不是「不合格」。

## 步态校准

walk / run 带 `move` 时，根速 = 位移 / 秒数是既定的，步长必须跟上：站相腿角线性（脚相对髋恒定速率向后移），
`calibrateLocomotionBeats` 按上一拍终点算本拍位移，解出摆幅；摆幅出界就改周期数（speed）。
实测第一拍（5 m / 3 s，根速 1.67 m/s）：原 amp 0.8 只支持 ~1.23 m/s，站相脚漂移 0.21 m；
校准后 amp 1.0 / speed 1.049，漂移 0.000 m。`keyCountFor` 每周期至少 4 帧（walk 3 s = 12 帧），
避免站相靠弦插值。

## 导出亮度

导出视频用 current 相机 + 亮度标定：灯光 ×1.0（不提）、hemisphere ×1.5，
`renderToBytes` 把 `colorSpace` 作为构造函数选项传入（shaded 档 sRGB）。实测均值 101.5–118，
墙面灰 85–142 —— 与视口（~113）对齐，不全黑、不过曝。

## 改完怎么生效

- `host/*.js`：`npm run build` 后 `node scripts/ext-reload.mjs` 生效（`?gen=` 破 ESM 缓存）。
- `web/page.js` / `web/stage.js`：vite 产物，页面是 SPA，哈希跳转不重导 ESM 模块 —— 必须真 `location.reload()`。
- 截图产物落 `.playwright-mcp/` / `.scratch-verify/`（均已 gitignore），不进仓库。
