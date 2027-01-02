---
name: director-motion
description: Use the director stage's existing motions through discovery-first agent control: find/describe before mounting, mount, then check. Do not import or generate new motion libraries; reuse primitives, baked clips, GLB-native clips and pose presets already in the repo. 适用于导演台动作检索、挂载与校验，不引入外部动作库。
---

# Director Motion (agent control)

Borrowed only the control pattern from Ajian Motion (discovery → dispatch → check), not its motions. This repo already has many actions: primitives (`lib/motion/primitives.js`), baked `.clip.json` + `lib/public/motion/index.json`, GLB-native clips, pose presets and library poses.

## Entry

- Agent tools live in `host/src/tools.ts`. Live stage actions go through `director_stage` (`action` + `args`); the page must be open (`director_page_unavailable` is explicit, not a wait).
- Read actions (`motion/find`, `motion/describe`, `motion/check`, `meta/list`, `motion/list`, …) are exempt from the write gate; writes need `agent_writes === true`.
- First call `director_stage` with `action: "actions"` and `action: "meta/list"` to get the real vocabulary. Never guess keys.

## Workflow

1. Read `references/controls.md` for the relevant dispatch row and ranges.
2. `motion/find` with `q` / `group` / `source` (default 16, max 100; `truncated` means narrow `q` or raise `limit`). Then `motion/describe` on the chosen key to learn `kind`, `mountArgs`, params and notes.
3. Dispatch by kind (see controls):
   - `primitive`: parametric — `motion/clip` with `seconds` / `speed` / `amp` / `loop`.
   - `baked` / `baked-video` / `glb-native`: stored tracks — `motion/clip` with `describe`'s `mountArgs` only; do not invent durations.
   - Multi-person `_p<i>`: single mount moves only the current member; whole-group layout is a panel concern (max 4, layout sidecar), not a single `motion/clip`.
   - Multi-beat intent: `timeline/script` with `beats`; report `dropped` / `clamped` verbatim, do not pass off a similar template as the requested action.
4. After mounting, run `motion/check` and `playback/state`. Inspect at normal speed (screenshot via `director_screenshot`) — numeric pass ≠ visually correct (see AGENTS.md verification discipline).
5. Save with a fresh label / new output name. Do not overwrite an existing shot silently.

## Character boundary

- Canonical baked clips target `bodyMale` / `bodyFemale` (interchangeable). `ybot` mounts, `soldier` is blocked (different skeleton, prone). See `lib/core/rigProfiles.js` — do not sprinkle key checks.
- Do not create substitute characters, do not accept licenses for anyone else, and do not import Ajian Motion's 200 presets. Existing actions only.

## Reporting

State which path was used (primitive / stored track / script beats / pose preset), which checks actually ran (`motion/check`, screenshot), and any approximation (e.g. a stored track standing in for a requested gesture). If no controller exists for a request, flag the missing constraint instead of faking it.
