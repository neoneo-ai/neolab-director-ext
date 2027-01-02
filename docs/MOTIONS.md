# 动作与动画

[← 返回 README](../README.md) · [English](../README.en.md)

## 动画片段

74 条动作词表条目（`motion/find` 口径：67 条预烘 clip + 原语 / 素体自带动画），分移动 /
手势 / 头部 / 坐姿 / 舞蹈 / 运动 / 格斗 / 射箭，来源可筛；LLM 文字生成动画并自动挂载。

![动画多样性：四种素体 × 四种动画（侧踢 / 开合跳 / 扭扭舞 / 挥手）](img/animations-diverse.jpg)

单人特写（侧踢 / 霹雳舞 / MMA踢 / 射箭后坐）：

![动画特写四宫格](img/animations-grid.jpg)

## 命令行

```sh
npm run motion:bake    # FBX → 预烘 .clip.json + motion/index.json（增量）
npm run motion:video -- --video <mp4>   # 视频 → m2mr → canonical .clip.json（≤15s、≤700KB）
npm run motion:qa     # clipQa：硬失败拒收，slide/dip/pop/fingers/follow 仅 warn
npm run build && npm run typecheck && npm test
```

`motion:qa` 的 warn 是分诊提示，不是拒收理由 —— 舞蹈 / 格斗的踢、跳、旋转
本来就会低脚位与大弯曲；只有 NaN / 炸骨（>60°/帧）/ 瞬移（>0.5 m/帧）硬失败。

## 待补充：对照 Ajian-Motion 动作列表

