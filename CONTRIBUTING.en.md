# Contributing Guide

English | [中文](CONTRIBUTING.md)

Thanks for your interest in neolab-director-ext. Before contributing, please read this file and
`AGENTS.md` (development conventions / pitfalls log; Chinese is the source of truth, with an
English TL;DR at the top).

## Reporting issues

- Report bugs via GitHub Issues: include reproduction steps, expected vs. actual behavior, and
  your environment (host version / Node version / OS).
- For 3D stage issues, attach a screenshot or screen recording when possible. For "I changed it
  but nothing happened" reports, first work through the reload pitfalls in `AGENTS.md` (were the
  build outputs refreshed; did the page actually reload).

## Submitting a PR

1. **Open an issue first** for larger changes (new capabilities / route contract changes / library
   export shape changes) to avoid directional rework.
2. Branch from `master`; naming is free but `feat/...` / `fix/...` prefixes are suggested.
3. Follow the repository commit style: `type(scope): summary` (e.g. `feat(motion): ...`,
   `fix(host): ...`).
4. **Changes must pass the three gates** (below); open the PR only when all are green.
5. For changes touching `lib/` (the inlined library), remember both bundles `web/page.js` and
   `web/stage.js` must be rebuilt; build outputs are committed with the repository, so the PR
   must include the rebuilt artifacts.

## The three local development gates

```
npm install
npm run typecheck    # tsc --noEmit: host strict + web strict
npm run test:prepare # tsc host + tsc web/src → .test-build/
npm test             # node --test (host route assertions + library unit tests)
npm run build        # rebuild outputs (host/*.js + web/page.js + web/stage.js)
```

- `tests/host.test.mjs` runs host route assertions with a fake api; library-side unit tests live
  in `tests/*.test.mjs`.
- When changing baking semantics (units / retargeting / compression), also review the QA
  thresholds in `scripts/clipQa.mjs`.

## Code conventions

- **Comments explain "why"**, not what the code says; log pitfalls you hit in the corresponding
  section of `AGENTS.md`.
- Host route / agent tool error codes are verbatim-identical across surfaces
  (`{ success: false, code, error }`); no silent waiting, no swallowed errors.
- When adding keys to the library export shapes (`stageApi` / `__poseDebug`), anchors must carry
  unique context (see README "When adding public keys to the library").
- Vocabulary lives in the library and is exposed through its exports; the host does not replicate
  it (the `director_stage` action vocabulary is self-described by the page).

## Assets and licensing

- Before adding body / prop / pose / animation assets, **first confirm the upstream license allows
  redistribution with the repository**, and register them in the corresponding `ATTRIBUTION.md`
  (`lib/public/models/`, `pose-lib/`).
- Mixamo / SMPL derived assets and local imports of unknown provenance are **not committed**
  (licenses are personal-use only).
- Intermediate artifacts of video motion extraction land in `.scratch-m2mr/` (gitignored) and are
  not committed. Source-video provenance for video-derived clips lives in the local gitignored
  ledger `motion-sources.local.json` (never committed — it contains personal paths).

## License

By contributing, you agree that your contributions are released under
[Apache-2.0](LICENSE).