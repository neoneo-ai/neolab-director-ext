#!/usr/bin/env node
/**
 * motionFromVideo.mjs —— 视频 → 动作片段（参考 Motion2MixamoRig 管线，2026-12-28 接入）。
 *
 * 用法：
 *   npm run motion:video -- --video <mp4> [--name 键] [--label 中文名] [--people N] [--rig fbx] [--cyclical]
 *                           [--m2mr 仓库dir] [--skeleton npz] [--device cpu|cuda|mps]
 *                           [--no-detect-hands] [--out dir]
 *   npm run motion:video -- --glb <mixamo_character.glb> [--name 键] [--label 中文名] [--cyclical] [--out dir]
 *
 * 链路（--video）：视频 →（外部 m2mr 管线：GVHMR 提取骨架 + 重定向到 Mixamo 骨架）
 *   → mixamo_character.glb（落 .scratch-m2mr/<name>/，gitignore）→ 本脚本烘成 canonical
 *   .clip.json + index.json（与 npm run motion:bake 同口径，共享 scripts/clipBake.mjs）。
 *   重导演台页（真 reload）后新动作进「动作片段」面板，挂到男女素体即播。
 *
 * --people：多人视频模式。--people 0 抽取每个通过面积/时长门槛的 YOLO 跟踪人物，
 *   --people N 抽取前 N 个，逐人产出 <name>_p<i>.clip.json（键 `<name>_p<i>`）。
 *   单人模式（默认 --people 1）仍按旧路径只出 <name>.clip.json。
 *
 * 链路（--glb）：跳过 m2mr，直接烘现成的 Mixamo 骨架动画 GLB —— m2mr 自带 Blender 扩展
 *   （N 面板跑同一条管线），在 Blender 里导出 mixamo_character.glb 后走这个模式，
 *   本机不必装 Python 环境。
 *
 * m2mr 定位（--video 模式必需）：--m2mr <dir>（仓库根，含 .venv）> 环境变量 M2MR_HOME > PATH 上的 m2mr。
 * m2mr **不在本仓库**：https://github.com/MaxLiu22/Motion2MixamoRig（Apache-2.0），安装见下方
 * INSTALL_HINT；首次 run 自动下 ~5GB 推理权重；SMPL-X（门控注册下载）与 Mixamo FBX 骨架
 * 按其 README 放 assets/。提取很慢：CPU 上 30s 片段首跑约 8-15 分钟（权重已在后 3-5 分钟）。
 *
 * 中间产物（skeleton_motion.npz / glb / run.json）留在 .scratch-m2mr/<name>/：
 * 换骨架重烘用 --skeleton <dir>/skeleton_motion.npz 跳过提取（几十秒）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  animGroup, bakeSourceToClipJson, clipKeyOf,
  loadCanonicalTarget, loadGlbPack, updateMotionIndex, writeClipFile,
} from './clipBake.mjs';
import { formatQa, qaClip } from './clipQa.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const MODELS_DIR = path.join(REPO, 'lib', 'public', 'models');
const MOTION_DIR = path.join(REPO, 'lib', 'public', 'motion');
const SCRATCH_DIR = path.join(REPO, '.scratch-m2mr');
const SOURCE_LEDGER = path.join(REPO, 'motion-sources.local.json');
const MAX_VIDEO_CLIP_SECONDS = 15;
const MAX_VIDEO_CLIP_KB = 700;
const DANCE_GROUP_RE = /(dance|hiphop|ymca|armada|扭扭舞|舞蹈|嘻哈|超甜|太痛了)/i;

/**
 * 视频溯源账本（motion-sources.local.json，.gitignore）：clip 键 → 源视频路径 / m2mr 产物 /
 * 重烘脚本。个人视频路径**不进 clip.json**（clip.json 随仓库分发），只记这里 ——
 * 重新生成时照它找回源视频与中间产物。合并写入：同键旧字段保留，新值覆盖。
 */
