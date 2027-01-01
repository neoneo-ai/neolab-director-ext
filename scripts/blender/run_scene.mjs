#!/usr/bin/env node
/**
 * run_scene.mjs — node 侧 runner：把程序化建景脚本交给 Blender headless（建景 + 出预览帧 + 导 glb）。
 *
 * 用法：node run_scene.mjs --scene interior|stage|neon|camp|bedroom|classroom|living|meeting|ktv
 *                         |cafe|office|bar|street|roof|dance|bkdemo|bkscene
 *                         [--out dir] [--engine E] [--samples N]
 *                          [--resx W] [--resy H] [--blender exe] [--frames N] [--fps F] [--device auto|cpu|gpu]
 * 产物落 --out（默认 scenes/out/）：<scene>.png + <scene>.glb；
 * 给 --frames N（>1）则另出 <scene>.mp4 逐帧动画 + 两张海报帧 <scene>_a/_b.png。
 * --device：auto（默认）OPTIX→CUDA→HIP→METAL→ONEAPI 逐个试，全没有回 CPU；gpu 强制 GPU；cpu 强制 CPU。
 * 导演台「布景」面板伺服的就是这份 glb（host listScenes 扫数据根与扩展目录两处）。
 * Blender 路径：--blender > 环境变量 BLENDER_EXE > 标准安装位枚举（Program Files 下
 * Blender Foundation 各版本，不写死盘符）> PATH 上的 blender；找不到显式报错（不静默）。
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCENES = {
  interior: "build_interior.py",
  stage: "build_stage.py",
  neon: "build_neon.py",
  camp: "build_camp.py",
  bedroom: "build_bedroom.py",
  classroom: "build_classroom.py",
  living: "build_living.py",
  meeting: "build_meeting.py",
  ktv: "build_ktv.py",
  cafe: "build_cafe.py",
  office: "build_office.py",
  bar: "build_bar.py",
  street: "build_street.py",
  roof: "build_roof.py",
  dance: "build_dance.py",
  bkdemo: "build_bkdemo.py",
  bkscene: "build_bkscene.py",
};
/** Blender 发现：--blender > 环境变量 BLENDER_EXE > 标准安装位枚举（Program Files 下
 *  Blender Foundation 的全部版本目录，不写死盘符/版本——每台机器安装位置不同）> PATH。 */
function blenderCandidates() {
  const out = [arg("blender", ""), process.env.BLENDER_EXE];
  if (process.platform === "win32") {
    for (const root of [process.env.ProgramFiles, process.env["ProgramFiles(x86)"]]) {
      if (!root) continue;
      const base = path.join(root, "Blender Foundation");
      let versions = [];
      try { versions = readdirSync(base); } catch { continue; }
      for (const v of versions) {
        const exe = path.join(base, v, "blender.exe");
        if (existsSync(exe)) out.push(exe);
      }
    }
  }
  out.push("blender");
  return out.filter(Boolean);
}

function arg(name, dflt) {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : dflt;
}

const scene = arg("scene", "");
const specArg = arg("spec", "");
let script;
if (specArg) {
  // 声明式建景：脚本固定 build_spec.py，--spec 指向 <name>.spec.json（名字即产物名）。
  script = path.join(HERE, "scenes", "build_spec.py");
} else {
  if (!SCENES[scene]) {
    console.error(`run_scene: --scene 或 --spec 给一个（scene 须是 ${Object.keys(SCENES).join(" / ")}）`);
    process.exit(1);
  }
  script = path.join(HERE, "scenes", SCENES[scene]);
}
const out = path.resolve(arg("out", path.join(HERE, "scenes", "out")));
const blender = blenderCandidates().find((c) => c && (c === "blender" || existsSync(c)));
if (!blender) { console.error("run_scene: blender not found (set BLENDER_EXE or --blender)"); process.exit(1); }
mkdirSync(out, { recursive: true });

const spawnArgs = [
  "-b", "-P", script, "--",
  "--out", out,
  "--engine", arg("engine", "CYCLES"),
  "--samples", arg("samples", "48"),
  "--resx", arg("resx", "1280"),
  "--resy", arg("resy", "720"),
  "--frames", arg("frames", "0"),
  "--fps", arg("fps", "12"),
  "--device", arg("device", "auto"),
];
if (specArg) spawnArgs.push("--spec", path.resolve(specArg));
const child = spawn(blender, spawnArgs, { stdio: "inherit" });
/* spawn 失败（如 PATH 上的 blender 实际不存在）是 error 事件，不挂监听会炸未处理异常——
   显式报错并指路（与「找不到 blender」同一口径，不静默）。 */
child.on("error", (err) => {
  console.error(`run_scene: 无法启动 Blender（${blender}）：${err.message}；设 BLENDER_EXE 或用 --blender 指定路径`);
  process.exit(1);
});
child.on("close", (code) => {
  if (code !== 0) { console.error("run_scene: blender exit", code); process.exit(code || 1); }
  // blender 对 -P 脚本里的 Python 异常也可能退 0：产物不在就显式失败，不静默。
  const name = specArg ? path.basename(specArg, ".json") : scene;
  const missing = [path.join(out, name + ".glb")].filter((f) => !existsSync(f));
  if (missing.length) { console.error("run_scene: 产物缺失", missing.join(", ")); process.exit(1); }
  console.log("RUN_SCENE_OK", name, out);
});