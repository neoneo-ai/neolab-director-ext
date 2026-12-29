#!/usr/bin/env node
/**
 * motionFromVideo.mjs —— 视频 → 动作片段（参考 Motion2MixamoRig 管线，2026-12-28 接入）。
 *
 * 用法：
 *   npm run motion:video -- --video <mp4> [--name 键] [--label 中文名] [--rig fbx] [--cyclical]
 *                           [--m2mr 仓库dir] [--skeleton npz] [--device cpu|cuda|mps]
 *                           [--detect-hands] [--out dir]
 *   npm run motion:video -- --glb <mixamo_character.glb> [--name 键] [--label 中文名] [--cyclical] [--out dir]
 *
 * 链路（--video）：视频 →（外部 m2mr 管线：GVHMR 提取骨架 + 重定向到 Mixamo 骨架）
 *   → mixamo_character.glb（落 .scratch-m2mr/<name>/，gitignore）→ 本脚本烘成 canonical
 *   .clip.json + index.json（与 npm run motion:bake 同口径，共享 scripts/clipBake.mjs）。
 *   重导演台页（真 reload）后新动作进「动作片段」面板，挂到男女素体即播。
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
import { fileURLToPath } from 'node:url';
import {
  animGroup, bakeSourceToClipJson, clipKeyOf,
  loadCanonicalTarget, loadGlbPack, updateMotionIndex, writeClipFile,
} from './clipBake.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const MODELS_DIR = path.join(REPO, 'lib', 'public', 'models');
const MOTION_DIR = path.join(REPO, 'lib', 'public', 'motion');
const SCRATCH_DIR = path.join(REPO, '.scratch-m2mr');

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

function arg(name, dflt = '') {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 && i + 1 < process.argv.length ? process.argv[i + 1] : dflt;
}

function hasFlag(name) {
  return process.argv.includes(`--${name}`);
}

function usage() {
  console.log([
    '用法：',
    '  npm run motion:video -- --video <mp4> [--name 键] [--label 中文名] [--group 组] [--rig fbx] [--cyclical]',
    '                          [--m2mr 仓库dir] [--skeleton npz] [--device cpu|cuda|mps] [--detect-hands] [--out dir]',
    '  npm run motion:video -- --glb <mixamo_character.glb> [--name 键] [--label 中文名] [--group 组]',
    '                          [--source-video 原始视频名] [--via m2mr|glb] [--cyclical] [--note 说明] [--out dir]',
    '',
    '--video：调外部 m2mr（Motion2MixamoRig）提取并烘成动作片段；--glb：直接烘现成 Mixamo 骨架 GLB',
    '（m2mr 的 Blender 扩展导出件走这条，本机不必装 Python）。视频动作默认不循环（单次录制，',
    '--cyclical 显式标周期动作）；--group 覆盖面板分组（默认按名字查 Mixamo 组表，视频名常不命中）；',
    '--note 写进 clip.json source.note，记预处理口径（切镜裁段 / 平滑 / 关 foot-lock 等）。',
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

  let glbPath;
  let videoBase = null;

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
       就复制一份 ASCII 名进产物目录交给 m2mr；溯源（clip.json source.video）仍记原始名。 */
    const ext = path.extname(videoBase);
    const stem = videoBase.slice(0, videoBase.length - ext.length);
    const safeStem = stem.replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '');
    const m2mrStem = safeStem || 'input';
    const name = arg('name') || clipKeyOf(videoBase) || clipKeyOf(m2mrStem);
    if (!name) fail(`视频文件名派生不出键名（${videoBase}）：--name 给一个`);

    const m2mr = findM2mr(arg('m2mr'));
    const skeleton = arg('skeleton');
    const rig = preflightAssets(m2mr.dir, { skeleton });
    const runDir = path.join(SCRATCH_DIR, name);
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

    const runArgs = [
      'run', '--video', m2mrVideo,
      '--output-dir', runDir,
      '--no-preview',
      '--progress-jsonl', path.join(runDir, 'progress.jsonl'),
    ];
    if (rig) runArgs.push('--rig', rig);
    if (skeleton) runArgs.push('--skeleton', path.resolve(skeleton));
    if (arg('device')) runArgs.push('--device', arg('device'));
    if (hasFlag('detect-hands')) runArgs.push('--detect-hands');

    console.log(`m2mr: ${m2mr.cmd} ${m2mr.prefix.join(' ')} ${runArgs.join(' ')}`);
    console.log(`m2mr 产物目录：${runDir}（gitignore；--skeleton ${path.join(runDir, 'skeleton_motion.npz')} 可复用跳过提取）`);
    try {
      await runM2mr(m2mr, runArgs);
    } catch (e) {
      fail(`m2mr run 失败：${e.message}\n  → 缺资产 / 缺权重看上方 m2mr 输出（m2mr doctor 可全检）；m2mr 没装见下：\n${INSTALL_HINT}`);
    }
    glbPath = { file: path.join(runDir, 'mixamo_character.glb'), name };
    if (!fs.existsSync(glbPath.file)) fail(`m2mr run 后未找到 mixamo_character.glb：${glbPath.file}`);
    try {
      const runJson = JSON.parse(fs.readFileSync(path.join(runDir, 'run.json'), 'utf8'));
      console.log(`m2mr run：fps=${runJson.fps ?? '?'} 帧数=${runJson.n_frames ?? '?'}`);
    } catch { /* run.json 只作参考读数 */ }
  }

  const { file: glbFile, name } = glbPath;
  const label = arg('label') || name;
  /* 溯源：--video 模式记原始视频名；--glb 重烘用 --source-video 补（run 目录里的 GLB
     自身不带视频信息），--via 可显式覆盖（默认 --video=m2mr / --glb=glb）。 */
  const via = arg('via', '') || (videoBase || arg('source-video', '') ? 'm2mr' : 'glb');
  const videoName = videoBase || arg('source-video', '') || undefined;
  console.log(`烘 ${path.basename(glbFile)} → ${name}`);

  const src = await loadGlbPack(glbFile, { key: name });
  if (!src.animations.length) fail(`GLB 里没有可播放动画（无 tracks / 全 <0.3s）：${glbFile}`);
  const target = await loadCanonicalTarget(MODELS_DIR);
  const baked = bakeSourceToClipJson(src, target, name, {
    originalName: src.sourceAnimName ?? undefined,
    extraSource: {
      via,
      ...(videoName ? { video: videoName } : {}),
      ...(arg('note', '') ? { note: arg('note') } : {}),
    },
  });
  if (!baked) fail(`makeGlbClip 返回 null（动画名对不上？）：${glbFile}`);

  const { out, clip, keysBefore, keysAfter } = baked;
  const outFile = `${name}.clip.json`;
  const sizeKb = writeClipFile(outDir, outFile, out);
  const clips = updateMotionIndex(outDir, [{
    file: outFile,
    key: `${name}_glb`,
    label,
    group: arg('group', '') || animGroup(name),
    /* 视频提取的动作是单次录制，没做循环归一 —— 默认不循环（挂上就回绕会跳头）；
       确属周期动作（走路循环等）用 --cyclical 显式标。FBX 烘焙那套 isCyclicalAnim
       启发式在这里不适用（Mixamo 包才保证整周期无缝）。 */
    cyclical: hasFlag('cyclical'),
    character: name,
    duration: Number(clip.duration.toFixed(3)),
    tracks: clip.tracks.length,
  }]);
  console.log(`\n${outFile}  ${sizeKb} KB, ${clip.duration.toFixed(2)}s, ${clip.tracks.length} tracks, keys ${keysBefore}→${keysAfter}`);
  console.log(`index.json: ${clips.length} clips —— 真 reload 导演台页后，新动作进「动作片段」面板（挂男女素体可播；soldier 被拦截）`);
}

main().catch((e) => { console.error(e); process.exit(1); });