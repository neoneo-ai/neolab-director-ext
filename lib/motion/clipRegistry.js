/**
 * clipRegistry.js —— 素体自带动画的词表登记层。
 *
 * 职责：扫素体 GLB 的 `animations[]`，按动画名去重，产出元数据行供 motion/list 下发。
 * 与 primitives.js 的分工：primitives 是手写原语（确定性程序），clipRegistry 是 GLB 内置动画
 * （Mixamo 谱系素体自带）。两者合并进同一份词表，LLM / 面板不区分来源。
 *
 * ## 去重规则
 *
 * 同名动画只登记一次：遍历序 = CHARACTER_KEYS 顺序（内置在前、自定义在后），
 * 第一个有这动画的素体胜出。ybot 与 soldier 都有 Walk → ybot 的胜出（ybot 在注册表里更靠前）。
 *
 * ## 单位换算
 *
 * Mixamo 素体（ybot / soldier）是厘米建模（Armature scale = 0.01，unitComp = 100），
 * bodyMale / bodyFemale 是米制（unitComp = 1）。跨素体挂动画时 position 轨道值差 100 倍 ——
 * makeGlbClip 负责换算（见 motionClips.js），clipRegistry 只记元数据。
 *
 * ## group 映射
 *
 * Mixamo 动画名是英文，primitives.js 的组名是中文。映射表住这里，不进 LLM 提示
 * （提示只给 `key(label)`，模型不必背组名）。未命中的动画落「其他」组。
 */

import { CHARACTER_KEYS, resolveCharacterConfig } from '../core/character.js';
import { rigProfile } from '../core/rigProfiles.js';

/**
 * Mixamo 动画名 → 中文组名映射表。
 * 键是小写去分隔符（与 animGroup 的归一化规则对齐），值与 primitives.js 的 group 字段对齐。
 */
const GROUP_MAP = {
  /* 移动 */
  walk: '移动',
  run: '移动',
  sneak: '移动',
  jump: '移动',
  dash: '移动',
  jumpingjacks: '移动',
  sneakingforward: '移动',

  /* 待机 */
  idle: '待机',
  breathe: '待机',
  tpose: '待机',
  rest: '待机',

  /* 手势 */
  wave: '手势',
  waving: '手势',
  agree: '手势',
  nod: '手势',
  point: '手势',
  pointing: '手势',
  bow: '手势',
  salute: '手势',
  thumbsup: '手势',
  clap: '手势',
  clapping: '手势',

  /* 头部 */
  headshake: '头部',
  shakehead: '头部',
  look: '头部',

  /* 坐姿 */
  sit: '坐姿',
  sitting: '坐姿',
  sittingidle: '坐姿',
  sittingtalking: '坐姿',
  standup: '坐姿',
  crouch: '坐姿',

  /* 舞蹈 */
  dance: '舞蹈',
  ymcadance: '舞蹈',
  twistdance: '舞蹈',
  hiphopdancing: '舞蹈',
  armada: '舞蹈',

  /* 动态 */
  squat: '运动',
  bend: '运动',
  pick: '运动',
  throw: '运动',
  bounce: '运动',
  sad: '运动',
  sadpose: '运动',
  sneakpose: '运动',

  /* 格斗 */
  punch: '格斗',
  punching: '格斗',
  punchingbag: '格斗',
  kick: '格斗',
  fight: '格斗',
  block: '格斗',
  dodge: '格斗',
  boxing: '格斗',
  sidekick: '格斗',
  mmakick: '格斗',

  /* 射箭 */
  aim: '射箭',
  draw: '射箭',
  loose: '射箭',

  /* 新增批（Mixamo 下载补录） */
  chapagiratoria: '格斗',
  kipup: '运动',
  martelo2: '格斗',
  pushup: '运动',
  running: '移动',
  standingaimidle01: '射箭',
  swimming: '移动',
  punchtoelbowcombo: '格斗',
  fightidle: '格斗',
  standingaimrecoil: '射箭',
  armada: '运动',
  shrugging: '手势',
  armstretching: '运动',
  yawn: '手势',
  /* 新增批（复杂 / AIGC 引导向） */
  beckoning: '手势',
  flair: '运动',
  hiphopdancing: '运动',
  hurricanekick: '格斗',
  quickformalbow: '手势',
  salute: '手势',
  startplank: '运动',
  thinking: '手势',
  thankful: '手势',
  cheering: '手势',
  cartwheel: '运动',
  sprinttowallclimb: '移动',
  greatswordslash: '格斗',
  strutwalking: '移动',
  aerialevade: '格斗',
  /* Mixamo 批量补充（PRESETS 对应） */
  climbingladder: '移动',
  descendingstairs: '移动',
  ducking: '移动',
  jumping: '移动',
  runtoflip: '移动',
  runtostop: '移动',
  runningjump: '移动',
  runningslide: '移动',
  vaultoverbox: '移动',
  twocyclesprint: '移动',
  edgeslip: '运动',
  opendooroutwards: '运动',
  openingafilingcabinet: '运动',
  pickfruit: '运动',
  pickingupobject: '运动',
  standardwalk: '移动',
  standardrun: '移动',
};

