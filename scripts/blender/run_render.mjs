#!/usr/bin/env node
/**
 * run_render.mjs — node 侧 runner：把一个 glb 交给 Blender headless 出帧。
 *
 * 用法：node run_render.mjs --glb <scene.glb> --out <dir> [--frames N] [--engine E] [--blender <exe>]
 * host 的 /director/blender/render 路由与手动跑共用这一条；Blender 侧逻辑全在 render_scene.py。
 * Blender 路径：--blender > 环境变量 BLENDER_EXE > 默认安装位；都找不到就显式报错（不静默）。
 */
import { spawn } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(HERE, "render_scene.py");
const BLENDER_CANDIDATES = [
  process.env.BLENDER_EXE,
  "D:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe",
  "C:\\Program Files\\Blender Foundation\\Blender 5.2\\blender.exe",
  "blender",
];

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : dflt;
}

const glb = arg("glb", "");
const out = arg("out", path.join(process.cwd(), "blender_out"));
const frames = arg("frames", "1");
const fps = arg("fps", "24");
const engine = arg("engine", "WORKBENCH");
const look = arg("look", "");
const hdri = arg("hdri", "");
const blender = BLENDER_CANDIDATES.find((c) => c && (c === "blender" || existsSync(c)));
if (!glb || !existsSync(glb)) { console.error("run_render: glb missing:", glb); process.exit(1); }
if (!blender) { console.error("run_render: blender not found (set BLENDER_EXE or --blender)"); process.exit(1); }

const spawnArgs = ["-b", "-P", SCRIPT, "--", "--glb", glb, "--out", out, "--frames", String(frames), "--fps", String(fps), "--engine", engine];
if (look) spawnArgs.push("--look", look);
if (hdri) spawnArgs.push("--hdri", hdri);
const child = spawn(blender, spawnArgs, { stdio: "inherit" });
child.on("close", (code) => {
  if (code !== 0) { console.error("run_render: blender exit", code); process.exit(code || 1); }
  const pngs = existsSync(out) ? readdirSync(out).filter((f) => f.endsWith(".png")).sort() : [];
  console.log("RUN_RENDER_OK frames=" + pngs.length);
  for (const f of pngs) console.log("  " + path.join(out, f));
});