对照 [Ajian-Motion 动作目录](https://github.com/Ajian-Motion/ajian-motion/blob/main/docs/MOTIONS.zh-CN.md)
（19 条：程序生成 walk/run/sprint + 已保存轨迹），本仓库已覆盖 walk、run、挥手（`waving_glb`）、
坐下（`sitDown` 原语 + `sittingidle_glb`）、转身（`turn` 原语）。缺口已实查 Mixamo（登录后检索）：
`sprint` 与 `pick up` 有对应动作，已烘入；其余几条 Mixamo 无对应动作（前缀模糊检索只返回
transition / capoeira / hanging 类），属于 Ajian 程序生成的轨迹动作，不走 FBX 补：

| Ajian | 本仓库现状 | 结论 |
| --- | --- | --- |
| 10 · 冲刺 `sprint` | `two-cycle-sprint`（1.07 s，已烘，`motion:qa` 通过） | 已补 |
| 17 · 拿起低处杯子 `raise-cup` | `picking-up-object`（3.43 s，已烘，`motion:qa` 通过；t=1.5 弯腰取物、t=2.5 起身截图核对） | 已补（通用弯腰取物） |
| 14 · 端稳托盘 `tray-stop` | 无 | Mixamo 无托盘动作（`tray` 只返回 transition）；仅原语 / 轨迹可做 |
| 23 · 放下杯子 `set-cup` | 无 | `cup` 只返回 capoeira / 骰子；仅原语 / 轨迹可做 |
| 21 · 左迈递盒 `offer-left` | 无 | `handing` 只返回悬挂 / 着陆；仅原语 / 轨迹可做 |
| 35 · 手腕切菜 `chop-wrist` | 无 | `chop` 只返回高尔夫劈砍 / 切割；仅原语 / 轨迹可做 |
| 13 · 低头看鞋 `04-shoes` | 无 | 头部动作，可用原语 `nod` 近似 |

向前 / 向后 / 向左 / 向右迈步（25–28）与转身回看 / 站正（30–31）由 `walk`/`turn` 原语 +
`move`/`facing` 已覆盖，不必另烘。新增 Mixamo 动作仍按 FBX（只动画、不要 skin）→ `npm run motion:bake` → `npm run motion:qa` 硬失败闸验。

## Ajian 预设轨迹（PRESETS，200 条 BVH/JSON）

[PRESETS.zh-CN.md](https://github.com/Ajian-Motion/ajian-motion/blob/main/docs/PRESETS.zh-CN.md)
的 30 条精选（#36–65：楼梯、翻越、开门、攀梯、扫地、擀面等）是**整段运动轨迹**，
不是单帧姿势（本仓库姿势库 69 条是单帧）也不是 Mixamo 单片段。仓库 MIT，
200 条 JSON/BVH 已随仓库分发（BVH 只含骨骼、厘米；JSON 含道具轨迹）。

- 已覆盖 / 近似：站立换重心（40）、步行变速（51）、原地转身（52）、坐上高凳（57）、
  起身接步（45）、探身观察（55）、经过桌边顺手取物（64 ≈ `picking-up-object`)。
- **已烘 13 条**（2027-01-02 批量下载 FBX → `npm run motion:bake` → `npm run motion:qa`，
  12 条 `[OK]`、1 条硬失败保留）：`descending-stairs`（36 · 29 帧短片段）、
  `vault-over-box`（38）、`open-door-outwards`（39）、`climbing-ladder`（42）、
  `pick-fruit`（43）、`opening-a-filing-cabinet`（49 · 14.17 s，QA 硬失败
  `RightHandRing2` 68.5°/帧 @f104 —— 源单帧手指 snap，保留）、
  `edge-slip`（53 · 重新获得平衡）、`ducking`（54）、`run-to-flip`（37）+
  `running-slide`、`run-to-stop`、`jumping`（单手撑地跳，65）、`running-jump`（47 · 28 帧）。
  这些动作本身有货，缺的是楼梯 / 梯子 / 门 / 抽屉等布景，挂上会悬空；
  冲刺急停折返（37）另有 `two-cycle-sprint`。  `vault-over-box` / `opening-a-filing-cabinet`
  已导演台挂载截图验证（t=0.8 / t=0.5 角色可见；t≥1.8 角色因 root 位移跑出画框）。
- **普通走 / 跑已由预烘版替代 ybot 自带**：`standard-walk`（标准步行，1.17s 循环）
  与 `standard-run`（标准跑步，0.73s 循环）烘好后，`getGlbRegistry` 隐藏 ybot 的
  `walk_glb` / `run_glb` 行（baked 版挂任何 identity-rest 素体，无需切 ybot）；
  原语 `walk` / `run`（程序化、驱动脚本 root 位移）保留。两条 QA `[OK]`，
  导演台 t=0.6 / t=0.35 截图验证。
- **Mixamo 无货**（前缀模糊检索只返回噪声）：换手擦托盘（48）、扫地（58）、耙地（59）、
  双手擀面（60）、扶锅搅拌（61）、脚踩打气（62）——只有 Ajian 的程序生成轨迹可用。

## 素体 / 动画 rig 边界

- **canonical 动作片段**（预烘 `.clip.json`）以男女素体（bodyMale/bodyFemale）为目标 rig；
  ybot 同轴约定可挂（可能不准）；soldier 是另一套骨架，动画面板拦截 canonical 挂载
  （见 `lib/core/rigProfiles.js`）。
- **视频抽动作**（`npm run motion:video`）依赖外部工具链：
  [Motion2MixamoRig](https://github.com/MaxLiu22/Motion2MixamoRig)
  （Python + GVHMR/SMPL-X 权重，均不入库）；产物是派生骨骼轨道数据（`.clip.json`），随仓库分发的
  只是骨架轨道，不含源视频 / 权重 / SMPL-X 模型。源视频溯源记在产 clip 那台机器的本地账本
  `motion-sources.local.json`（gitignore）。
- **照片 → 素体 / 网页导入道具**需要本机生成服务（Python + torch + SMPL 等），工具链未随本仓库
  分发；缺服务端点时面板自动禁用并提示，已登记条目与其余功能不受影响。
- **Mixamo / SMPL 衍生资源不入库**：Mixamo 素材授权仅限个人使用；相应素体 GLB 与原始 FBX
  都不随仓库分发（见 `lib/public/models/ATTRIBUTION.md`）。
- **NatuPy 胸部惯性**只支持朝 +Z 的 GLB 素体与成年体型（侧车 params 门禁），程序化骨架不适用。
- **Blender 出帧 / 建景**（`director_scene_build`、布景烘焙）需要本机 Blender ≥4.2
  （发现顺序：`--blender` > `BLENDER_EXE` 环境变量 > 标准安装位 > PATH；非默认盘安装请设 `BLENDER_EXE`）。