function recordSourceLedger(entries) {
  let doc = {};
  try { doc = JSON.parse(fs.readFileSync(SOURCE_LEDGER, 'utf8')); } catch { /* 首次创建 */ }
  doc._readme = doc._readme
    ?? '视频抽动作溯源账本（本机文件，.gitignore，不随仓库分发）：clip 键 → 源视频与 m2mr 产物路径，供重新生成时找回源。';
  doc.sources = doc.sources ?? {};
  for (const [key, value] of Object.entries(entries)) {
    doc.sources[key] = { ...(doc.sources[key] ?? {}), ...value, updatedAt: new Date().toISOString().slice(0, 10) };
  }
  fs.writeFileSync(SOURCE_LEDGER, `${JSON.stringify(doc, null, 2)}\n`, 'utf8');
  console.log(`溯源账本：${path.basename(SOURCE_LEDGER)} 已记录 ${Object.keys(entries).length} 条（gitignore，不入库）`);
}

/** 仓库相对路径（账本里存相对路径，换机器 / 换盘符不失效）。 */
function relP(p) {
  return path.relative(REPO, p).split(path.sep).join('/');
}

function videoGroup(name, label, via) {
  const raw = `${label ?? ''} ${name ?? ''}`;
  if (via === 'm2mr' && DANCE_GROUP_RE.test(raw)) return '舞蹈';
  return animGroup(name);
}

const INSTALL_HINT = [
  'm2mr 未找到。安装（一次性，详见 https://github.com/MaxLiu22/Motion2MixamoRig ）：',
  '  git clone https://github.com/MaxLiu22/Motion2MixamoRig.git',
  '  cd Motion2MixamoRig',
  '  python -m venv .venv  &&  .venv\\Scripts\\activate   (Windows；macOS/Linux 用 .venv/bin/activate)',
  '  pip install --upgrade pip setuptools wheel',
  '  pip install "numpy>=1.26"',
  '  pip install --no-build-isolation "chumpy==0.70"',
  '  pip install -e .',
  '再按 m2mr README 放资产：SMPL-X → assets/body_models/smplx/SMPLX_NEUTRAL.npz',
  '（https://smpl-x.is.tue.mpg.de/ 注册下载）；Mixamo 骨架 FBX → assets/mixamo/Y_Bot.fbx',
  '（https://www.mixamo.com/ Adobe 账号下载，FBX Binary + T-pose）。',
  '然后用 --m2mr <仓库dir> 或环境变量 M2MR_HOME 指给本脚本；首次 run 自动下 ~5GB 权重。',
].join('\n');

function fail(msg) {
  console.error(msg);
  process.exit(1);
}

/**
 * 烘后数值质检（scripts/clipQa.mjs）：hard fail → 拒收（clip 已写盘但不进 index）；
 * warn → 打印报告继续。--qa-off 跳过。
 */
async function qaGate(outFile, clip, target) {
  if (hasFlag('qa-off')) return;
  const qa = await qaClip(clip, { fps: 30, target });
  console.log(formatQa(outFile, qa));
  if (!qa.ok) {
    fail(`QA hard fail：${outFile} —— clip 已写盘但不进 index；修数据后重烘，或 --qa-off 跳过质检`);
  }
}

