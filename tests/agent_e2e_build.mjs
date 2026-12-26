/**
 * agent_e2e_build.mjs — 端对端跑 agent 工具链：一句话 → spec → director_scene_build。
 *
 * 和 host.test.mjs 同一个入口：import host/tools.js 的工具表，svc 缝喂写闸开的 config，
 * bindEnv 喂真扩展目录（dir = 仓库根，runner 与场景库都在里面）。跑的是 studio agent
 * 调工具时同一条 run()，不是另写的近似路径。
 *
 * 用法：node tests/agent_e2e_build.mjs
 * 产物：<扩展>/scripts/blender/scenes/out/snow_stop.{glb,png,spec.json}
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { bindEnv } from '../host/director-consts.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const EXT = path.resolve(HERE, '..');

/** 一句话建景 = agent 出的这份声明式 spec（词表见 build_spec.py 头注释）。 */
const SPEC = {
  objects: [
    { kind: 'plane', name: 'SnowGround', size: [18, 14], pos: [0, 0, 0], color: [0.82, 0.85, 0.9], roughness: 0.9 },
    { kind: 'cylinder', name: 'PostFL', radius: 0.05, depth: 2.4, pos: [-1.6, -0.9, 1.2], color: [0.16, 0.17, 0.2], metallic: 0.7, roughness: 0.4 },
    { kind: 'cylinder', name: 'PostFR', radius: 0.05, depth: 2.4, pos: [1.6, -0.9, 1.2], color: [0.16, 0.17, 0.2], metallic: 0.7, roughness: 0.4 },
    { kind: 'cylinder', name: 'PostBL', radius: 0.05, depth: 2.4, pos: [-1.6, 0.9, 1.2], color: [0.16, 0.17, 0.2], metallic: 0.7, roughness: 0.4 },
    { kind: 'cylinder', name: 'PostBR', radius: 0.05, depth: 2.4, pos: [1.6, 0.9, 1.2], color: [0.16, 0.17, 0.2], metallic: 0.7, roughness: 0.4 },
    { kind: 'box', name: 'ShelterRoof', size: [3.8, 2.4, 0.12], pos: [0, 0, 2.46], color: [0.14, 0.15, 0.18], roughness: 0.5, bevel: 0.03 },
    { kind: 'box', name: 'BackWall', size: [3.6, 0.06, 2.2], pos: [0, 0.93, 1.1], color: [0.55, 0.58, 0.62], roughness: 0.6 },
    { kind: 'box', name: 'GlassL', size: [0.05, 1.7, 2.0], pos: [-1.62, 0, 1.1], color: [0.85, 0.92, 0.95], roughness: 0.05, transmission: 1.0 },
    { kind: 'box', name: 'GlassR', size: [0.05, 1.7, 2.0], pos: [1.62, 0, 1.1], color: [0.85, 0.92, 0.95], roughness: 0.05, transmission: 1.0 },
    { kind: 'box', name: 'Bench', size: [3.0, 0.45, 0.08], pos: [0, 0.62, 0.5], color: [0.45, 0.3, 0.18], roughness: 0.8 },
    { kind: 'box', name: 'BenchLegA', size: [0.08, 0.4, 0.5], pos: [-1.2, 0.62, 0.25], color: [0.16, 0.17, 0.2], metallic: 0.6 },
    { kind: 'box', name: 'BenchLegB', size: [0.08, 0.4, 0.5], pos: [1.2, 0.62, 0.25], color: [0.16, 0.17, 0.2], metallic: 0.6 },
    { kind: 'cylinder', name: 'SignPole', radius: 0.04, depth: 2.6, pos: [-2.6, -1.6, 1.3], color: [0.16, 0.17, 0.2], metallic: 0.7 },
    { kind: 'box', name: 'SignBoard', size: [0.7, 0.08, 0.5], pos: [-2.6, -1.6, 2.45], color: [0.9, 0.9, 0.9], emission: [1.0, 0.85, 0.5], emission_strength: 2.0 },
    { kind: 'cylinder', name: 'Puddle1', radius: 0.8, depth: 0.012, pos: [1.8, -2.2, 0.006], color: [0.5, 0.55, 0.62], roughness: 0.05 },
    { kind: 'cylinder', name: 'Puddle2', radius: 0.5, depth: 0.012, pos: [-1.0, -2.6, 0.006], color: [0.5, 0.55, 0.62], roughness: 0.05 },
    { kind: 'cone', name: 'SnowDrift1', r1: 0.9, r2: 0.0, depth: 0.35, pos: [2.6, 1.4, 0.17], color: [0.85, 0.88, 0.92], roughness: 0.95 },
  ],
  lights: [
    { kind: 'sun', name: 'Moonlight', dir: [-0.4, -0.5, -0.76], energy: 1.6, angle: 2.5, color: [0.62, 0.72, 1.0] },
    { kind: 'point', name: 'ShelterLamp', pos: [0, 0, 2.2], energy: 90, color: [1.0, 0.78, 0.5], radius: 0.2 },
  ],
  camera: { pos: [4.6, -5.6, 1.9], target: [-0.2, 0.9, 0.6], lens: 30 },
  world: { color: [0.05, 0.06, 0.1], strength: 1.0 },
  fog: { density: 0.02, size: [20, 16, 5], pos: [0, 0, 2.5], color: [0.5, 0.58, 0.75] },
};

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-e2e-'));
bindEnv({
  dir: EXT,
  paths: {
    dataDir: () => path.join(tmp, 'data'),
    galleryDir: () => path.join(tmp, 'gallery'),
    pluginsDir: () => tmp,
    extDir: () => tmp,
    installRoot: () => tmp,
    logsDir: () => tmp,
    configsDir: () => tmp,
    inputRoot: () => tmp,
    outRoot: () => tmp,
    cacheDir: () => tmp,
  },
});

const tools = (await import('../host/tools.js')).default;
const tool = tools.find((t) => t.name === 'director_scene_build');
if (!tool) {
  console.error('agent_e2e: 工具表里没有 director_scene_build');
  process.exit(1);
}
const out = await tool.run(
  { config: { current: () => ({ agent_writes: true }) } },
  { name: 'snow_stop', spec: SPEC, samples: 32, resx: 1024, resy: 576 },
);
console.log('TOOL_RESULT', JSON.stringify(out));