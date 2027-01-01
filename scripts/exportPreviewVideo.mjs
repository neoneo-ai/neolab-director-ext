#!/usr/bin/env node
/**
 * exportPreviewVideo.mjs — 导演台验收 / 参考视频批处理 CLI。
 *
 * 用 Playwright 打开导演台页，（可选）挂一条原语 clip，调
 * stage.exportPreviewVideo 逐帧离屏渲多通道 mp4（黏土/深度/剪影/骨架），
 * 落盘到 --out。与页内「导出视频」按钮同一条渲染+编码口径，可复现、可批量。
 *
 * 依赖：playwright（`npm i -D playwright && npx playwright install chromium`）。
 * studio 须在跑（STUDIO_HOST 可覆盖，默认 http://127.0.0.1:8765）。
 *
 * 用法：
 *   node scripts/exportPreviewVideo.mjs --out .scratch-verify --clip walk --duration 2
 *   node scripts/exportPreviewVideo.mjs --clip walk --passes shaded,depth --size 768 --fps 30
 *   node scripts/exportPreviewVideo.mjs            # 用场上现状 + 时间轴时长
 */
import { mkdirSync, writeFileSync } from "node:fs";

const STUDIO = process.env.STUDIO_HOST || "http://127.0.0.1:8765";

function arg(name, def) {
  const i = process.argv.indexOf("--" + name);
  if (i < 0) return def;
  const v = process.argv[i + 1];
  return v === undefined || v.startsWith("--") ? true : v;
}

const outDir = String(arg("out", ".scratch-verify"));
const clip = arg("clip", null);
const passes = String(arg("passes", "shaded")).split(",").filter(Boolean);
const fps = Number(arg("fps", 30));
const size = Number(arg("size", 768));
const view = String(arg("view", "front"));
const durArg = arg("duration", null);
const duration = durArg && durArg !== true ? Number(durArg) : null;

let chromium;
try {
  ({ chromium } = await import("playwright"));
} catch {
  console.error("缺少 playwright：先 `npm i -D playwright && npx playwright install chromium`");
  process.exit(1);
}

const browser = await chromium.launch();
try {
  const page = await browser.newPage();
  await page.goto(`${STUDIO}/#/director`);
  await page.waitForFunction(() => !!window.__DIRECTOR_STAGE__ && typeof window.__DIRECTOR_STAGE__.exportPreviewVideo === "function", null, {
    timeout: 60000,
  });

  if (clip && clip !== true) {
    await page.evaluate((k) => window.__DIRECTOR_STAGE__.addMotionClip({ key: k }), clip);
  }

  const result = await page.evaluate(
    async (opts) => {
      const s = window.__DIRECTOR_STAGE__;
      const res = await s.exportPreviewVideo({
        passes: opts.passes,
        fps: opts.fps,
        size: opts.size,
        view: opts.view,
        duration: opts.duration ?? (s.playback ? s.playback().duration || undefined : undefined),
      });
      const out = { backend: res.backend };
      for (const k of Object.keys(res)) {
        if (k === "backend") continue;
        const buf = new Uint8Array(await res[k].blob.arrayBuffer());
        let bin = "";
        for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
        out[k] = { ext: res[k].ext, mime: res[k].mime, b64: btoa(bin) };
      }
      return out;
    },
    { passes, fps, size, view, duration },
  );

  mkdirSync(outDir, { recursive: true });
  let saved = 0;
  for (const k of Object.keys(result)) {
    if (k === "backend") continue;
    const p = `${outDir}/director-preview-${k}.${result[k].ext}`;
    writeFileSync(p, Buffer.from(result[k].b64, "base64"));
    console.log(`saved ${p}`);
    saved++;
  }
  console.log(`backend=${result.backend} passes=${saved}`);
} finally {
  await browser.close();
}