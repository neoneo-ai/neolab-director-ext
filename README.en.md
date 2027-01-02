# neolab-director-ext — 3D Director Stage Extension (canvas rendering + canvas pose node)

English | [中文](README.md)

![Director stage: three-person dance (animated)](docs/img/hero.gif)

**Start here** · Paste this into your AI coding agent:

```text
Set up neolab-director-ext from https://github.com/neoneo-ai/neolab-director-ext
or use my local clone. Read AGENTS.md and .agents/skills/director-motion/SKILL.md.
Install into <data>/plugins/director, run npm run build, then reload the extension.
Find the three-person dance clip (motion/find), mount it (motion/clip), check it
(motion/check), then export a preview video. I handle character licenses myself.
```

## Start with a movement

Open the director stage, pick a clip in the Animation panel to mount it on the current
character, then scrub the timeline to inspect the detail:

| Try | What to look for |
| --- | --- |
| **Twist dance (loop)** | Front view for the dance steps, side view for arm/leg counter-swing |
| **Jumping jacks** | Arms and legs opening/closing together, landing pose |
| **Side kick** | Kicking leg, center of mass, toe direction |
| **Walk (loop)** | Planted foot stays put — root speed is calibrated to stride length |

## Make your own with an agent

The agent never writes bone values directly — it runs `motion/find` to search,
`motion/describe` to inspect a clip (primitive / baked / GLB-native / video-imported,
multi-person `_p<i>`, mount arguments), then `motion/clip` to mount and
`motion/check` to verify binding and duration. See
[`.agents/skills/director-motion/SKILL.md`](.agents/skills/director-motion/SKILL.md);
multi-beat intents go through `timeline/script` (≤ 12 beats, ≤ 6 s total, dropped
beats reported honestly). The discover → mount → check flow borrows
[Ajian-Motion](https://github.com/Ajian-Motion/ajian-motion)'s agent-control ideas —
the flow only, not its motion library; this repo already has 74 clips.

## Work from the command line

```sh
npm run motion:bake    # FBX → pre-baked .clip.json + motion/index.json (incremental)
npm run motion:video -- --video <mp4>   # video → m2mr → canonical .clip.json (≤15s, ≤700KB)
npm run motion:qa     # clipQa: hard fails reject; slide/dip/pop/fingers/follow warn only
npm run build && npm run typecheck && npm test
```

`motion:qa` warnings are triage hints, not rejection reasons — dance and combat
kicks, jumps and spins legitimately hit low feet and sharp bends. Only hard fails
(NaN / explosion >60°/frame / teleport >0.5 m/frame) reject.

## What it does

- **Stage a scene**: 69 poses, 18 sets (seat anchors auto-seat members), props,
  camera, HDRI.
- **Mount motions**: 74 entries in the motion vocabulary (67 pre-baked clips + primitives / body animations);
  multi-person video clips auto-place members by `medianX`.
- **Generate animation**: LLM writes beat scripts → deterministic local expansion
  into keyframes, with root motion calibrated to stride (no foot sliding).
- **Export**: screenshots into the asset library; frame-exact offscreen multi-pass
  video (shaded / depth / silhouette / skeleton), current camera + brightness
  calibration (grey walls, not all black).
- **Check**: the `motion:qa` gate plus `motion/check` mount verification;
  numeric probes and screenshots complement each other.

**Where we're going**: smoother clip transitions, better occluded-hand quality,
and tighter gait / root-motion alignment. A reproducible small example is most
useful — see [Contributing](CONTRIBUTING.en.md).

An extension plugin for the [neoneo-ai/neolab](https://github.com/neoneo-ai/neolab) project — a
drop-in extension for its Neo Studio client (`<data>/plugins/director/`). A **single plugin
codebase** carries all 3D posing capabilities:

- **3D Director Stage page**: canvas-rendered 3D stage (camera / multi-character staging / props /
  default sets / pose panel / storyboard animation / Blender frame rendering) + screenshot export
  into the asset library `gallery/Director/`.
- **Canvas pose node (`pose-3d`)**: a 3D stage inside the canvas — the node itself is the pose
  editor, replacing the old standalone "3D Pose" page.
- **Canvas reference node**: director-stage reference (read-only card; rendered images land in the
  asset library — the canvas holds results, not tasks).

The UI is Chinese-first; the screenshots below show the Chinese interface.

## Documentation

The detailed docs are split under `docs/` (Chinese-first):

| Doc | Contents |
| --- | --- |
| [Quick start](docs/START.md) | Install, first clip, build & test |
| [Keyboard](docs/KEYBOARD.md) | WASD camera movement, timeline & pose shortcuts, drag gestures |
| [Agent control](docs/AGENT.md) | find → describe → clip → check, tools and command bridge |
| [Motions](docs/MOTIONS.md) | 74 clips, CLI, rig boundaries |
| [Check & verification](docs/CHECK.md) | clipQa rules, screenshot discipline, gait & brightness calibration |
| [Reference](docs/REFERENCE.md) | Route contract, layout, license |

## 3D Director Stage page

The pose panel ships a 69-entry pose library (category search, manual quality flags); multi-person
staging goes up to 4, and multi-person video clips auto-place members by seat anchors / median x.

| Pose library: categorized cards, manual quality flags | Pose diversity: four body types × four poses |
| --- | --- |
| ![Pose library](docs/img/pose-library.jpg) | ![Pose diversity](docs/img/poses-diverse.jpg) |

## Animation clips

74 entries in the motion vocabulary (locomotion / gestures / head / sitting / dance / sports / combat / archery),
filterable by source (primitive / body animation / video-imported); LLM text-to-animation with
auto-mount.

![Animation diversity: four body types × four clips (side kick / jumping jacks / twist dance / wave)](docs/img/animations-diverse.jpg)

Solo close-ups (side kick / breakdancing / MMA kick / archery recoil):

![Animation close-up grid](docs/img/animations-grid.jpg)

## Sets & props

18 factory sets; seat-anchored sets auto-seat members on scene change; Blender scene building /
frame rendering runs on the host leg (`director_scene_build` spawns Blender — the director page
does not need to be open).

| Set example: camp (low-poly night campsite) | Set example: cafe with seat-anchor auto-seating |
| --- | --- |
| ![Set camp](docs/img/scene-camp.jpg) | ![Set cafe](docs/img/scene-cafe.jpg) |

## Canvas nodes

The "3D pose" node caches its stage by node id so poses survive canvas rebuilds; the "director
reference" node feeds stage frames to image/video generation nodes as reference, first or last
frame.

![Canvas "3D pose" node](docs/img/canvas-pose-node.jpg)

## Installation

1. Copy the **contents** of this repository into (or clone it to) `<data>/plugins/director/`
   — the directory name must equal the manifest `id` (`director`). The repository directory itself
   is called `neolab-director-ext`; rename it to `director` when installing.
2. First-time installs need build outputs (`host/*.js`, `web/page.js`, `web/stage.js` are committed
   with the repository, so this step can be skipped):
   ```
   npm install
   npm run build
   ```
3. Activate: `POST /studio/ext/reload` (or restart the host). A "3D Director Stage" card then
   appears in the creation section, and "Director Reference" / "3D Pose" nodes appear under the
   canvas "Add node" menu.

## Trust model

Extension code runs inside the host process (in-process), same tier as ComfyUI custom nodes:
**you trust whatever you install**. Only install sources you trust; this extension only reads its
own directory, writes `<data>/director/`, `<data>/pose/` and `gallery/Director/`, and
opens no extra ports.

## Route contract

- `GET /director/status` — `{ installed, caps, export_dir, hint }`
- `POST /director/export-screenshot` — `{ data: dataURL, name? }` → `{ success, filename, id }`
- `GET /director/shots` · `POST /director/shots/save|load|delete` — shot archives
- `GET /director/hdri` · `GET /director/hdri/file` · `POST /director/blender/render`
- `GET /director/agent/poll` · `POST /director/agent/result` — agent command bridge (the page
  polls to pick up commands; polling doubles as heartbeat; results are posted back. See the next
  section for the tool side)
- Fallback `/director-models/*` — inlined `lib/public/` (body / prop assets, used as stage
  `assetBase`)
- Fallback `/pose-lib/*` — `<data>/pose/lib` (merged pose library, read-only; read by the
  director pose panel and the canvas pose node)
- Error shape: `{ success: false, code, error }`

## Agent tools (manifest.tools → host/tools.js)

Six tools: `director_scene_list` (read-only) / `director_scene_save` / `director_scene_load` /
`director_screenshot` / `director_stage` / `director_scene_build` (the latter five are gated by
`agent_writes`; read-only actions of director_stage are exempt; director_scene_build runs on the
host leg spawning Blender — the director page does not need to be open).
The 3D stage lives in the browser page while the tools live in the host process — between them is
a command bridge: tools enqueue via `requestPage`, the page (`web/src/agent-bridge.ts`) polls
every 700ms to pick up and execute commands, and POSTs results back. Page not open = explicit
rejection `director_page_unavailable`; timeout / execution failure each have explicit codes
(`director_page_timeout` / `director_page_action_failed`) — no silent waiting. Error codes are
verbatim-identical to the routes; the host loader normalizes extension-thrown errors into
AgentToolError (codes recorded verbatim, same audit surface).

`director_stage` is a universal remote control for the live scene: actions = the page's action
vocabulary — the library command channel (`hostCommands` HOST_ACTIONS: cast / pose presets / props
/ appearance / script animation / playback) + page-level actions (page.ts PAGE_ACTIONS:
`pose/list` pose-library search (q / group / gender; results are capped — 16 by default, limit at
100, `truncated` reported honestly rather than silently cut; category vocabulary only with
withCategories) + `pose/apply` to apply a library entry, `member/list` / `member/move` for
positioning, `camera/frame|pose|fov|read` for camera, `hdri/set`, `materials/set`,
`subjects/visible`, `actions` for full self-description). The vocabulary is self-described by the
page (`action="actions"` for the full list, `action="meta/list"` for body / pose / prop /
appearance keys); the host does not replicate it — same discipline as "vocabulary lives in the
library, exposed through its exports".
The workflow script = the `director_craft` skill shipped with studio (scene-staging chain:
member/add → pose/list + pose/apply → member/move → prop/add → camera/frame →
director_screenshot).

## Build & test

```
npm install
npm run build        # tsc host (host/src → host/) + vite page (web/src/page.ts → web/page.js+css)
                     #   + vite stage (lib/stage.js → web/stage.js, canvas pose node stage bundle)
npm run typecheck    # tsc --noEmit: host strict + web strict
npm run test:prepare # tsc host + tsc web/src → .test-build/
npm test             # node --test (host.test.mjs runs route assertions with a fake api)
```

## Development: editing the inlined library

The library lives in `lib/` (no longer a git dependency / sibling repository). After editing
`lib/`, run `npm run build` for changes to take effect:

```
npm run watch        # vite build --watch (director page); rebuild after editing lib/ or the page
npm run build        # or once manually (page + stage bundles)
```

- **Each of the two bundles inlines its own three.js copy**: the director page uses
  `web/page.js`, the canvas pose node uses `web/stage.js` (`canvas/nodes.js` is plain JS,
  build-free, dynamically importing `web/stage.js` at runtime to get `createStage`). When both
  load, two three.js instances exist — independent stages sharing no state, functionality
  unaffected (three prints one console warning; a known cost).
- **The canvas pose node survives canvas rebuilds**: the canvas `renderNodes` rebuilds all node
  elements each round; stages are cached by node id and containers reused as-is (poses are kept,
  WebGL is not re-created); after node deletion the container detaches from the document and is
  disposed in a microtask.
- **Pose library**: the shipped library is inlined in `pose-lib/`; sync it into
  `<data>/pose/lib` with `scripts/sync_pose_lib.ps1 -DataRoot <data>`; the host serves
  `/pose-lib/` from the data root. The pose library is read-only at runtime; "Save as pose" writes
  to `pose/scenes/`.
- **When adding public keys to the library**: in `stage.js`, `__poseDebug` (debug hooks) and
  `stageApi` (public exports) have similar shapes — don't anchor edits on indentation alone;
  include `stageApi`-unique context in your anchor.

## Known limitations

- **Body / animation rig boundaries**: canonical motion clips (pre-baked `.clip.json`) target the
  male/female bodies (bodyMale/bodyFemale); ybot shares the axis convention and can mount them
  (possibly inaccurately); soldier uses a different skeleton and the animation panel blocks
  canonical mounting (see `lib/core/rigProfiles.js`).
- **Motion extraction from video (`npm run motion:video`) depends on an external toolchain**:
  [Motion2MixamoRig](https://github.com/MaxLiu22/Motion2MixamoRig) (Python + GVHMR/SMPL-X weights,
  none of which are committed); outputs are derived skeleton-track data (`.clip.json`) — only the
  skeleton tracks ship with the repository, not source videos / weights / SMPL-X models. Source
  video provenance is kept in a local gitignored ledger (`motion-sources.local.json`) on the
  machine that produced the clips.
- **Photo → body / web prop import** requires a local generation service (Python + torch + SMPL
  etc.); the toolchain is not distributed with this repository. When the service endpoint is
  missing, the panels disable themselves with an explanation; registered entries and all other
  features are unaffected.
- **Mixamo / SMPL derived assets are not committed**: Mixamo assets are licensed for personal use
  only; the corresponding body GLBs and original FBX files do not ship with the repository (see
  `lib/public/models/ATTRIBUTION.md`).
- **NatuPy chest inertia** only supports +Z-facing GLB bodies and adult body types (gated by
  sidecar params); procedural skeletons are not supported.
- **Blender frame rendering / scene building** (`director_scene_build`, set baking) requires
  local Blender ≥4.2 (discovery order: `--blender` > `BLENDER_EXE` env var > standard install
  locations > PATH; set `BLENDER_EXE` for non-default drives).

## License

Code is released under [Apache-2.0](LICENSE). Third-party resources distributed with the package
(three.js, body / prop models, pose library, NatuPy port) carry their respective upstream licenses
— see [THIRD-PARTY.en.md](THIRD-PARTY.en.md), `lib/public/models/ATTRIBUTION.md` and
`pose-lib/ATTRIBUTION.md`.

Community: [Code of Conduct](CODE_OF_CONDUCT.en.md) · [Security policy](SECURITY.md) ·
[Contributing guide](CONTRIBUTING.en.md).

## Directory layout

```
manifest.json               # id=director, api=1, host=host/index.js, tools=host/tools.js, page=web/page.js, canvas=canvas/nodes.js
host/src/*.ts              # index.ts (routes + fallbacks), director.ts (core), director-consts.ts,
                           # agent.ts (agent command bridge), tools.ts (agent tools),
                           # poselib.ts (pose library serving), models.ts (body model serving), contract.ts (vendored)
lib/                       # stage.js + core/pose/timeline/animation/motion/export/ui
                           #   + lib/public/ (body / prop assets)
pose-lib/                  # shipped pose library (sync source; scripts/sync_pose_lib.ps1 populates the data root)
web/src/*.ts               # director page modules: page/chrome/widgets/context/pose/props/camera/shots/anim/agent-bridge + i18n-ext + ext
web/stage.js               # standalone stage bundle (lib/stage.js → here; dynamically imported by the canvas pose node)
canvas/nodes.js            # canvas node registration: director reference + 3D pose (plain JS, build-free)
vite.config.ts             # director page build (page.ts → page.js)
vite.stage.config.ts       # stage bundle build (lib/stage.js → stage.js)
scripts/sync_pose_lib.ps1  # pose library sync (pose-lib/ → <data>/pose/lib)
docs/img/                  # documentation screenshots and GIF
ext-api.d.ts               # window.__NEO_EXT__ injection surface types (vendored)
tests/host.test.mjs        # node:test assertions (routes with a fake api)
```