function arg(name, dflt = '') {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : dflt;
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

export function intArg(name, dflt) {
  const s = arg(name);
  if (!s) return dflt;
  const n = Number(s);
  return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : dflt;
}

/** m2mr 多人 run 的产物清单：优先读 run.json，退回扫 mixamo_character_p*.glb。 */
export function listMultiPeople(runDir) {
  try {
    const report = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8'));
    if (Array.isArray(report.people) && report.people.length) {
      return report.people
        .map((r, i) => ({
          index: Number(r.index) || i + 1,
          file: r.mixamo_character_glb ?? r.glb ?? r.mixamo_character,
          nFrames: Number(r.n_frames) || undefined,
          fps: Number(r.fps) || undefined,
          sourcePosition: Array.isArray(r.source_position) && r.source_position.length === 3
            ? r.source_position.map(Number)
            : undefined,
          sourcePositionTrack: Array.isArray(r.source_position_track)
            ? r.source_position_track
              .map((p) => ({ x: Number(p?.x), z: Number(p?.z) }))
              .filter((p) => Number.isFinite(p.x) && Number.isFinite(p.z))
            : undefined,
        }))
        .filter((r) => r.file)
        .sort((a, b) => a.index - b.index);
    }
  } catch { /* run.json 只作产物清单，缺失时退回目录扫描 */ }
  return fs.readdirSync(runDir)
    .map((file) => {
      const m = /^mixamo_character_p(\d+)\.glb$/i.exec(file);
      return m ? { index: Number(m[1]), file } : null;
    })
    .filter(Boolean)
    .sort((a, b) => a.index - b.index);
}

/** 多人视频的空间布局侧车：runtime 自动铺人按源片左右/前后摆，不用等距 1.5m。 */
export function writeMultiLayoutSidecar(outDir, base, reports) {
  const items = reports
    .map((r) => {
      const p = Array.isArray(r.sourcePosition) ? r.sourcePosition : [0, 0, 0];
      const idx = Number(r.index) || 1;
      return {
        index: idx,
        key: `${base}_p${idx}`,
        x: Number(p[0]) || 0,
        z: Number(p[2]) || 0,
        medianX: Number(p[0]) || 0,
        medianZ: Number(p[2]) || 0,
        rotationY: 0,
        xs: Array.isArray(r.sourcePositionTrack) ? r.sourcePositionTrack.map((q) => Number(q.x) || 0) : undefined,
        zs: Array.isArray(r.sourcePositionTrack) ? r.sourcePositionTrack.map((q) => Number(q.z) || 0) : undefined,
      };
    })
    .filter((item) => Number.isFinite(item.medianX) && Number.isFinite(item.medianZ))
    .sort((a, b) => a.medianX - b.medianX);
  if (items.length < 2) return null;
  const hasTrack = items.every((item) => Array.isArray(item.xs) && item.xs.length > 1);
  const fps = Number(reports.find((r) => Number(r.fps) > 0)?.fps) || 30;
  const data = hasTrack
    ? {
        schema: 'director-motion-layout-v2',
        base,
        dynamic: true,
        fps,
        frames: Math.min(...items.map((item) => item.xs.length)),
        items: items.map((item) => ({
          index: item.index,
          key: item.key,
          x: 0,
          z: 0,
          medianX: item.medianX,
          medianZ: item.medianZ,
          xs: item.xs.slice(0, Math.min(...items.map((x) => x.xs.length))),
          zs: item.zs.slice(0, Math.min(...items.map((x) => x.zs.length))),
        })),
      }
    : {
        schema: 'director-motion-layout-v1',
        base,
        items: items.map((item) => ({
          index: item.index,
          key: item.key,
          x: item.x,
          z: item.z,
          rotationY: 0,
        })),
      };
  const file = path.join(outDir, `${base}.layout.json`);
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  return file;
}

function usage() {
  console.log([
    '用法：',
    '  npm run motion:video -- --video <mp4> [--name 键] [--label 中文名] [--group 组] [--people N] [--rig fbx] [--cyclical]',
    '                          [--m2mr 仓库dir] [--skeleton npz] [--device cpu|cuda|mps] [--no-detect-hands] [--out dir]',
    '  npm run motion:video -- --glb <mixamo_character.glb> [--name 键] [--label 中文名] [--group 组]',
    '                          [--source-video 原始视频名] [--via m2mr|glb] [--cyclical] [--note 说明] [--out dir]',
    '',
    '--video：调外部 m2mr（Motion2MixamoRig）提取并烘成动作片段；--glb：直接烘现成 Mixamo 骨架 GLB',
    '（m2mr 的 Blender 扩展导出件走这条，本机不必装 Python）。多人视频用 --people N：0 = 每个跟踪人物',
    '一条，N = 前 N 个，产物键为 <name>_p<i>；单人默认 --people 1，--glb 不支持多人。视频动作默认不循环',
    '（单次录制，--cyclical 显式标周期动作）；--group 覆盖面板分组（默认按名字查 Mixamo 组表，视频名常不命中）；',
    '--note 写进 clip.json source.note，记预处理口径（切镜裁段 / 平滑 / 关 foot-lock 等）。',
    '--video 默认开启 HaMeR 手部通道并给键名加 _hands；显式 --no-detect-hands 才导出身体-only 版本。',
    '烘后数值质检（scripts/clipQa.mjs）默认开：NaN/炸骨/瞬移 hard fail 拒收（不进 index），',
    'hip pop / foot skate warn 打印不阻断；--qa-off 跳过。存量 clip 全量质检用 npm run motion:qa。',
  ].join('\n'));
}

/** m2mr 定位：M2MR_BIN > --m2mr > M2MR_HOME > PATH。返回 { cmd, prefix, cwd, dir }（dir=null = PATH 来源）。 */
function findM2mr(dirArg) {
  /* M2MR_BIN：显式可执行文件（GPU venv 等非常规布局用；assets 解析在 m2mr 包内，与 cwd 无关） */
  const binFromEnv = process.env.M2MR_BIN;
  const dirs = dirArg ? [path.resolve(dirArg)] : (process.env.M2MR_HOME ? [path.resolve(process.env.M2MR_HOME)] : []);
  if (binFromEnv) return { cmd: binFromEnv, prefix: [], cwd: dirs[0] ?? REPO, dir: dirs[0] ?? null };
  for (const root of dirs) {
    const win = process.platform === 'win32';
    const exe = win ? path.join(root, '.venv', 'Scripts', 'm2mr.exe') : path.join(root, '.venv', 'bin', 'm2mr');
    if (fs.existsSync(exe)) return { cmd: exe, prefix: [], cwd: root, dir: root };
    const py = win ? path.join(root, '.venv', 'Scripts', 'python.exe') : path.join(root, '.venv', 'bin', 'python');
    if (fs.existsSync(py)) return { cmd: py, prefix: ['-m', 'motion2mixamorig'], cwd: root, dir: root };
    if (!fs.existsSync(path.join(root, 'pyproject.toml'))) {
      fail(`--m2mr / M2MR_HOME 指向 ${root}，但既无 .venv 也无 pyproject.toml，不像 Motion2MixamoRig 仓库。\n${INSTALL_HINT}`);
    }
  }
  if (dirs.length) fail(`m2mr 可执行文件在 ${dirs.join(' / ')} 里找不到（要 .venv 装过 pip install -e .）。\n${INSTALL_HINT}`);
  return {
    cmd: process.platform === 'win32' ? 'm2mr.exe' : 'm2mr',
    prefix: [],
    cwd: REPO,
    dir: null,
  };
}

/** 资产预检（仅 m2mr 仓库位置已知时）：SMPL-X 与 Mixamo FBX 缺了早报早改，不等 m2mr preflight 跑一半。 */
function preflightAssets(m2mrDir, { skeleton }) {
  if (m2mrDir && !skeleton) {
    const smplx = path.join(m2mrDir, 'assets', 'body_models', 'smplx', 'SMPLX_NEUTRAL.npz');
    if (!fs.existsSync(smplx)) {
      fail(`缺 SMPL-X 体型模型：${smplx}\n  → https://smpl-x.is.tue.mpg.de/ 注册下载，放到该路径（m2mr README「Before you run」）`);
    }
  }
  const mixamoDir = m2mrDir ? path.join(m2mrDir, 'assets', 'mixamo') : null;
  if (mixamoDir) {
    const hasRig = fs.existsSync(path.join(mixamoDir, 'Y_Bot.fbx'))
      || (fs.existsSync(mixamoDir) && fs.readdirSync(mixamoDir).some((f) => /\.fbx$/i.test(f)));
    if (!hasRig) {
      fail(`缺 Mixamo 骨架 FBX：${mixamoDir}/\n  → https://www.mixamo.com/ （Adobe 账号）下载 Y Bot 等角色（FBX Binary + T-pose）放该目录，或 --rig 指定`);
    }
  }
  return arg('rig', '') ? path.resolve(arg('rig')) : null;
}

function runM2mr(m2mr, runArgs) {
  return new Promise((resolve, reject) => {
    const child = spawn(m2mr.cmd, [...m2mr.prefix, ...runArgs], { cwd: m2mr.cwd, stdio: 'inherit' });
    child.on('error', reject);
    child.on('close', (code) => (code === 0 ? resolve() : reject(new Error(`m2mr run 退出码 ${code}`))));
  });
}

async function main() {
  if (hasFlag('help') || process.argv.includes('-h')) { usage(); return; }
  const videoArg = arg('video');
  const glbArg = arg('glb');
  if ((videoArg && glbArg) || (!videoArg && !glbArg)) {
    fail('--video <mp4> 或 --glb <mixamo_character.glb> 二选一（--help 看用法）');
  }
  const outDir = path.resolve(arg('out', MOTION_DIR));
  const people = intArg('people', 1);
  const detectHands = !hasFlag('no-detect-hands');
  const skeletonArg = arg('skeleton');
  if (glbArg && people !== 1) fail('--glb 不支持 --people：--glb 只烘一份现成 Mixamo GLB');
  if (people !== 1 && skeletonArg) fail('--people 不能与 --skeleton 共用：多人模式要从视频重新跟踪每个人');

  let glbPath;
  let videoBase = null;
  /* --video 模式的源视频溯源（供本地账本）：{ video, videoAscii?, runDir }，仓库相对路径 */
  let ledgerSource = null;

  if (glbArg) {
    glbPath = path.resolve(glbArg);
    if (!fs.existsSync(glbPath)) fail(`--glb 文件不存在：${glbPath}`);
    const name = arg('name') || clipKeyOf(path.basename(glbPath));
    if (!name) fail('键名为空：--name 给一个（或换 --glb 路径）');
    glbPath = { file: glbPath, name };
  } else {
    const videoPath = path.resolve(videoArg);
    if (!fs.existsSync(videoPath)) fail(`--video 文件不存在：${videoPath}`);
    videoBase = path.basename(videoPath);
    /* gvhmr 把视频名当 Hydra override 传（video_name=<stem>）：非 ASCII / 括号等字符会让
       Hydra 词法器直接炸（LexerNoViableAltException，「6月15日(2).mp4」实测）。名字不安全
       就复制一份 ASCII 名进产物目录交给 m2mr；溯源（源视频路径 / run 目录）记
       motion-sources.local.json（gitignore 本地账本），**不写进 clip.json**（随仓库分发）。 */
    const ext = path.extname(videoBase);
    const stem = videoBase.slice(0, videoBase.length - ext.length);
    const safeStem = stem.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
    const m2mrStem = safeStem || 'input';
    const baseName = arg('name') || clipKeyOf(videoBase) || clipKeyOf(m2mrStem);
    if (!baseName) fail(`视频文件名派生不出键名（${videoBase}）：--name 给一个`);
    const handsSuffix = detectHands && !/_hands$/i.test(baseName) ? '_hands' : '';
    const name = `${baseName}${handsSuffix}`;

    const m2mr = findM2mr(arg('m2mr'));
    const skeleton = skeletonArg;
    const rig = preflightAssets(m2mr.dir, { skeleton });
    const runDir = path.join(SCRATCH_DIR, baseName);
    fs.mkdirSync(runDir, { recursive: true });

    let m2mrVideo = videoPath;
    if (m2mrStem !== stem) {
      m2mrVideo = path.join(runDir, `${m2mrStem}${ext}`);
      const srcSize = fs.statSync(videoPath).size;
      if (!fs.existsSync(m2mrVideo) || fs.statSync(m2mrVideo).size !== srcSize) {
        console.log(`视频名含 Hydra 不接受的字符（${videoBase}）→ 复制为 ${path.basename(m2mrVideo)} 交给 m2mr`);
        fs.copyFileSync(videoPath, m2mrVideo);
      }
    }
    /* 溯源进本地账本（不进 clip.json）：源视频路径（外部盘保留绝对路径）+ ASCII 副本 + run 目录。 */
    ledgerSource = {
      video: videoPath,
      ...(m2mrVideo !== videoPath ? { videoAscii: relP(m2mrVideo) } : {}),
      runDir: relP(runDir),
    };

    const runArgs = [
      'run', '--video', m2mrVideo,
      '--output-dir', runDir,
      '--no-preview',
      '--progress-jsonl', path.join(runDir, 'progress.jsonl'),
    ];
    if (rig) runArgs.push('--rig', rig);
    if (skeleton) runArgs.push('--skeleton', path.resolve(skeleton));
    if (people !== 1) runArgs.push('--people', String(people));
    if (arg('device')) runArgs.push('--device', arg('device'));
    if (detectHands) runArgs.push('--detect-hands');

    console.log(`m2mr: ${m2mr.cmd} ${m2mr.prefix.join(' ')} ${runArgs.join(' ')}`);
    console.log(`m2mr 产物目录：${runDir}（gitignore；--skeleton ${path.join(runDir, 'skeleton_motion.npz')} 可复用跳过提取）`);
    try {
      await runM2mr(m2mr, runArgs);
    } catch (e) {
      fail(`m2mr run 失败：${e.message}\n  → 缺资产 / 缺权重看上方 m2mr 输出（m2mr doctor 可全检）；m2mr 没装见下：\n${INSTALL_HINT}`);
    }
    if (people === 1) {
      glbPath = { file: path.join(runDir, 'mixamo_character.glb'), name };
      if (!fs.existsSync(glbPath.file)) fail(`m2mr run 后未找到 mixamo_character.glb：${glbPath.file}`);
      try {
        const runJson = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8'));
        console.log(`m2mr run：fps=${runJson.fps ?? '?'} 帧数=${runJson.n_frames ?? '?'}`);
      } catch { /* run.json 只作参考读数 */ }
    } else {
      const reports = listMultiPeople(runDir);
      if (!reports.length) fail(`m2mr 多人 run 后未找到 mixamo_character_p*.glb / run.json：${runDir}`);
      console.log(`m2mr 多人 run：${reports.length} 人`);
      const target = await loadCanonicalTarget(MODELS_DIR);
      const labelBase = arg('label') || baseName;
      const group = arg('group', '') || videoGroup(baseName, labelBase, 'm2mr');
      const layoutFile = writeMultiLayoutSidecar(outDir, baseName, reports);
      const layout = layoutFile ? JSON.parse(fs.readFileSync(layoutFile, 'utf8')) : null;
      const rootTrackFor = (index) => {
        if (!layout?.dynamic) return undefined;
        const item = (layout.items ?? []).find((x) => Number(x.index) === Number(index));
        return item ? { fps: Number(layout.fps) || 30, xs: item.xs, zs: item.zs } : undefined;
      };
      const entries = [];
      for (const report of reports) {
        const file = path.join(runDir, report.file);
        if (!fs.existsSync(file)) fail(`m2mr 多人 run 产物缺失：${file}`);
        const key = `${baseName}_p${report.index}${handsSuffix}`;
        const label = `${labelBase} #${report.index}`;
        const src = await loadGlbPack(file, { key });
        if (!src.animations.length) fail(`GLB 里没有可播放动画（无 tracks / 全 <0.3s）：${file}`);
        const baked = bakeSourceToClipJson(src, target, key, {
          originalName: src.sourceAnimName ?? undefined,
          maxDurationSeconds: MAX_VIDEO_CLIP_SECONDS,
          maxClipKb: MAX_VIDEO_CLIP_KB,
          rootOffsetTrack: rootTrackFor(report.index),
          /* 溯源不进 clip.json（随仓库分发）：源视频路径记 motion-sources.local.json（见下）。 */
          extraSource: {
            via: 'm2mr',
            person: report.index,
            ...(report.nFrames ? { frames: report.nFrames } : {}),
            ...(arg('note', '') ? { note: arg('note') } : {}),
          },
        });
        if (!baked) fail(`makeGlbClip 返回 null（动画名对不上？）：${file}`);
        const outFile = `${key}.clip.json`;
        const sizeKb = writeClipFile(outDir, outFile, baked.out);
        await qaGate(outFile, baked.out, target);
        entries.push({
          file: outFile,
          key: `${key}_glb`,
          label,
          group,
          /* 视频提取的动作是单次录制，没做循环归一 —— 默认不循环（挂上就回绕会跳头）；
             确属周期动作（走路循环等）用 --cyclical 显式标。 */
          cyclical: hasFlag('cyclical'),
          character: key,
          via: 'm2mr',
          duration: Number(baked.clip.duration.toFixed(3)),
          tracks: baked.clip.tracks.length,
        });
        console.log(`${outFile}  ${sizeKb} KB, ${baked.clip.duration.toFixed(2)}s, ${baked.clip.tracks.length} tracks, keys ${baked.keysBefore}→${baked.keysAfter}`);
      }
      const clips = updateMotionIndex(outDir, entries);
      console.log(`index.json: ${clips.length} clips —— 真 reload 导演台页后，多人动作进「动作片段」面板（逐人挂到男女素体可播；soldier 被拦截）`);
      if (layoutFile) console.log(`layout: ${path.basename(layoutFile)}`);
      /* 溯源记本地账本：多人逐人一条（源视频 / run 目录共用，GLB 各人不同）。 */
      if (ledgerSource) {
        const perPerson = {};
        for (const report of reports) {
          const key = `${baseName}_p${report.index}${handsSuffix}`;
          perPerson[key] = { ...ledgerSource, glb: relP(path.join(runDir, report.file)), via: 'm2mr', person: report.index };
        }
        recordSourceLedger(perPerson);
      }
      return;
    }
  }

  const { file: glbFile, name } = glbPath;
  const label = arg('label') || name;
  /* 溯源：--video 模式有 ledgerSource（源视频路径 / run 目录）；--glb 重烘用 --source-video 补
     源视频名（run 目录里的 GLB 自身不带视频信息）。两者都记 motion-sources.local.json
     （gitignore 本地账本），**不写进 clip.json**（随仓库分发）。--via 可显式覆盖
     （默认 --video=m2mr / --glb=glb）。 */
  const via = arg('via', '') || (videoBase || arg('source-video', '') ? 'm2mr' : 'glb');
  const sourceVideoName = videoBase || arg('source-video', '') || undefined;
  console.log(`烘 ${path.basename(glbFile)} → ${name}`);

  const src = await loadGlbPack(glbFile, { key: name });
  if (!src.animations.length) fail(`GLB 里没有可播放动画（无 tracks / 全 <0.3s）：${glbFile}`);
  const target = await loadCanonicalTarget(MODELS_DIR);
  const baked = bakeSourceToClipJson(src, target, name, {
    originalName: src.sourceAnimName ?? undefined,
    maxDurationSeconds: via === 'm2mr' ? MAX_VIDEO_CLIP_SECONDS : undefined,
    maxClipKb: via === 'm2mr' ? MAX_VIDEO_CLIP_KB : undefined,
    extraSource: {
      via,
      ...(arg('note', '') ? { note: arg('note') } : {}),
    },
  });
  if (!baked) fail(`makeGlbClip 返回 null（动画名对不上？）：${glbFile}`);

  const { out, clip, keysBefore, keysAfter } = baked;
  const outFile = `${name}.clip.json`;
  const sizeKb = writeClipFile(outDir, outFile, out);
  await qaGate(outFile, out, target);
  const clips = updateMotionIndex(outDir, [{
    file: outFile,
    key: `${name}_glb`,
    label,
    group: arg('group', '') || videoGroup(name, label, via),
    /* 视频提取的动作是单次录制，没做循环归一 —— 默认不循环（挂上就回绕会跳头）；
       确属周期动作（走路循环等）用 --cyclical 显式标。FBX 烘焙那套 isCyclicalAnim
       启发式在这里不适用（Mixamo 包才保证整周期无缝）。 */
    cyclical: hasFlag('cyclical'),
    character: name,
    via,
    duration: Number(clip.duration.toFixed(3)),
    tracks: clip.tracks.length,
  }]);
  /* 溯源记本地账本：--video 模式带源视频路径 + run 目录；--glb 模式只带 --source-video 名。 */
  if (ledgerSource || sourceVideoName) {
    recordSourceLedger({
      [name]: {
        ...(ledgerSource ?? {}),
        ...(sourceVideoName ? { video: sourceVideoName } : {}),
        glb: relP(glbFile),
        via,
      },
    });
  }
  console.log(`\n${outFile}  ${sizeKb} KB, ${clip.duration.toFixed(2)}s, ${clip.tracks.length} tracks, keys ${keysBefore}→${keysAfter}`);
  console.log(`index.json: ${clips.length} clips —— 真 reload 导演台页后，新动作进「动作片段」面板（挂男女素体可播；soldier 被拦截）`);
}

if (process.argv[1]) {
  const invoked = pathToFileURL(path.resolve(process.argv[1])).href;
  if (invoked === import.meta.url) main().catch((e) => { console.error(e); process.exit(1); });
}