/**
 * bakeMotionClips.mjs —— 把 Mixamo FBX 动画预烘成 .clip.json（纯数据，落盘即用）。
 *
 * 用法：node scripts/bakeMotionClips.mjs
 *
 * 为什么烘：FBX 每个 ~34MB（网格+贴图），运行时还要 FBXLoader 解析 + 世界空间 delta 重定向。
 * 烘好后只剩骨骼四元数/位置轨道（几十 KB），运行时直接 fetch JSON → 挂片段。
 *
 * 步骤（每个 lib/public/models/*.fbx；共享口径住 scripts/clipBake.mjs，视频烘焙同源）：
 *   1. FBXLoader 解析 → 取主动画（pickMainAnimation：滤空 tracks 与 <0.3s 姿势捕获，取最长）
 *   2. 骨骼名归一（mixamorig:xxx → mixamorigXxx），动画改名 = 文件名派生 key
 *   3. makeGlbClip 重定向到「canonical 目标」（bodyMale：rest quats 全 identity、米制）
 *      —— 得到与 bodyMale 一致的局部四元数（任何 identity-rest 素体可直接播）
 *   4. 关键帧抽稀（RDP，0.5°/1mm 容差，恒定轨道只留首帧）+ 数值四舍五入 + 去 easing:null
 *   5. 写 lib/public/motion/<key>.clip.json + index.json 清单（registry 读它，不扫 FBX）
 *
 * 产物（motion/*.clip.json + index.json，~0.5MB）**随仓库入库**——克隆即用，使用者不用再下载
 * FBX 或跑本脚本；FBX 原件（各 ~34MB）不进仓库（Mixamo 授权仅限个人使用）。新增动画时才需要
 * 下载 FBX 放 models/ 再跑一次。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  animGroup, bakeSourceToClipJson, isCyclicalAnim,
  loadCanonicalTarget, loadFBXPack, updateMotionIndex, writeClipFile,
} from './clipBake.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modelsDir = path.join(__dirname, '..', 'lib', 'public', 'models');
const outDir = path.join(__dirname, '..', 'lib', 'public', 'motion');

/** packKey → 中文显示名（面板 / LLM 提示用；key 仍用 packKey_glb 保证唯一） */
const PACK_LABELS = {
  boxing: '拳击',
  pointing: '指向',
  punchingbag: '打沙袋',
  sittingidle: '坐姿待机',
  sittingtalking: '坐姿说话',
  standup: '起身',
  waving: '挥手',
  jumpingjacks: '开合跳',
  sneakingforward: '潜行',
  clapping: '鼓掌',
  sidekick: '侧踢',
  throw: '投掷',
  ymcadance: 'YMCA舞',
  twistdance: '扭扭舞',
  mmakick: 'MMA踢',
  chapagiratoria: '卡波耶拉回旋',
  kipup: '弹kick-up',
  martelo2: '锤击',
  pushup: '俯卧撑',
  running: '跑步',
  standingaimidle01: '射箭待机',
  swimming: '游泳',
  punchtoelbowcombo: '肘膝组合',
  fightidle: '格斗待机',
  standingaimrecoil: '射箭后坐',
  armada: 'Armada 舞',
  shrugging: '耸肩',
  armstretching: '伸臂拉伸',
  yawn: '打哈欠',
  /* 新增批（复杂 / AIGC 引导向） */
  beckoning: '招手',
  flair: '霹雳舞花式',
  hiphopdancing: '嘻哈舞',
  hurricanekick: '旋风踢',
  'quick-formal-bow': '正式鞠躬',
  salute: '军礼',
  startplank: '平板支撑',
  thinking: '思考',
  thankful: '感恩',
  cheering: '欢呼',
  cartwheel: '侧手翻',
  'sprint-to-wall-climb': '冲刺攀墙',
  'great-sword-slash': '巨剑连斩',
  'strut-walking': '昂首阔步',
  'aerial-evade': '空中规避',
  /* Mixamo 批量补充（PRESETS 对应） */
  'climbing-ladder': '攀梯',
  'descending-stairs': '下楼梯',
  ducking: '潜伏',
  'edge-slip': '边缘滑移',
  jumping: '单手撑地跳',
  'open-door-outwards': '向外开门',
  'opening-a-filing-cabinet': '打开文件柜',
  'pick-fruit': '采摘水果',
  'run-to-flip': '冲刺翻转',
  'run-to-stop': '冲刺急停',
  'running-jump': '助跑跳跃',
  'running-slide': '滑步',
  'vault-over-box': '翻越盒子',
  'two-cycle-sprint': '两圈冲刺',
  'picking-up-object': '拾取物品',
  'standard-walk': '标准步行',
  'standard-run': '标准跑步',
};

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const target = await loadCanonicalTarget(modelsDir);
  const fbxFiles = fs.readdirSync(modelsDir).filter((f) => /\.fbx$/i.test(f)).sort();
  console.log(`baking ${fbxFiles.length} FBX → ${path.relative(process.cwd(), outDir)}`);

  const entries = [];
  for (const file of fbxFiles) {
    const srcChar = await loadFBXPack(file, modelsDir);
    if (!srcChar) { console.log(`  ${file}: 无有效动画，跳过`); continue; }
    const packKey = srcChar.key;
    const baked = bakeSourceToClipJson(srcChar, target, packKey);
    if (!baked) { console.log(`  ${file}: makeGlbClip 返回 null，跳过`); continue; }
    const { out, clip, keysBefore, keysAfter } = baked;
    const outFile = `${packKey}.clip.json`;
    const sizeKb = writeClipFile(outDir, outFile, out);
    entries.push({
      file: outFile,
      key: `${packKey}_glb`,
      label: PACK_LABELS[packKey] ?? packKey,
      group: animGroup(packKey),
      cyclical: isCyclicalAnim(packKey),
      character: packKey,
      duration: Number(clip.duration.toFixed(3)),
      tracks: clip.tracks.length,
    });
    console.log(`  ${file} → ${outFile}  ${sizeKb} KB, ${clip.duration.toFixed(2)}s, ${clip.tracks.length} tracks, keys ${keysBefore}→${keysAfter}`);
  }

  /* 保留未重烘的既有条目（增量：不必为加一条而恢复全部 FBX） */
  const clips = updateMotionIndex(outDir, entries);
  console.log(`\nindex.json: ${clips.length} clips`);
}

main().catch((e) => { console.error(e); process.exit(1); });