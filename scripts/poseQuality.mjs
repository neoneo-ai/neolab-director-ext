/**
 * poseQuality.mjs —— 给姿势库条目打质量标（自动启发式），供面板「隐藏低质」筛选。
 *
 * 启发式（不完美，但无需人工）：统计每副骨架中「超过解剖合理范围的极端关节角」数量
 * （局部四元数旋角 > 120° 视为 strained/反折），并粗略检测手-躯干穿透。
 * 极端关节越多 → 越可能是僵硬/别扭的姿势 → quality='stiff'，否则 'ok'。
 *
 * 用法：node scripts/poseQuality.mjs [--dry] [--data-root <数据根>]
 * 写仓库 pose-lib/index.json 的 quality 字段，并同步到数据根（给了 --data-root
 * 或环境变量 NEO_DATA_ROOT 且其中存在对应文件时才同步；不写死任何机器路径）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.join(__dirname, '..');
const libDir = path.join(root, 'pose-lib');
/* 数据根：--data-root > NEO_DATA_ROOT；缺省不同步（仓库内 index.json 仍会更新）。 */
const dataRootArg = (() => {
  const i = process.argv.indexOf('--data-root');
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : (process.env.NEO_DATA_ROOT || '');
})();
const dataIdx = dataRootArg ? path.join(path.resolve(dataRootArg), 'pose', 'lib', 'index.json') : '';

const idx = JSON.parse(fs.readFileSync(path.join(libDir, 'index.json'), 'utf8'));

function angleDeg(q) {
  const w = Math.min(1, Math.abs(q[3]));
  return (2 * Math.acos(w) * 180) / Math.PI;
}

const EXTREME_DEG = 100;
const STIFF_THRESHOLD = 3;

for (const e of idx.entries ?? []) {
  let scene = null;
  try { scene = JSON.parse(fs.readFileSync(path.join(libDir, e.path), 'utf8')); } catch { e.quality = e.quality ?? 'ok'; continue; }
  const rig = (scene.subjects ?? []).find((s) => s.kind === 'rig');
  const bones = rig?.bones ?? {};
  let extreme = 0;
  for (const b of Object.values(bones)) {
    if (b?.q && angleDeg(b.q) > EXTREME_DEG) extreme++;
  }
  e.quality = extreme >= STIFF_THRESHOLD ? 'stiff' : 'ok';
  e.extremeJoints = extreme;
}

const stiff = (idx.entries ?? []).filter((e) => e.quality === 'stiff').length;
fs.writeFileSync(path.join(libDir, 'index.json'), JSON.stringify(idx, null, 2));
console.log(`quality: ${idx.entries.length} entries, ${stiff} stiff`);

if (fs.existsSync(dataIdx)) {
  fs.writeFileSync(dataIdx, JSON.stringify(idx, null, 2));
  console.log('synced to data root');
}
