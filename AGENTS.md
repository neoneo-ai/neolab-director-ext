# AGENTS.md — neolab-director-ext 工作约定

改代码 / 排查「改了没生效」时先读这页。
English readers / agents: the TL;DR below summarizes the operational rules; **the Chinese body
is the single source of truth** — if they ever diverge, the Chinese wins. Headings in parentheses
map to the Chinese sections.

## English TL;DR

**Repo hygiene**（仓库卫生）
- **No local absolute paths in any git-tracked file** — code, scripts, docs, data sidecars:
  drive-letter paths, Unix home dirs and UNC are all banned. They leak personal directory
  layout and are dead paths on every other machine. Localhost service URLs (127.0.0.1 + port)
  are network endpoints, not file paths — allowed (and env-overridable).
- Machine-dependent locations go through **args > env vars > portable fallback**: the standard
  shapes are run_scene.mjs's Blender discovery chain (`--blender` > `BLENDER_EXE` > Program
  Files enumeration > PATH) and poseQuality.mjs's data root (`--data-root` / `NEO_DATA_ROOT`,
  default writes only repo-local files). New scripts touching local executables / directories
  follow the same pattern — never hardcode.
- **Personal provenance metadata lives in gitignored local ledgers** (the
  `motion-sources.local.json` pattern): source video paths / run dirs / final GLBs never go
  into shipped clip.json / sidecars / index; references to in-repo artifacts use relative
  paths (e.g. a body sidecar's `poseDirs` points at the sibling `<key>.dirs.json`; the
  generator's Blender is recorded as a version string, not an install path).
- Pre-commit self-check (must come back empty): drive-letter grep
  `git grep -n -I -P "(?<![:\w])[A-Za-z]:[\\/]" -- . ":(exclude)*.lock"`, plus Unix-home and
  UNC patterns. Built bundles (web/*.js, host/*.js) are tracked too — clean sources give
  clean artifacts.

**Verification discipline**（验证纪律）
- **Green numeric gates ≠ visually correct**: clipQa / tests / typecheck passing does not mean
  the result looks right. Any visible output (sets, poses, clips, bodies, NatuPy deformation,
  Blender frame renders) must be screenshot-verified before you call it done.
- **Screenshot several views, not one**: problem frames plus control frames, and both body types
  when the change touches bodies or clips. Single frames hide defects (the "palm windmill fold"
  only showed up in Blender close-ups; NatuPy left/right asymmetry only shows from the front).
- **The verification surface is the director stage page** (playwright + 127.0.0.1:8765) — **not**
  Blender headless close-up renders, whose LBS/import artifacts once sent us chasing a phantom
  pipeline bug (see Video → motion). Blender renders are corroborating evidence only.
- Standard recipe (proven repeatedly in this repo): playwright clicks the clip row → set the
  range slider via native setter + input event (t seconds) → screenshot; check several
  timestamps (e.g. t=1/3/5) against source frames; keep before/after comparison images next to
  the `.bak` of the old artifact.
- Numeric probes and screenshots complement each other — probes catch sub-visible errors,
  screenshots catch what numbers can't measure. Do both.
- Screenshot artifacts live in `.playwright-mcp/` / `.scratch-verify/` (gitignored) — never
  commit them. Report finished work with screenshot paths so the user can eyeball the result.

**Build & reload**（改完怎么生效）
- `host/*.js`: `npm run build` → `node scripts/ext-reload.mjs` takes effect (`?gen=` busts the
  ESM cache; no studio restart). But the cache-bust only covers `index.js` — new exports added to
  `host/src/director.ts` won't load. Keep new route/sidecar logic self-contained in
  `host/src/index.ts`, or restart studio.
- `web/page.js` / `web/stage.js`: vite bundles. The page is an SPA — hash navigation does
  **not** re-import ESM modules; a real reload (`location.reload()`) is required. "It's in the
  bundle but doesn't run" ≈ skipped this.
- Studio runs a **copy** at `<data root>/plugins/director/` (ext-reload syncs it) — judge
  freshness after build + ext-reload, not by the repo directory alone.
- Scrubbing the timeline while paused only repaints when `renderDirty = true` is set
  (`seekGlobalTime` already does); otherwise the canvas shows a stale frame.

**Stage facade**（页面里的 stage 门面）
- No `instances` getter — use `members()` / `removeMember()` /
  `setMemberTransform(id, {x, z, rotationY})` / `applyPresetToMember(id, key)` / `setMembers(n)`.
- `createStage({ui:false})` silences all stage-level toasts — user-visible messages must live in
  the page layer.
- Animation clip rows are `div`s (`.ns-director-clip-row`), **not** buttons.

**Motion baking**（Mixamo 动画导入）
- FBX → `npm run motion:bake` → committed `.clip.json` + `index.json`. FBX originals are
  **never committed** (Mixamo license = personal use). Baking is incremental (one new FBX suffices;
  old ones can be deleted afterwards).
- Never hardcode `unitComp` — Mixamo FBX hip scale varies per file (cm vs dm); derive it from the
  hip rest world height (≈1 m). GLB sources: `1 / hip world scale`. Convert **positions only**,
  never quaternions.
- Source rest poses are non-identity → world-space delta retargeting is required; use the
  load-time `restQuats` snapshot (the stage applies "stand" right after mounting). Verify with
  bone direction vectors, not world quaternions.
- `.clip.json` is canonical form (bodyMale baseline: identity rest + meters). Re-baking the same
  id must **replace** the old entry (`selectAnimation` uses `.find`).
- Keep RDP decimation on (~0.5 MB budget). Shared bake semantics live in `scripts/clipBake.mjs` —
  change them in that one place only. Gate tests: `tests/motionVideo.test.mjs`. Post-bake QA:
  `scripts/clipQa.mjs` (hard fails reject the clip from the index).

**Video → motion**（视频导出动作 / m2mr）
- m2mr (Motion2MixamoRig) is an **external** repo, not here. All local patches are versioned on
  its **`neolab-patches`** branch (backup fork: neoneo-ai/Motion2MixamoRig). After re-cloning,
  `git switch neolab-patches` — do not re-apply patches by hand.
- `npm run motion:video -- --video <mp4> [...]`; `--glb <file>` skips m2mr entirely. Video clips
  are **non-looping** by default, trimmed to ≤15 s, compressed to ≤700 KB.
- Single-person is a hard gate (≥2 people in any sampled frame → reject); multi-person requires
  explicit `--people N|0` → per-person `<name>_p<i>.clip.json` + `<base>.layout.json` sidecar
  (page auto-places members by `medianX`; max 4 on stage).
- CJK / special-character video filenames crash gvhmr (Hydra lexer) — the script auto-copies to an
  ASCII name.
- **Provenance stays local**: source video paths / run dirs / final GLBs go to
  `motion-sources.local.json` at the repo root (gitignored). **Never** into clip.json (it ships).
- Intermediates live in `.scratch-m2mr/` (gitignored); `--skeleton <npz>` skips extraction.
  GPU runs: `.venv-gpu` + `gpu_window.py --hold-down`; ps1 scripts must be UTF-8 **with BOM**.
- Hands are on by default (`_hands` key suffix); `--no-detect-hands` for body-only. Gloved /
  occluded hands → unreliable hand channel; keep body-only as default, hands version for A/B.
- "Measure bone lengths to infer units" was tested and **rejected** (it measures body-proportion
  differences, not scale — would bake hips at ~94 m). Units come only from Armature scale (GLB) /
  hip rest height (FBX).
- Bad sources: montage videos → cut per shot, keep the longest continuous shot (smoothing cannot
  fix it); half-body videos → `scripts/smoothSkeleton.py` + `--no-foot-lock`.

**Rig boundaries**（素体 / 动画 rig 边界与角色切换）
- Canonical clips target **bodyMale/bodyFemale** (interchangeable). ybot mounts fine (same axis
  convention). **soldier is blocked** (different skeleton: −90° `Character` node + bind flips →
  whole body lies prone) and was **removed from selectable bodies**.
- Per-skeleton behavior is data in `lib/core/rigProfiles.js` (`selectable` / `canonical.*` /
  `idleClips` / `presetAxisFix` / `bindFlip`) — do not sprinkle `key === "soldier"` checks.
- Instances created without a player get one via `activate()` (add / re-activate / click-to-seat /
  batch preset) — without it, clips mount and the playhead moves but bones don't.
- Multi-person `_p<i>` clips auto-place members; group by base name + variant (hands key is
  `*_p<i>_hands_glb`, not just `*_p<i>_glb`).

**NatuPy chest physics**（NatuPy 胸部惯性）
- `lib/core/natupy.js` = function-by-function JS port of NatuPy (MIT); only the `400_none`
  coefficient pack ships; **adult body types only**.
- Auto-enable gate: sidecar `params.gender ≤ 0.35 && age ≥ 0.5` (currently only `bodyFemaleAdult`
  / the MPFB soft base); otherwise require explicit `natupy.enable({ adult: true })`. API:
  `stage.natupy` → `status / enable / disable / setOptions`.
- Pitfalls already fixed in code (don't regress): arm-swing sagittal angle = `atan2(z, hypot(x,y))`,
  **not** `atan2(z, -y)`; N3 anchor = platform centroid, **not** the single front-most vertex;
  vertex weight spread = 0.012 (not upstream's 0.022); pause freezes the current deformation;
  paused scrubbing replays 1 s of physics (`scrubNatupy`); clip switching resets the model
  (`resetNatupyInst`).
- Limits: +Z-facing GLB bodies with Spine2 only; no raised arms / lying / inverted; sports-bra
  results unreliable.

## 仓库卫生：硬编码路径红线（2027-01-01 开放前扫描后立规）

- **git 跟踪的任何文件（代码 / 脚本 / 文档 / 数据侧车）不写本地绝对路径**：盘符路径
  （单字母 + 冒号 + 分隔符）、Unix 家目录、UNC 一律不进仓库——泄漏个人目录结构，且在
  别人机器上全是死路径。2027-01-01 开放前扫描清过一轮，清掉四组：素体侧车的 poseDirs /
  blender 字段、categories.json 的 note、run_scene.mjs 的 Blender 候选、poseQuality.mjs
  的数据根。本机服务地址（127.0.0.1 + 端口）是网络端点不是文件路径，允许（且都有 env
  覆盖位，如 ext-reload 的 STUDIO_HOST）。
- **机器相关位置走「参数 > 环境变量 > 可移植兜底」**：标准形态是 run_scene.mjs 的 Blender
  发现链（--blender > BLENDER_EXE > Program Files(x86) 下 Blender Foundation 各版本枚举 >
  PATH）与 poseQuality.mjs 的数据根（--data-root / NEO_DATA_ROOT，缺省只写仓库内
  pose-lib/index.json）。新脚本涉及本机可执行文件 / 目录时照此办理，不写死盘符。
- **个人溯源元数据落 gitignore 本地账本**：源视频路径 / run 目录 / 终版 GLB 记
  `motion-sources.local.json`（见「视频导出动作」节），绝不写进随仓库分发的 clip.json /
  侧车 / index。引用仓库内产物用相对路径——素体侧车的 poseDirs 指同目录
  `<key>.dirs.json`，生成器 Blender 只记版本串（「Blender 5.2」）不记安装路径。
- **提交前自查**（应零命中；构建产物也在跟踪范围，源码干净产物才干净）：
  - 盘符：`git grep -n -I -P "(?<![:\w])[A-Za-z]:[\\/]" -- . ":(exclude)*.lock"`
    （lookbehind 排除 https:// 这类 URL 里的字母+冒号）
  - Unix 家目录：`git grep -n -I -E "(/Users/[a-z]|/home/[a-z])" -- .`
  - UNC：行首 / 空白后的双反斜杠（源码里写UNC必是四个连续反斜杠起）——
    `git grep -n -I -P '(^|[\s=,:])\\\\[A-Za-z0-9]' -- . ":(exclude)*.lock"` 应零命中。
    注意别误报：JS 字符串 / 正则字面量里的双反斜杠是转义符不是路径
    （如 `tools\\sync…` 相对路径、`[\\s\\t]`、`"\\w"`，构建产物里尤其多）。
  - `motion-sources.local.json` 含个人路径是**设计如此**——它是 gitignore 的本地账本，
    不进仓库即合规。

## 验证纪律：生成结果多截图核对（2027-01-01 立规）

- **数值闸全绿 ≠ 视觉正确**：clipQa / tests / typecheck 过了不等于结果看着对。任何可见输出
  （布景、姿势、动画 clip、素体、NatuPy 形变、Blender 出帧）都要截图验证过才能说「完成」。
- **多截几张，不是一张照片**：同一结果要截问题帧 + 对照帧（出问题的时刻前后），动了素体 /
  clip 的改动男女素体都过一遍。单帧容易藏问题——「掌心风车折」只在 Blender 特写里现形、
  NatuPy 左右不对称只有正面看才见。
- **验证面是导演台页面**（playwright + 127.0.0.1:8765），**不要**拿 Blender headless 特写渲图
  当验收面——LBS/导入伪影曾让我们把渲图假象当管线 bug 追（见「视频导出动作」节手指铰链
  清理条）。Blender 渲图只作旁证。
- **标准手法**（本仓库多次验证过）：playwright 点 clip 行挂载 → range slider 用 native
  setter + input 事件设 t（秒）→ 截图；多时刻（如 t=1/3/5）与源帧对照；重烘前后对照图与
  旧产物 `.bak` 并存留档。
- **数值探针与截图互补，不互相替代**：数值探针（clipQa、wrist_probe、roll_probe、骨骼方向
  向量）抓亚可见误差；截图抓数值量不出的问题。两样都要做。
- **截图产物落 `.playwright-mcp/` / `.scratch-verify/`**（均已 gitignore），不进仓库。向用户
  汇报结果时附截图路径（或直接贴截图），让用户能肉眼核对。

## 改完怎么生效（reload 坑，2026-12-27 踩过一轮）

- **host/*.js**：`npm run build`（tsc host）后跑 `node scripts/ext-reload.mjs` 即生效——宿主重导
  index.js（`?gen=` 破 ESM 缓存）。不用重启 studio。
- **web/page.js / web/stage.js**：vite 产物。**页面是 SPA，哈希跳转不重导 ESM 模块**：改完 web
  必须真 reload（`location.reload()` / 重开标签），只点页内按钮或切 hash 拿到的还是旧模块。
  「代码明明在 bundle 里却不跑」十有八九是这一步。
- **studio 加载的是副本** `<数据根>/plugins/director/`：ext-reload 会同步副本；副本里
  `web/page.js`、`host/*.js` 是否最新，以 `npm run build` + `ext-reload` 之后为准，别只看仓库目录。
- **宿主 ESM 缓存只破 index.js**：往 `host/src/director.ts` 加新导出后 ext-reload 读不到
  （依赖模块还是旧缓存）。新增路由 / 侧车逻辑尽量落在 `host/src/index.ts` 自给自足
  （fs 直读），或干脆重启 studio。
- **暂停态下拖时间轴不重绘**：渲染只在 `renderDirty || isPlaying || 尺寸/外观变` 时跑；改播放头要标
  `renderDirty = true`（`stage.js` 的 `seekGlobalTime` 已标）。没标的话骨骼变了、画布停在旧帧，
  看着像「调了时间没反应」。排查姿势对不对时，hover/动一下鼠标也会触发重绘 —— 先确认不是旧帧。
- **热重载新增 POST 路由曾永远 404**：studio 的 `setNotFound` 原先对非 GET 直接回 404、不走兜底链，
  而 ext-reload 热新增的路由（POST）只能挂兜底分发位 → 新 POST 路由收不到请求（GET 没事）。
  2026-12-28 已修 studio `host/src/plugins/static.ts`（兜底链不分方法先问）；撞上「老 studio 里新路由
  404 而旧路由正常」即此坑，修前唯一出路是重启 studio。

## 页面里的 stage 门面（sets.ts / 面板拿到的对象）

- **没有 `instances` getter**（那是库内部对象上的）：人数 / 清单用 `members()`；
  裁人 `removeMember()`；摆位 `setMemberTransform(id, {x, z, rotationY})`；
  套姿势 `applyPresetToMember(id, key)`；批量 `setMembers(n)`。
- 换场景清场（sets.ts loadSet）就是走 `members()` / `removeMember()` 裁回 1 人再
  `setMemberTransform` 回原点 + `applyPresetToMember(…, "stand")`；用错 getter 会恒为 0、裁不动。

## 布景侧车（seats / cast）

- 座位锚点 `<stem>.seats.json`、随场人物 `<stem>.cast.json` 由 `host/src/index.ts` 的
  `readSidecar / writeSidecar` 直读直写（数据根 scenes 目录 + 出厂 out 目录两处找）。
- 建景脚本里 `seat(x, z, rotY, pose, label)` 登记锚点、`write_seats(out, NAME)` 落侧车
  （`reset_scene()` 会清 SEATS 注册表）；深座（沙发）锚点要往座前沿偏 ~0.35，否则坐姿小腿插进座箱。
- 姿势库**手动质量标**另落 `<数据根>/pose/lib/quality-manual.json`（路由 `GET/POST /director/pose/quality`，
  `host/src/index.ts` 自给自足）：与启发式标（`scripts/poseQuality.mjs` 写 index.json 的 `quality`）分文件，
  重跑启发式 / robocopy 同步都不冲掉手标；面板「隐藏 / 只看低质」与卡片角标按「手标优先、落回启发式」生效。
- **姿势管理页**：深链 `#/director?admin=true`（普通用户看不到）——姿势面板变选卡批理：点卡选/取消、
  批量标低质 / 取消标 / 删除（`POST /director/pose/delete`，仓库 + 数据根同删索引 + 场景 + 预览，
  未进索引的 id 按实验库直删场景文件；git 可回滚）。实验库 = 数据根 `poses/` 下没进索引的遗留场景
  （`GET /director/pose/experimental` 扫出，面板勾「实验库」显示，不进 git：`data/` 被 studio .gitignore）。

## Mixamo 动画导入（预烘 .clip.json，2026-12-28 踩过一轮）

流程：从 mixamo.com 下载 FBX（**不要 skin，只动画**）放 `lib/public/models/` →
`npm run motion:bake`（`scripts/bakeMotionClips.mjs`）→ 写 `lib/public/motion/<pack>.clip.json` +
`motion/index.json` → 硬刷新页面。**烘好的产物随仓库入库**（克隆即用，使用者不用下载 FBX / 跑转换）；
FBX 原件不进仓库（Mixamo 仅限个人使用）。运行时**不解析 FBX**（`clipRegistry` 读 index.json，
`addMotionClip` fetch clip json → `prepareBakedClip`），ybot/soldier 的 GLB 自带动画仍走
`makeGlbClip` 现导。新增动画时才需要 FBX + `motion:bake`。**bake 是增量的**：只烘 `models/` 里
在场的 FBX，`index.json` 里其余条目原样保留 —— 加一条新动画只需放那一个 FBX 跑 bake，
**不必恢复/保留全部旧 FBX**（烘完即可删 FBX，产物 .clip.json + index.json 入库）。

踩过的坑（别再来一遍）：

- **FBX 内部动画名都叫 `mixamo.com`**（另有一个 0 tracks 的 `Take 001`）：用**文件名**派生
  key（`waving`），空动画过滤；`< 0.3s` 的是 Mixamo 导出的「姿势捕获」（sad_pose 等），
  当可播放片段会一闪而过 —— `clipRegistry.scanAnimations` 已过滤。
- **单位陷阱**：Mixamo FBX 骨骼世界 scale = 1 但 position 轨道值的尺度**逐文件不同** —— 旧批
  Hips y ≈ 100（厘米）、新批 Hips y ≈ 10（分米），硬编码 `unitComp:100` 会把新批压陷进地板
  （hips 被缩到 0.08~0.1m）。`bakeMotionClips.loadFBXPack` 改为按 **hips rest 世界高度**推
  「源单位/米」（hips rest 应≈1m，故 `unitComp = hipsWorldY`），不要写死。ybot/soldier GLB 是
  Armature scale 0.01（unitComp = 100）；bodyMale/bodyFemale 米制（unitComp = 1）。统一按
  `value × (targetUnitComp / sourceUnitComp)` 换算，**只换 position，不要换 quaternion**
  （scale 通道 importThreeClip 已按设计丢弃）。
- **rest pose 朝向不一致**：Mixamo FBX 的骨骼 rest 局部旋转非 identity（如 LeftUpLeg 绕 Z
  ~180°），bodyMale 全 identity。直接把源 local quaternion 抄到目标会四肢错位 —— 必须做
  **世界空间 delta 重定向**（`motionClips.retargetQuatsWorld`）：
  `Δ_world(t) = W_src(t) × inv(W_src_rest)`；`W_tgt(t) = Δ_world(t) × W_tgt_rest`；
  `q_tgt_local(t) = inv(W_tgt_parent(t)) × W_tgt(t)`。rest 全 identity 的源（ybot GLB）此变换
  退化为恒等，兼容老路径。**验证要看骨骼指向向量**（子骨相对父骨的偏移方向），别比世界
  quaternion —— 两套骨架的骨骼局部轴约定本来就不同。
- **目标 rest 必须用加载时快照**：角色挂载后 stage 会 `applyPreset('stand')` 摆站姿，骨骼
  quaternion 已不是 rest。`character.js` 的 `prepareGltf` 在加载瞬间存 `restQuats`
  （shortName → Quaternion），重定向只用它；当场 `getWorldQuaternion` 读到的会是站姿。
- **`.clip.json` 是 canonical 形态**（bodyMale 基准：rest identity + 米制），`prepareBakedClip`
  在运行时按目标 unitComp 缩放 position；目标 rest 非 identity（ch38 这类 Mixamo 素体）再做
  canonical→rest 对齐；identity-rest 素体（bodyMale/bodyFemale/ybot/soldier）直接可用。
- **Node 端调试 FBX**：`FBXLoader` 需要 DOM 全局（`self/window/document/Image`，见
  `bakeMotionClips.mjs` 头部 polyfill）；`GLTFExporter` 在 Node 导不出带骨骼/动画的 GLB
  （实测 0 字节）—— 别走「FBX → GLB」那条路，直接用 `makeGlbClip` 烘 clip.json。
- **同 id 片段替换**：`addMotionClip` 里 `active.clips` 同 id 的老 clip 要被新对象替换
  （`selectAnimation(clipId)` 用 `.find` 拿第一个匹配，追加式 push 会命中旧对象）。
- **Clip 体积已做三级压缩**（`bakeMotionClips.mjs`）：① 关键帧抽稀（RDP，slerp 口径 0.5° / 位置 1mm 容差；
  恒定轨道只留首帧）② 数值四舍五入 ③ 去 `easing:null`。7 条合计 **~0.5MB**（抽稀前 4.9MB / keys 4 万→8 千）；
  sittingtalking 45s 是最长的一条（279KB）。实测重建误差 ≤0.499° / 0.99mm。新增动画注意别把抽稀关掉。

## 视频导出动作（m2mr / Motion2MixamoRig，2026-12-28 接入）

- **本地改动已版本化：`neolab-patches` 分支（`d847a5f`，基于上游 `f05a718` = v0.1.8）**：全部本地改动
  （多人 `--people`、patch #1–#7、配套文档）提交在 m2mr clone 的
  `neolab-patches` 分支；远端备份 = GitHub fork（https://github.com/neoneo-ai/Motion2MixamoRig，
  已推；clone 里 `origin` = 上游、`neolab` = fork）。**重新 clone 不再手打 patch**：clone fork →
  `git switch neolab-patches`；上游升级 = `git fetch upstream && git rebase upstream/main neolab-patches`。
  `.scratch-verify/`（多人测试产物）已 gitignore 不入库。
- **链路**：视频 →（外部 **m2mr**，[Motion2MixamoRig](https://github.com/MaxLiu22/Motion2MixamoRig)：
  GVHMR 提骨架 + 重定向到 Mixamo 骨架）→ `mixamo_character.glb` → 本仓库烘成 canonical
  `.clip.json` + `index.json`（与 `motion:bake` 同口径，共享 `scripts/clipBake.mjs`）。
  真 reload 导演台页后新动作进「动作片段」面板，挂男女素体即播。视频动作默认**不循环**
  （单次录制没做循环归一，`isCyclicalAnim` 那套启发式只适用于 Mixamo 包；`--cyclical` 显式标周期动作）。
  `motion:video` 的视频来源 canonical clip 默认裁到 **≤15s**，并用 `clipBake.compressClip({maxKb:700})`
  逐级放宽抽稀，避免手部版 / 长舞蹈把 `.clip.json` 烘成近 1MB 的大文件。
- **CLI**：`npm run motion:video -- --video <mp4> [--name 键] [--label 中文名] [--rig fbx] [--people N]
   [--m2mr 仓库dir] [--skeleton npz] [--device cpu|cuda|mps] [--no-detect-hands] [--out dir]`；
   `--video` 默认开启手部检测并给输出键名追加 `_hands`；显式 `--no-detect-hands` 才导出身体-only 版本。
   `--glb <mixamo_character.glb>` 跳过 m2mr 直接烘现成 GLB —— **Blender 路线**：m2mr 自带 Blender
   扩展（N 面板跑同一条管线），在 Blender 里导出 glb 后走这个模式，本机不必装 Python 环境。
   `--note <说明>` 把预处理口径写进 clip.json `source.note`（切镜裁段 / 平滑 / 关 foot-lock 等）。
   `--people 0` 多人视频：m2mr 跟踪画面人物，逐人写 `skeleton_motion_p<i>.npz` /
   `mixamo_character_p<i>.glb`，本脚本烘成 `<name>_p<i>.clip.json`；`--people N` 只取前 N 个。
   `--glb` 不支持 `--people`，`--skeleton` 也不能和 `--people` 共用。
- **m2mr 不在本仓库**（Apache-2.0，Python 3.11+）：定位顺序 `--m2mr` > 环境变量 `M2MR_HOME` >
  PATH 上的 `m2mr`；找不到时打印安装步骤（venv + `pip install -e .`，chumpy 要 `--no-build-isolation`）。
  首次 run 自动下 ~5GB 权重（可先 `gvhmr download demo` 预下，env `GVHMR_CHECKPOINTS`/`GVHMR_BODY_MODELS`
  指到 m2mr 仓库的 weights/ 与 assets/body_models）；SMPL-X（门控注册下载）按 m2mr README 放它仓库的
  `assets/body_models/smplx/SMPLX_NEUTRAL.npz` —— 脚本预检早报链接，不等 m2mr preflight 跑一半。
- **骨架 FBX 免 Adobe 账号**：`scripts/blender/export_mixamo_rig.py` 把 ybot.glb（CC0）转成
  `Y_Bot.fbx` 进 m2mr `assets/mixamo/`。配方（实测 v7400）：骨骼/顶点组名加冒号
  （mixamorigXxx → mixamorig:Xxx）+ **不做 transform_apply** —— Blender 导出器 Pose bind = BU 世界矩阵×100、
  Lcl Translation 按 BU 原样写，Armature 的 0.01 恰被 ×100 抵消 → 落盘即 Mixamo 厘米口径
  （apply 过反而错：Pose 线性部分 ×100 → verify_rest_fk 炸 ~171）。验证：`.scratch-verify/verify_rig.py`
  （m2mr venv 跑 check_rig / rest_fk_err 5.3e-06 / rest_skin_err 8.8e-06）。
- **速度**：CPU 提取 30s 片段首跑 ~8-15 分钟（权重已在后 ~3-5 分钟）；已带 `--no-preview` 跳预览视频。
  中间产物（skeleton_motion.npz / glb / run.json）落 `.scratch-m2mr/<name>/`（gitignore）——
  换骨架重烘用 `--skeleton <该目录>/skeleton_motion.npz` 跳过提取（几十秒）。
- **坑：中文 / 特殊字符视频名直接炸 gvhmr**：gvhmr 把视频名当 Hydra override 传
  （`video_name=<stem>`），CJK / 括号让词法器报 `LexerNoViableAltException`
  （「6月15日(2).mp4」实测，preflight 全过、加载完 ckpt 才炸）。motionFromVideo 已内置：
  名字不安全的视频自动复制为 `<产物目录>/<ASCII 下划线名>.mp4` 再交给 m2mr。
  **溯源不进 clip.json**（随仓库分发、个人视频路径不入库）：烘焙成功后脚本自动把
  源视频路径 / run 目录 / 终版 GLB 合并写入仓库根 `motion-sources.local.json`
  （.gitignore 本地账本；重新生成时照它找回源视频与中间产物）。
- **手机竖屏视频无 focal 元数据**：gvhmr 用对角 FOV 启发式（~43mm 等效），in-cam 深度会偏高
  （~65%），但「Pose and bearing are unaffected」——骨骼旋转/朝向不受影响， hips 平移尺度可能偏大；
  m2mr CLI 没暴露 --f_px/--f_mm，属上游行为，见 warning 即可。
- **`motion:video` 默认含手；身体-only 要显式 `--no-detect-hands`**：不开手部通道时 30 根手指骨整段 rest（clip 里是单键
  identity 轨道、run.json `hands=null`），面板里「身体在跳手是死的」。手部通道依赖：MANO 注册
  （mano.is.tue.mpg.de → `models/MANO_RIGHT.pkl` 放 m2mr `assets/body_models/mano/`，首跑自动转 npz）
  + HaMeR 权重 ~2.7GB（UTexas 源自动下）。CPU 手检 ~17min/1063 帧。事后补手：
  `m2mr run --skeleton <旧run>/skeleton_motion.npz --detect-hands --output-dir <新dir>`——**body cache
  必须跟在新产物目录旁**（`<新dir>/cache/`，从旧 run 拷），否则 `find_body_cache` 报 FileNotFoundError；
  烘回同名 clip 用 `motion:video --glb <新dir>/mixamo_character.glb --name <旧键>`（updateMotionIndex
  按 file 名替换，不增殖）。多人视频逐人补手：`--people 0` 的逐人缓存住在
  `cache/<video_stem>/p<i>/`，`--skeleton` 单跑只看 `cache/*/preprocess/vitpose.pt`；给第 i 人补手时
  新建 `<新dir>/cache/p<i>/`，把旧 run 的 `cache/<video_stem>/p<i>/{0_input_video.mp4,preprocess,hmr4d_results.pt}`
  整包拷进去，再跑 `m2mr run --skeleton <新dir>/skeleton_motion.npz --detect-hands --no-preview`。
  2026-12-29 的「超甜三人组」手部版就按这条路补出来的，键是 `chaotian3renzu_p<i>_hands`。
- **戴手套/遮挡的手：手部通道质量不可靠（2026-12-29 实测）**：黑纱手套下 HaMeR 的 MANO 拟合出
  恒定握拳 + 手 frame 歪（带歪手腕）——源视频张手 gesture 在 GLB 里是拳头（Blender headless 渲 GLB
  对比：`.scratch-verify/render_glb_frame.py`）。属输入质量而非管线 bug；裸手/浅色手套手部通道才可用。
  处置：身体-only 版做默认（`dance`），手部版另存（`dance_hands`）面板 A/B。`--glb` 重烘用
  `--source-video` 保溯源（记 `motion-sources.local.json` 本地账本，via 推断 m2mr）、`--group` 覆盖分组（视频名一般不命中 Mixamo 组表）。
- **腕 orient 闸尝试后已回退（2026-12-31）**：计划的手指 curl 闸复核**前提不存在**（1s 窗 curl 均值>70° 且
  std<5° 扫全部 56 个手部 npz **0 命中**）。真实残差是**腕 orient 噪声**：npz `hand_orient` 逐帧步长 median
  37–57°/帧（max ~180°），烘进 clip 成 `LeftHand` 炸骨（clipQa 标 hard-fail），裸手/戴手套同样。
  **归因（实测）**：源错、对应忠实——异常帧原始 orient 逐帧 96–175° 翻转（HaMeR 腕估计噪声），重定向只是忠实
  映射坏 orient（映射错会是系统性恒定偏折而非逐帧翻转）。修尝试均更差：尖峰闸（丢翻转帧）clip 仍炸；基线闸置
  中性腕→相机系 identity 经重定向成 ~90° 折腕；重度平滑→手型仍折。用户拍板**还原**。已 git 回退 m2mr patch #8
  （cli/hand_retarget/pipeline 干净），三人组 clip 从原始 head3 GLB 重烘还原、布局侧车 x/z=medianX 保持铺开。
  根治改在 **HaMeR 提取侧**（2026-12-31，见下条），head3 版保留为回退基线 `.scratch-verify/chaotian3renzu_p*_hands.head3.bak.json`。
- **提取侧腕向稳定 + 手部裁剪修正（2026-12-31，m2mr 本地 patch，`extractors/hamer.py`）**：
  - **根因两个**：① `wrist_box` 用 2D 肘→腕长度定裁剪边长——前臂朝镜头（6s 三人摊掌）时塌到 20–33px（比手还小，
    手指被裁掉，HaMeR 输出垃圾 orient）；肘/腕关键点跳人时又涨到 160–296px（裁到脸/别人）。改为身体比例：
    `hand_box_side` = 0.60×肩宽（肩不可见时 0.10×身体框高），钳在 [0.07, 0.35]×框高、≥24px；腕点跑到跟踪框外
    （x±0.20W / y±0.10H 外）直接判无效不裁（关键点跳到邻人手）。② HaMeR `global_orient` 单帧噪声固有：
    即使裁剪正常，逐帧仍 60–180° 翻转（`hand_orient_raw` 保留原件对照）。`stabilize_hand_orientation`
    （`detect_on_cache` 视频路径自动跑）：世界系下 robust 局部 medoid 聚类（窗 ±0.17s，截断距离 90°，
    离群阈 45°）→ 不合格帧在前臂相对系里按「aim 大圆 + roll 最短」插值（**不能**直接 SO(3) slerp：roll 差 180°
    时 aim 会扫过反方向）→ 四元数高斯低通（0.10s）→ 前臂屈曲门控（>88° 预剔除候选、>80° 最小旋转钳制，
    含抗平行退化处理）→ 轻平滑再钳。骨架 `joints_3d` 的前臂方向提供约束（`detect_and_append` 从 npz 读入）；
    无 cam_to_world/骨架时退化为相机系纯时间滤波。
  - **产物**：`head4_hands_p{1,2,3}/run`（重跑 `m2mr run --skeleton head3_hands_p{i}/skeleton_motion.npz
    --detect-hands --output-dir head4_hands_p{i}/run --no-preview --device cuda`，复用 head3 的 cache/p{i}），
    `rebake_chaotian_hands_h.mjs` 重烘三条 clip（`hand_orient_raw` 新键 ~27KB，稳定化说明写进 source.note）。
  - **验收**：三人组 3 条 clipQa 全 `[OK]`（原 hard-fail 消失）；腕角 p50 从 ~50° 降到 21.6–33.9°、max 70.6–85.6°
    （原 max 159.6°）；逐帧 Hand 步长 max 23–31°/帧（源 180°）；6s 掌心法线朝上（与视频摊掌一致），
    9.0/9.5s 掌向与已验收的 raw 一致（f270 掌法线 +0.98z 远离镜头 = 手背朝镜头）。`motion:config` 侧无改动。
- **手腕「拧一圈」修在重定向侧（2026-12-31，m2mr `mixamo/retarget.py::_distribute_wrist_twist`）**：
  HaMeR 给的是 Hand 的**世界**朝向，但身体重定向只做 swing + 前臂 roll 连续（不跟旋前/旋后）——
  摊掌朝上时整段旋后量全落在 Hand 关节上：Hand 局部旋转相对 rest 达 128–167°（最终掌心方向是对的，
  但手腕相对前臂拧了快一圈；`wrist_probe` 的「腕角」量的是 aim 偏离前臂，所以看不出来）。修法：
  对带 MANO orient 的手，每帧在 ForeArm 局部系算手腕相对 rest 的旋回 `delta=(restHand@r_hand)@restHand.T`，
  绕前臂轴（ForeArm→Hand 子骨偏移轴）取 twist ψ，然后
  `r_fore' = r_fore @ Rot(axis, ψ)`、`r_hand' = restHand.T @ Rot(axis, -ψ) @ restHand @ r_hand`
  （ForeArm 绕自身长轴 roll 不改肘/腕位置，也不改 Hand 的世界朝向；Hand 关节只剩屈伸/偏斜）。
  无手数据/无 orient 的帧跳过。实测量：Hand 世界朝向与 head4 最大偏差 ≤1.3°，Hand 局部旋转
  median 23–33° / p90 47–59° / max 68–94°（原 p50 43–125 / max 167），ForeArm 承担旋前旋后（p90 151–170°）。
  重定向不需重提取：`m2mr run --skeleton head4_hands_p{i}/run/skeleton_motion.npz --output-dir
  head5_hands_p{i}/run --no-preview --device cpu`（11–12s/条）；`.scratch-verify/rebake_chaotian_hands_i.mjs`
  重烘（head4 版备份 `.scratch-verify/chaotian3renzu_p*_hands.head4.bak.json`）。三 clip clipQa 仍全 `[OK]`。
- **前臂整圈拧（t≈5s）修在重定向侧（2026-12-31 晚，head8；m2mr `mixamo/retarget.py`，neolab-patches 未提交）**：
  超甜三人组 t≈4.4–5.0s 有一人（舞台右 = p2）右前臂肉眼拧整圈。根因两层：① 握拳/互握遮挡段 HaMeR raw
  orient 散在全球，head4 稳定器的 medoid 闸只杀逐帧尖峰、不杀**持续 ramp**（局部一致就放行），stabilized
  orient 里仍留着 ~300–360° 的持续旋后（慢 ramp 3–8°/帧也能溜：EMA/带宽跟随都挡不住，实测漂到 total -344°）；
  ② head6 的 50/50 分摊 + turns 分支会把这种总量钉在 ±180°，身体重定向的 aim-twist 闩又让 ForeArm roll 在
  0/180 两变体间随机游走（run.json `twist_events: 301`）。
  修法（`_distribute_wrist_twist`）：a) 四条臂骨（Left/Right Arm+ForeArm）退出 aim-twist 闩——臂骨绕自身
  aim 轴的 roll 是自由的（肘/腕位置定 aim、手的世界朝向另有补偿），前臂 roll 交给分摊全权；b) 目标 twist
  ** unwrap 连续化**（wrapped 表示在反极点跳 180°，wrapped 空间的任何 clamp 都会翻）；c) 源 ramp 快于手腕
  物理速度（>8°/帧）时**冻结**输出保持最后一个可信腕姿（cont 一起冻，解冻不跳）；d) 总旋前/旋后钳到
  ±90°（解剖全弧），ForeArm/Hand 各半 ≤45–61°；e) band 修正 φ 折回 Hand 关节。掌向不变量只在 |total| ≤90°
  内严格成立：真实动作（含 6s 摊掌等 |total| 超解剖弧的源）超弧部分被钳 → 9.0/9.5s 手到头侧的掌向与
  head5 备份偏差 40–178°——**用户拍板解剖优先**（「手臂不可能拧 130 度」），掌向精确与解剖有界不可兼得，
  要掌向精确得另做「中位基线居中 band」（未做）。产物 `head8_hands_p{1,2,3}/run`，
  `rebake_chaotian_hands_k.mjs` 重烘三条；clipQa 3/3 `[OK]`；`.scratch-verify/roll_probe.mjs` +
  `roll_ranges.mjs`（gauge-free 骨绕自身长轴 roll，clip/GLB 通吃）实测全片无 |roll|>90°、单帧 ≤25°/帧
  （head6 是 ±180 钉死 + 89–168° 单帧跳）；掌向对照 `.scratch-verify/palm_invariance.mjs`（GLB）。
- **手指铰链清理（2026-12-31 晚，本仓库 `scripts/clipBake.mjs::cleanFingerHinges`）**：HaMeR/MANO 手指旋转
  在源骨架里逐关节 hinge 轴歪斜/符号翻转（小/遮挡手），烘到 canonical 后掌心 mesh 被撕（风车折、指节四散）。
  烘焙时对每根手指骨把局部旋转只保留绕「骨长轴 × 掌法线 (0,-1,0)」铰链轴的分量（丢侧偏/扭转噪声）并按
  关节钳 ROM（MCP ≤90°、PIP ≤110°、DIP ≤75°、拇指另表）；判据 `tests/fingerHinge.test.mjs`。
  **验证面用导演台（playwright + 127.0.0.1:8765），别信 Blender 特写**：`.scratch-verify/render_hand_clip.py`
  （bodyMale/bodyFemale + clip 逐帧 pose bone）渲出的「掌心风车折」是 Blender LBS/导入伪影——rest mesh 干净、
  wrist-only 与全 clip 渲图同伪影、stage 上两素体均正常（`.playwright-mcp/stage-{male,female}-78.png`）。
  残留的手指细节（握拳拇指位置、半握爪）是源估计质量（小/遮挡手 HaMeR 半 curl），管线侧已无杠杆，
  要更准得动提取侧（手部 crop / 模型），是另一档工作量。
- **dance_hands 已重处理到现行管线（2026-12-31 晚）**：旧 clip 还是 head3 GLB（未稳定 orient + 旧腕分摊 +
  无手指铰链清理），用户报「很多手腕弯折」。重跑：head3 npz 的 hand_orient 当 raw 过稳定器
  （`.scratch-verify/restabilize_orient.mjs` 现在兼容无 hand_orient_raw 的旧 npz）→ `head9_dance_hands/`
  → `rebake_dance_hands_h.mjs` 重烘（clipQa 过，仅 footSkate warn）→ 导演台 bodyFemale t=3/8 腕部正常。
  **太痛了（taitongliao）手部 clip 仍是 head3 口径**，要修走同一条路。
- **单人默认是硬闸；多人视频要显式开 `--people`**：默认 `check_video` 采样帧任何一帧 ≥2 人直接拒。
  `--people 0` 允许多人，m2mr 逐 YOLO track 产一份骨架/GLB；`scripts/blur_crowd.py --in <v> --out <mp4>
  --regions "x0,y0,x1,y1;…"` 把观众区降采样块状模糊（默认倍率 14；中心主体不动、不改构图），处理后
  单人 `check_video` 也过（千年的祈禱全身版实测：两侧底部观众席糊掉即过）。模糊块碰到裙摆/飘带边缘无碍（网格不进烘焙）。
- **m2mr 多人 patch（2026-12-29 本地）**：`motion2mixamorig/extractors/gvhmr.py` 新增 `_extract_video_people`
  （YOLO track 多人 → 逐 track RTMPose/HMR2 特征 → 逐人 `recover_motion` → `skeleton_motion_p<i>.npz`），
  `pipeline._run_multi_pipeline` 逐人重定向/写 GLB，`cli.py` / `checks.py` 支持 `--people`。
  默认单人路径不变；`--people 1` 仍走旧 `check_video` 闸。m2mr clone 升级后这个 patch 要一起重打。
- **头部冻结 / 细节不足（2026-12-29 修，m2mr 本地 patch #3）**：旧 m2mr 只重定向关节位置，Head 骨
  的 aim 只能把头颈“抬起方向”转到 Neck/Head 链上，不能表达 SMPL head 的 yaw/roll，烘出的 canonical
  clip Head 轨全 identity。修法：`extractors/smpl_rotations.py` 从 `hmr4d_results.pt` 的
  `smpl_params_global`（global_orient + 21×3 body_pose）算 SMPL-24 全局旋转矩阵；`gvhmr.py` 写进
  `skeleton_motion.npz` 的 `joint_rotations`，`retarget.py::_head_rotation` 用
  `R_BODY_ALIGN @ R_head[:,0/1]` 作 Mixamo Head rest 左/上轴，让 head 的局部 +Z 自然落在脸部朝向上。
  旧 skeleton 缺字段时用 `.scratch-verify/augment_head_rotations_all.py` 补；重烘只跑
  `m2mr run --skeleton <npz> --output-dir head2_<name> --no-preview --device cpu`，再
  `node .scratch-verify/rebake_head_all.mjs`。
- **手腕 90° 折断（2026-12-29 修，m2mr 本地 patch）**：所有视频 clip 的腕都被弯 90°（身体-only 也中招）。
  根因在 m2mr `mixamo/retarget.py` 的 `_hand_rotation`：硬编码 `HAND_LOCAL_AXIS=[0,1,0]` 把 Hand 骨
  local +Y aim 向 wrist→hand 方向，但 Y_Bot.fbx（源于 ybot.glb）的 Hand 骨 local +Y 是**掌面法线**
  （T-pose 朝世界正上），与手指方向差 90° → 每帧多转 90°。源数据（skeleton_motion.npz 人类关节）腕角
  中位 11°，是干净的。修法：从 67 骨 `ybot_rig` 实测 `child_offset_cm(Hand, HandMiddle1)` 作 rest 轴
  传进 `retarget_one_frame(hand_axes=…)`（改 `animation.py` 两处 + `retarget.py` 三处）。
  修后腕角 p50：streetdance 11.7°/11.2°、dance 14.5°/13.5°、orientalshow_full 21°（从 86-95° 降下）。
  **m2mr 仓库是外部 clone（本地任意目录，clone 见本节首条）——patch 已入 `neolab-patches` 分支，升级走 rebase 不再手打**。
  量化探针：`.scratch-verify/wrist_probe.mjs`（canonical clip，rest 6°）、`glb_wrist_probe.mjs`（源 GLB）。
  只改重定向不需重提取：`m2mr run --video <原视频> --skeleton <旧run>/skeleton_motion.npz --output-dir <新dir> --no-preview`
  （纯 numpy，12-22s/条，不走 GPU 窗口），再 `motion:video --glb <新dir>/mixamo_character.glb --name <旧键> --source-video <原名>`。
- **膝盖抖动 foot-lock IK 低通（2026-12-31 修，m2mr 本地 patch #7；源 PR #11 closed 未合并）**：
  two-bone IK 直接读 FK 的 hip/knee/ankle/ball 世界位置求解，提取器逐帧噪声被放大成膝盖抖动
  （PR 实测腿 0.53 vs 躯干 0.07 deg/frame²；关 foot-lock 0.30——一半腿抖是 IK 放大输入噪声）。
  修法：`mixamo/foot_lock.py` 解 IK 前对这 4 个输入做零相位 Gaussian 低通（`smooth_track`，
  radius=3σ、edge repeat padding；`IK_SMOOTH_S=0.05`，CLI `--foot-lock-smooth SECONDS` 默认 0.05、
  0 关闭）。钉脚目标用平滑轨的**段均值**——低通不改段内均值，脚不滑（实测 dance correction
  7.1→6.8cm、hip shift 80→78 帧，几乎不变）。传参链 `cli.run()` → `run_pipeline(foot_lock_ik_smooth_s=)`
  → `build_animation` → 两处 `lock_feet`；**多人路径 `_run_multi_pipeline` 也透传**（PR 没有，
  本地扩展保单人/多人一致）。重跑不用重提取：`m2mr run --skeleton <旧run>/skeleton_motion.npz
  --output-dir <新dir> --no-preview [--foot-lock-smooth 0.05]`。实测（retarget-only ~25s/1063 帧）：
  腿骨角二阶差分 median dance -14%（0.789→0.679 deg/frame²）、chocolate -5%，`--foot-lock-smooth 0`
  与旧产物逐位一致（patch 惰性）；|ω| median 几乎不变（真实动作无损）。探针：
  `.scratch-verify/footlock_jitter_probe.mjs`。高运动 clip 降幅小（真实运动主导抖动）；某条显「肉」
  可降 0.03 或 0。存量 clip 未重烘，按需逐条决定。**已入 `neolab-patches` 分支**（上游不会收）。
- **手掌方向（2026-12-30 真修，m2mr 本地 patch #6；旧 #4/#5 作废）**：
  旧 #4/#5 把 `hands.pose[frame, side, 0]` 当「MANO 腕部全局旋转」——误读：npz 的 `hand_pose` 只存
  15 个手指关节父相对旋转，**index 0 是 index1 指节**；HaMeR head 真正的腕部 `global_orient` 在
  `hamer.py::predict` 只取 `params["hand_pose"]` 被丢了 → 掌向从来没跟源动作走（实测 9.0s 左手 /
  9.5s 两只都翻）。#4/#5 的 basis/去闩/翻 lateral 符号都建立在这个误读上，已废弃（C 补丁的「带手数据
  手骨不过闩」保留无害）。
  修法：① `hamer.py::predict` 同时返回 `params["global_orient"]`（左手同样 `_MIRROR@R@_MIRROR`）→
  npz `hand_orient (F,2,3,3)`；`detect_on_cache` 另存 `hand_cam_to_world (3,3)` = 缓存
  `hmr4d_results.pt` 里 `gl.global_orient[0] @ ic.global_orient[0]^T`（静态相机，同 gvhmr
  `_world_transl_from_incam` 口径；本片约 diag(−1,−1,1)）。② `hand_retarget.py` 读出并同口径好平滑，
  `human_motion.py` 读 `hand_cam_to_world`。③ `retarget.py::_hand_rotation`：
  `D = R_BODY_ALIGN @ R_c2w @ Q_cam`，`A=_mano_frame(template, side)`，`B=c@A`，
  `frame_anim_from_axes(bone, parent_r, B[:,0], B[:,1], D@A[:,0], D@A[:,1])`；无 orient 的旧 npz
  仍走 index1 兜底。④ 重跑：把骨架去掉 hand_* 键、cache 放到骨架旁（`<dir>/cache/<clip>/` 里有
  `0_input_video.mp4, preprocess/{vitpose.pt,bbx.pt}, hmr4d_results.pt`），
  `m2mr run --skeleton <无手npz> --detect-hands --output-dir <dir>/run --no-preview --device cuda`
  （`.venv-gpu` 是 editable 装，改源码即生效；GPU 实测 chaotian 468 帧 26s / dance 1063 帧 100s）。
  新产物 `head3_hands_p{1,2,3}/run`、`head3_dance_hands/run`、`head3_taitong_p{1,2}/run`；重烘
  `rebake_chaotian_hands_g.mjs` / `rebake_dance_hands_g.mjs` / `rebake_taitongliao_layout_g.mjs`。
  ⑤ **掌法线约定（探针必须按这个）**：bodyMale rest 局部帧 identity，**左右两只手掌心法线都是局部 −Y**
  （T-pose 掌心朝下）；`_hand_frame` 的 e3 列 = cross(along,lat) 是「左手掌、右手背」——别拿 e3 当
  双手掌法线（上一轮 9.5s 误判就是右手用了 +Y）。几何可验证：`geom_palm_probe.mjs`（由骨骼世界位置
  算 cross 标定：Left 掌心=+cross，Right=−cross）只认几何，不认局部轴约定。
  验收：导演台 bodyMale 9.0s 手背朝镜头（视频同）、9.5s 手在头两侧手指探入发间（视频同）；
  对比图 `chaotian_frames/final_cmp_stage_90_95.png`、`stage3_t95_male.png`。
- **手指逐帧开/握跳变（2026-12-29 修，m2mr 本地 patch #2）**：HaMeR 单帧手指估计会在张开↔握拳间
  逐帧闪（实测 R index2：15°→97°→21°→43°→90°→11° 前后帧互不相关）；原 Gaussian（σ=0.08s）把尖峰
  平均成「半弯」，跟原视频手指差异大。修法：`hand_retarget.smooth_hand_pose` 在 Gaussian **前**加
  5 帧 medoid 预滤（每侧每关节选窗口内「到其它样本角度距离和最小」的候选四元数；einsum 下标要
  `'ikd,jkd->ijk'` 得 (w,w,15)，写错成 `'wid,wjd->wij'` 会静默算错）。修后 f30 张开 17-21° 对上
  源帧、f150 微曲；bodyMale 导演台 t=1/3/5 截图与源帧吻合。平滑度：步进 2.5°/帧（原 2.7°）。
  探针：`.scratch-verify/finger_mapping_check.mjs`（GLB 手指 anim 角度 vs npz hand_pose 角度，
  验证映射忠实）。导演台 seek 验收：playwright 点行挂片段 → range slider 用 native setter+input
  事件设 value（t 秒）→ 截图，bodyMale 默认素体即所见。
- **源素材是 montage 拼贴 / 半身构图 → 身体跳变（2026-12-29 查「东方美女」跳变）**：
  「歌舞秀·东方美女」源视频是 11 个硬切镜头拼的 20s 拼贴（帧差中位 9、切点帧差 37-56，
  切点与骨架 spike 帧逐一对上）——GVHMR 逐帧估单人骨架，切点处骨架瞬移，重定向后就是
  肉眼跳变；**这种 clip 不管怎么平滑都救不了，只能按镜头裁**。先
  `python scripts/detectVideoCuts.py --in <v>` 看镜头结构，montage 只取最长连续镜头
  （本例帧 212-456 = 8.1s）。半身构图（裙摆/裁切遮住腿）时腿步态是 SMPL 先验幻觉，
  甩 60-80°/帧假踢腿：`python scripts/smoothSkeleton.py --in <npz> --out <npz> --frames A-B`
  （腿关节 σ=3、其余 σ=1.5 逐关节高斯 + median 抗 spike + foot_contact moving average），
  并加 m2mr `--no-foot-lock`——foot-lock 会把幻觉触地的脚拽回接触点（实测单帧修正 44cm）
  在腿旋转上制造 snap（本例关后 quat 逐帧 max 80°→22°、p99 37.6→21.4）。
  重烘带口径：`motion:video --glb <新dir>/mixamo_character.glb --name <键> --note <预处理说明>`
  （note 进 clip.json source.note）。探针：`.scratch-verify/oriental_jitter_probe.py`、
  `quat_spike_compare.py`、`oriental_cut_detect.py`；旧 20s 拼贴版备份
  `.scratch-verify/orientalshow_clip_montage_backup.json`。
- **GPU 跑法**：`.venv-gpu`（system-site 借到全局 Python313 的 torch+cu132，CUDA True）+
  neolab `engine/scripts/harness/gpu_window.py --hold-down -- powershell -NoProfile -File <脚本>.ps1`
  （窗口期 unload Strata 腾整卡，会话必须静默；**ps1 必须 UTF-8 带 BOM**，否则 PS5.1 按 ANSI 读会把
  CJK 路径乱码 + 吞换行导致 `$env:M2MR_BIN` 失效；脚本里 `Write-Output` 返回值的函数日志用 `Write-Host`）。
  GPU 提取 1133 帧+手部只要 64s（CPU ~25 分钟）。
- **单位口径**：GLB 源按 character.js 同源 `unitComp = 1/髖骨世界缩放`（ybot 谱系 0.01→100；米制
  导出→1）；FBX 源仍按髖骨 rest 世界高度推（Mixamo FBX 各文件 cm/dm 不一）。两者都落到
  「局部位置单位/米」，跨源换算由 makeGlbClip 统一做。**「实测骨长比例定标」不可行（2026-12-31 实测
  否决）**：量同一解剖段（Hips→UpLeg/Neck）在源与目标上的世界长度比，量到的是两套骨架的**体型比例差**
  （ybot vs bodyMale ~10%），不是单位缩放——ybot 测得 ~1.1 而正确 unitComp=100（Armature scale 精确
  给出），覆盖会把 hips 烘成 ~94m。`clipBake.measureUnitCompByLengths` 仅作诊断导出、**不接入烘焙**
  （判据 tests/motionVideo.test.mjs）；单位缩放只能靠 Armature scale 节点（GLB）或髖高≈1m 假设（FBX）。
- **骨架边界同 FBX 烘焙**：canonical 目标 = bodyMale；soldier 被动画面板拦截（baked 条目带 baked 标）。
  m2mr GLB 骨骼名归一与 Mixamo 相同（`mixamorig:xxx` → `mixamorigXxx`）；缺 Hips 显式拒（非 Mixamo 骨架，
  不静默烘废 clip）。
- **共享烘焙库 `scripts/clipBake.mjs`**：polyfill / loadCanonicalTarget / loadGlbPack / loadFBXPack /
  pickMainAnimation / decimateKeyframes / compressClip / bakeSourceToClipJson / writeClipFile /
  updateMotionIndex —— 两个烘焙脚本都 import 它，**改烘焙口径只改这一处**；判据在
  `tests/motionVideo.test.mjs`（ybot.glb 烘进临时目录验全链路，不需 m2mr / host 构建）。
- **烘后质检 `scripts/clipQa.mjs`**（`npm run motion:qa`，motion:video 烘后默认跑、`--qa-off` 跳过）：
  FK 重放（loadCanonicalTarget 建层级、按 30fps 采轨道）查 NaN/炸骨(>60°/帧)/瞬移(Hips>0.5m/帧)
  —— hard fail 拒收不进 index；hip pop / foot skate warn 不阻断；腿抖动指标 info。**改烘焙口径
  （单位/重定向/压缩）同时想 QA 阈值**——阈值是初始值，全量存量标定；现存 6 条 m2mr 手部 clip
  有腕/前臂/足真实炸骨（108-177°/帧，重烘候选），2 条 Mixamo 快动作贴线（66-70°）。

## 素体 / 动画 rig 边界与角色切换（2026-12-28 踩过一轮）

- **rig 边界**：canonical clip（预烘 .clip.json）的目标 rig 是**男女素体 bodyMale/bodyFemale**，
  这两个互换一切照跑（clip / 站姿 / 换模型）。**ybot 同轴约定、canonical 片段正常可用**；
  **soldier 是另一套骨架**：root 与 Hips 之间带 -90° 俯仰的静态 `Character` 节点 + Hips/UpLeg
  等 7 根 bind 翻转（`.scratch-verify/probe-rest.mjs` 可复测），最小重定向路径把这些朝向差
  直接套上去（整身趴地）—— 动画面板在 soldier 上**拦截 canonical 挂载**并 toast 引导换男女素体；
  soldier 自带动画（若有）走 `makeGlbClip`，那条是准的。别把「soldier 上动作趴地」当重定向 bug 追。
- **soldier 已从可选素体移除**（2026-12-28，用户拍板）：`characterOptions()` 过滤掉 soldier
  （现由 `rigProfiles().selectable` 数据层决定；下拉 / 加角色 / hostCommands 校验同走此出口）；模型文件与 CHARACTERS 注册保留，老场景 cast
  引用 soldier 仍能加载。原因：root 与 Hips 之间带 -90° 静态 `Character` 节点 + 7 根 bind 翻转
  （`.scratch-verify/probe-rest.mjs` 可复测），最小重定向路径上 canonical 片段整身趴地；矩阵补偿
  路径在 soldier 单套实测正确但让 male/female 进路即回归坏（运行时 restQuats 快照与 bind 不一致）
  —— 已回退。将来真要支持：① 先修「switchCharacter 后点已选中的行不重挂、旧目标 prepared clip
  串进新角色」；② 每素体目视验证后才进白名单。动画面板仍拦截 soldier 挂 canonical（facade /
  agent 路径兜底）。
- **rigProfiles 数据层**（2026-12-31，Phase 5）：`lib/core/rigProfiles.js` 集中每套骨架的行为
  数据（`selectable` / `canonical.compatible·warn·note` / `idleClips` / `presetAxisFix` / `bindFlip`），
  六处特判改为读它且**行为不变**：`characterOptions`（soldier selectable=false）·
  `web/src/animation.ts` 多人铺人 + 单人挂载拦截（canonical.compatible=false）· `stage.js`
  baked 提示（canonical.warn/note）· `clipRegistry`（idleClips=false）· `poseController` 注释
  （presetAxisFix='apose'：soldier/ch38/ch07；修正仍由统一的 clampPoseLimits 执行，无逐 key 分支）·
  `motionClips` 注释（bindFlip）。`lib/stage.js` export rigProfile 供页面（`web/src/3d-pose-art.d.ts`
  已声明）。验证：build 两产物含新逻辑、老 `key==="soldier"` 分支消失；46 tests 过（含 4 条
  rigProfiles 数据测试）；导演台实测：素体下拉无 Soldier、ybot 挂 baked 成功、词表无 idle·ybot。
  注意 `createStage({ui:false})` 下 stage 层 toast 静默（AGENTS 同节），ybot 提示在导演台看不到——
  既有行为，非回归。`lib/ui/animationPanel.js` 里 soldier 只是 HTML 兜底，运行期被 `getOptions`
  （注册表口径）覆盖，实际下拉不含 soldier。
- **角色面板「素体」下拉 = 切当前角色的模型**（`switchCharacter`；非姿势模式换完自动套 stand，
  不套就停 T-pose）。旧行为只「记下来给下次加角色用」并不换模型，换角色只能加+减绕路。
  **成员卡行**常显（● = 当前；点卡 = `selectMember` 切当前成员）；加/减角色只在要多人时用。
- **没播放器的实例由 `activate()` 补**：addMember 新增实例的首次激活、removeMember 后重新激活、
  点场景中人像切换、批量套姿势 activate 过去 —— 这些腿都走 `activate()`；不补 player 的话
  clip 挂得上、播放头会走、骨骼不动。已有播放器的实例保持原 clips 与泳道绑定，不重建。
- **`createStage({ui:false})` 时 stage 内所有 `ui?.toast` 静默**：导演台页面用 ./ext 自己的
  toast（page.ts），stage 层「已切换素体 / 已添加素体」之类提示从来不显示。要让用户看见的
  新提示放页面层（animation.ts / page.ts），stage 里的 `ui?.toast` 只对 ui:true 消费方有效。
- **动作片段行是 div 不是 button**（`.ns-director-clip-row`；点行 = 选中 + 直接挂到当前角色，
  `▶`/`⏸` 是内嵌子按钮）：e2e / 脚本别用 `querySelectorAll('button')` 找片段，会点空。
- **动作片段来源/分类**（2026-12-29）：来源下拉有「全部 / 仅原语 / 仅素体动画 / 仅视频导入」；
  预烘 index 条目带 `via: "m2mr"` 时 runtime 行 source 为 `video`。`clipArgsFor` 要把 `video`
  当 GLB 片段挂，不能再走原语 `key`。Mixamo/视频里的舞蹈动作进
  「舞蹈」组，不混在「运动」；ybot / soldier 的 `idle` 不进面板。
- **多人视频动作自动铺人**（2026-12-29）：点同一视频产生的 `*_p1/*_p2/...` 任意一行，
  动画面板会按这组 `_p<i>` 数量 `setMembers(n)`，再逐个 `selectMember` 后挂对应片段；场上限 4 人。
  单条非 `_p` 动作仍只挂当前角色。多人分组要按「基础名 + 变体」认，手部版 key 是
  `*_p1_hands_glb`，不能只认 `*_p1_glb`。
- **多人布局侧车**（2026-12-29）：m2mr 多人提取会把每个 track 的源片 x/z 位置写进
  `run.json.people[].source_position` / `source_position_track` 和 skeleton npz 的
  `source_position` / `source_position_track`；`motion:video` 多人烘完落 `<base>.layout.json`
  到 `lib/public/motion/`，并把逐帧 x/z 加进 clip 的 Hips 位置轨道。页面自动铺人读这个侧车，
  按 `medianX` 左右顺序排人，`setMemberTransform` 只做原点归零，再 `fitMembers()` 取景；
  没有侧车的旧 clip 退回默认等距 1.5m。x 用 YOLO 框宽度换算（目标人体宽约 0.55m），z 用框高估深度。
## NatuPy 胸部惯性（2026-12-31 接入，lib/core/natupy.js + natupySway.js）

- **`lib/core/natupy.js` 是 NatuPy 的 JS 逐函数移植**（MIT，https://github.com/mino-minomushi/NatuPy）：
  SwayModel / Dynamics / History / Readout400Bra / driveFromPoses，输出 19 点位移（米，胸腔系 x=左 y=上 z=前）。
  与 Python 原版对称性对拍最大误差 ~1e-16（`tests/natupy.test.mjs` + `tests/fixtures/natupy_ref.json`）。
  系数数据只打包默认的 `400_none` 在 `lib/public/natupy/data.json.gz`（~120KB，gzip 由
  DecompressionStream 解；`PACKAGED_PRESETS`，其余 35 组从上游 data 重新合并即可）；
  **仅成年体型**（SwayModel 构造必须 `adult: true`，作者要求）。
- **运行时 `createNatupySway(char)`（natupySway.js）**：静止 T-pose 时找左胸最前顶点作 N3 落点
  （几何空间：直立、朝 +Z、x=左），按身高/1.70 定 size；每顶点到 19 个 rest 点的高斯权重
  （spread .022 / reach .05，左右各一套；bodyFemale 约 324 顶点、soft 体型 309 顶点）。每帧从
  Spine2 世界位姿在线估驱动（低通后差分比力/角速度/角加速度，大跳/传送判为断点重置），
  上臂方向算摆臂 arm；左右两个模型 step → 加权求和 → 乘胸腔旋转 B → 写顶点属性 `aNatupyDisp`
  （geometry-local 单位），在黏土与轮廓壳 shader 的 `skinning_vertex` 之后 `transformed += aNatupyDisp`。
  暂停时静止倾斜姿势会保留重力平衡位移（非零），变了才标脏重绘。
- **成年门禁**：`<key>.json` 体型侧车 params.gender ≤ 0.35 且 age ≥ 0.5 才自动启用（当前
  `bodyFemale`/`bodyCup*` 是 age 0.35 → 不自动启用；MPFB `soft` 预设 gender 0.1 / age 0.5 /
  cupsize 0.85 的内置基座 `bodyFemaleAdult`（原 `bodyMPFB-mw01vk6e` 改名入库）会自动启用）。
  其余素体要显式 `natupy.enable({ adult: true })`。
- **API**：`stage.natupy`（stageApi 与 `__poseDebug.natupy` 同一对象）：`status()` / `enable(opts?)`
  / `disable()` / `setOptions({ volume, condition, softness, damping })`（默认 400 / none / 1.25 / 1.0；
  volume ∈ 100..984.55，condition ∈ none/bra/sports/bikini，softness 1..2，damping .25..1）。
  `setOptions` 换 volume/condition 会重载系数并重算权重。dispose 挂在 removeMember / replaceMemberAt /
  switchCharacter；switchCharacter 在 holder.add(next.root) 后、套 stand 预设之前重取静止快照。
- **摆臂 arm 的矢状面角不能写 `atan2(z, -y)`**（2026-12-31 踩过，开合跳两侧不一致）：侧平举 /
  举过头顶时 `-y` 变负 → atan2 读成 ±180°，左右差爆到饱和 ±1，左胸和右胸被推成不同方向。
  用 `atan2(z, hypot(x, y))`：侧举 / 过头都读 0，只有前后摆臂才算角度；输入再加 30ms 低通。
- **N3 落点不能取「最前一个顶点」**（2026-12-31 踩过，看起来最大动的是内侧不是乳头）：
  素体胸部正前方是一片 z 差 ~1mm 的等高平台，`max-z` 单点会落在平台内侧边缘（x≈0.084），
  NatuPy 19 点网格整体内移 ~2cm → 内侧象限位移最大，真正乳头中心（x≈0.10-0.115）只动 ~52%。
  改为**平台质心**：与最前点水平距 ≤5cm、z 差 ≤4mm 的顶点平均（bodyFemaleAdult 得到
  `[0.1092, 1.1446, 0.1957]`），开合跳最大位移落在两乳头顶端，旧的内侧点掉到 ~51%。
- **顶点权重 spread 不能用上游示例的 0.022**（2026-12-31 踩过，尖端动作被抹平）：素体胸部顶点
  间距只有 ~1cm，spread 0.022 时 N3（乳头尖端）权重被 M3/B3/N2 分走，只剩 0.54（尖端位移
  只剩 NatuPy N3 值的 ~89%，看着像整块胸平移）。用 **spread 0.012 / reach 0.05**：尖端权重 ~0.97，
  其余按 NatuPy 19 点原值递减。
- **暂停 = 冻结当前形变**（2026-12-31）：`stage` 把 `isPlaying` 传给 `natupy.update(dt, playing)`；
  暂停时不再推进动力学（否则静止驱动会让位移衰减回原状，看着像暂停自动复位）。暂停期间改姿势
  导致胸腔位姿变化时清零重置（静态姿势不留上一帧的偏移）；继续播放从冻结状态接着算。
- **暂停拖播放头也有物理**（2026-12-31）：`seekGlobalTime` 暂停时会调 `scrubNatupy(targetTime)`——
  从 `targetTime - 1s` 起按 60fps 逐帧 `applyLanes(true)` + `syncScriptRoot` + `natupy.update`
  重放胸腔运动（重置模型/跟踪→重算位移；约 3–7ms/次），结果按时刻确定可重复；无 clip 泳道时只清零。
  `natupy.resetForScrub()` / `isActive()` 是这条路径的接口。
- **切换动作时不能抖**（2026-12-31）：`selectAnimation` / 解除接管 / 时间轴跨片段 `applyLanes` 重建绑定时
  调 `resetNatupyInst(inst)`（`resetForScrub` 清零模型+跟踪+顶点位移）；新动作从静止状态重新积累，
  不会把旧动作末态→新动作首帧的姿势瞬移当成加速度（实测切换后位移从 0 平滑爬升，无 3cm 突跳）。
  `natupySway` 连续性阈值也收紧到 `jump > 0.06 + 3*dt` / `ang > 0.2 + 3*dt`（真实开合跳峰值
  ~3–4cm/帧、1–2°/帧，仍留 2–3 倍余量），未显式通知的姿势跳变也会判为断点清零。
- **限制**：只支持朝 +Z 的 GLB 素体（程序化骨架 / 缺 Spine2 不支持）；source 贴图材质档未注入
  shader（黏土档与轮廓壳有效）；NatuPy 本身不支持举臂 / 躺卧 / 倒立，sports bra 结果不可靠。
