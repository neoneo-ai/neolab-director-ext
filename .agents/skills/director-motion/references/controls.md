# Director motion controls

All actions below are `director_stage` actions (`{ action, args }`). Read actions are write-gate exempt.

## Discovery

| Action | Args | Returns |
| --- | --- | --- |
| `actions` | — | full action list (hostCommands + PAGE_ACTIONS) |
| `meta/list` | — | models, presets, props, looks, formats |
| `motion/list` | — | merged vocab + script constants (cameras, easings, fps, maxBeats…) |
| `motion/find` | `q`, `group`, `source`, `limit` (default 16, max 100) | `total`, `matched`, `truncated`, `entries` |
| `motion/describe` | `key` | `kind`, `mountArgs`, `params`, `multi`, `note` |
| `motion/check` | — | current clip bound / lane / muted / duration + warnings; explicit error when nothing is mounted |

## Dispatch

| Kind (`describe.kind`) | Mount | Parameters |
| --- | --- | --- |
| `primitive` | `motion/clip` `{ key, seconds?, speed?, amp?, loop? }` | `speed` 0.25–3, `amp` 0–1; default duration = whole cycle or 2 s |
| `baked` / `baked-video` | `motion/clip` with `describe.mountArgs` (`source: { kind: "glb", character, key }`) | no duration override; `loop` defaults from `cyclical` |
| `glb-native` | same as baked | same |
| multi `_p<i>` | single mount only one member; whole group needs per-member mounting + layout | max 4 members |
| multi-beat | `timeline/script` `{ script: { beats }, name }` | beats ≤ 12, ≤ 6 s total; unrecognized beats come back in `dropped` |
| static pose | `preset/apply` `{ key }` or `pose/apply` `{ id }` (from `pose/list`) | current member only |

## Script beats

Beat fields (see `lib/timeline/scriptAnim.js` `normalizeScript`): `action`, `source` (`{ kind: 'motion'|'preset'|'file', key }`), `seconds` (0.2–6, clamped), `speed` (0.25–3), `amp` (0–1), `facing` (−180–180), `easing`, `camera` (`static` / `orbitLeft` / `orbitRight` / `dollyIn` / `dollyOut`), `move` (`{ to: [x, z], facing? }`, clamped to 30 m), `modify`, `prop`, `blend`.

Do not write bone quaternions or coordinates beyond `move` / camera enums. Unrecognized sources are dropped with a reason — report them, do not guess a substitute.

## Check

After any mount: `motion/check` (read-only) + `playback/state`; then `director_screenshot` at normal speed. Baked clips additionally pass offline `npm run motion:qa` (hard fail = explosion / teleport / NaN). A green `motion/check` alone does not prove visual correctness. `motion:qa` warns (slide / dip / pop / fingers / follow) are triage only — dance and martial-arts clips legitimately move low ankles horizontally and bend fast, so warns are never a reject basis; only hard fails reject.