/**
 * 原语 key → Mixamo FBX 包名映射（FBX 替代效果差的原语）。
 * 合并词表时：如果 FBX 包有对应动画，用 FBX 版本覆盖原语。
 */
const PRIMITIVE_REPLACEMENTS = {
  sitDown: 'sittingidle',/* sitDown → Sitting Idle.fbx */
  standUp: 'standup',    /* standUp → Stand Up.fbx */
};

/**
 * 动画名 → 组名。未命中落「其他」。
 * @param {string} name 动画原始名（大小写混合）
 * @returns {string} 中文组名
 */
export function animGroup(name) {
  const key = String(name ?? '').toLowerCase().replace(/[_\s-]+/g, '');
  return GROUP_MAP[key] ?? '其他';
}

/**
 * 动画名 → 是否周期动作（可无缝循环）。
 * 启发式：名字含 walk/run/idle/sneak/dance/bounce → 周期；其余 → 单次。
 * @param {string} name
 * @returns {boolean}
 */
export function isCyclicalAnim(name) {
  const key = String(name ?? '').toLowerCase();
  return /walk|run|idle|sneak|dance|bounce|breathe/.test(key);
}

/**
 * 扫一个已加载素体的 animations[]，产出元数据行。
 * 过滤掉时长 < 0.3s 的条目（Mixamo 的姿势捕获，不是真正的动画序列）。
 * key 加 `_glb` 后缀，避免与原语同名去重（方便对比后再决定保留哪个）。
 *
 * @param {object} char loadCharacter 的返回值（含 key, animations, unitComp）
 * @returns {Array<{ key: string, label: string, group: string, cyclical: boolean, source: 'glb', character: string, duration: number }>}
 */
export function scanAnimations(char) {
  const anims = char?.animations ?? [];
  if (!anims.length) return [];

  const rows = [];
  for (const a of anims) {
    const rawName = String(a.name ?? '');
    if (!rawName) continue;
    /* 时长过滤：< 0.3s 的是姿势捕获（sad_pose / sneak_pose 这类），不适合当可播放片段 */
    const duration = Number(a.duration) || 0;
    if (duration < 0.3) continue;
    /* key = 小写去分隔符 + _glb 后缀（与原语区分，方便对比） */
    const baseKey = rawName.toLowerCase().replace(/[_\s-]+/g, '_');
    const key = `${baseKey}_glb`;
    if (baseKey === 'idle' && !rigProfile(char.key).idleClips) continue;
    rows.push({
      key,
      label: rawName,
      group: animGroup(rawName),
      cyclical: isCyclicalAnim(rawName),
      source: 'glb',
      character: char.key,
      duration,
    });
  }
  return rows;
}

/**
 * 合并多份素体的扫描结果，按 key 去重（第一个胜出）。
 *
 * @param {object[]} chars loadCharacter 返回值数组
 * @returns {Array<object>} 去重后的元数据行
 */
export function buildRegistry(chars) {
  const seen = new Set();
  const out = [];
  for (const char of chars) {
    for (const row of scanAnimations(char)) {
      if (seen.has(row.key)) continue;
      seen.add(row.key);
      out.push(row);
    }
  }
  return out;
}

/**
 * 原语替代映射表：primitive key → FBX pack key。
 * hostCommands 合并词表时用这个决定哪些原语被 FBX 覆盖。
 */
export function getPrimitiveReplacements() {
  return { ...PRIMITIVE_REPLACEMENTS };
}

/**
 * 按 CHARACTER_KEYS 顺序加载有动画的素体，建注册表。
 * 这是「启动时一次性扫全库」的入口 —— 调用方负责缓存结果。
 *
 * @param {(key: string) => Promise<object>} loadFn loadCharacter 包装（注入依赖，便于测试）
 * @returns {Promise<Array<object>>} 去重后的元数据行
 */
export async function buildFullRegistry(loadFn) {
  const chars = [];
  for (const key of CHARACTER_KEYS) {
    const cfg = resolveCharacterConfig(key);
    /* 程序化骨架没有 animations；本地导入素体可能缺文件 */
    if (!cfg || cfg.procedural) continue;
    try {
      const char = await loadFn(key);
      if (char?.animations?.length) chars.push(char);
    } catch {
      /* 缺文件 / 加载失败：跳过，不当错误 */
    }
  }
  return buildRegistry(chars);
}