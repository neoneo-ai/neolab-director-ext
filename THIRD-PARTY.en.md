# THIRD-PARTY.en.md — Third-party notices for distributed assets

English | [中文](THIRD-PARTY.md)

This extension (neolab-director-ext) is a single plugin codebase: the 3d-pose-art pose editor
library is inlined into `lib/`, body/prop assets into `lib/public/`, and the shipped pose library
into `pose-lib/`. Third-party sources distributed with the package:

- **three.js (MIT)** — the 3D rendering runtime. The library (`lib/`) imports three itself,
  resolved from this repository's node_modules; it is inlined separately into two bundles:
  `web/page.js` (director page) and `web/stage.js` (canvas pose node stage bundle). When both
  load, two three.js instances exist (independent stages sharing no state; functionality is
  unaffected — three prints one "multiple instances" console warning, a known cost).
- **CC0 standard bodies / built-in props** — `lib/public/models/` (bodyMale/bodyFemale etc. GLBs
  + props), served by the host under `/director-models/`. Per-file sources and licenses are
  registered in `lib/public/models/ATTRIBUTION.md`.
- **MakeHuman Community pose packs (mixed CC0 / CC-BY)** — `pose-lib/` (100 shipped poses +
  thumbnails); per-entry licenses are written in each scene file's `meta.source`, summarized in
  `pose-lib/ATTRIBUTION.md`.
- **NatuPy (MIT)** — reference and coefficient data for the JS port of chest-inertia physics;
  see `lib/public/natupy/LICENSE`.
- **The 3d-pose-art library itself** — formerly a standalone repository (demo → library), now
  inlined as this repository's `lib/` (first-party code here, MIT lineage from the original
  repository). No longer consumed as a git dependency / sibling repository.

Personal pose data (`<data root>/pose/scenes/`, merged pose library `<data root>/pose/lib/`) is
not distributed with the package; it is read/written at runtime.