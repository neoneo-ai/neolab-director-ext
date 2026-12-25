/**
 * 动画 Clip 数据模型 —— 时间轴的**纯数据**层。
 *
 * 沿用 src/pose/boneCodec.js 的规矩：**纯数据、不碰 DOM**。
 * 唯一破例：本文件经 `quaternion.js` 用到 `THREE.Quaternion` 做球面插值。
 * 手写球面插值是最容易写错的一环（最短路径 / dot≈1 退化 / 结果归一化），
 * 而 three 的实现久经考验，重造一遍不值；代价是采样函数不再是纯 JS，
 * 换来的是浏览器与 Node **共用同一实现**（同一份代码，不存在第二套编解码）。
 *
 * 浏览器端与 Node 测试必须共用同一套编解码，否则会出现
 * 「浏览器导出的时间轴脚本读不懂」。THREE 对象 ↔ 纯记录的换算在
 * src/timeline/animImport.js 与 src/timeline/player.js 里做。
 *
 * ## 数据形状（v2）
 *
 *   Clip {
 *     id: string            稳定标识（时间轴文档内唯一）
 *     name: string          显示名
 *     duration: number      秒
 *     tracks: Track[]       逐骨骼的通道
 *     poseKeys: Key[]       整体姿势关键帧（ArtCraft 的「K 帧」语义）
 *     source: { type, ... } 来源（GLB 内置 / 手工录制）
 *   }
 *
 *   Track {
 *     bone: string          骨骼**短名**（去 mixamorig 前缀），跨素体可迁移
 *     channel: 'position' | 'quaternion'
 *     keys: Key[]           关键帧，按 time 升序
 *   }
 *
 *   Key {
 *     time: number          秒
 *     value: number[]       position → [x,y,z]；quaternion → [x,y,z,w]
 *     easing: Easing|null   曲线，描述「本帧 → 下一帧」
 *   }
 *
 * `Easing` = `{ key: 'linear'|'easeIn'|'easeOut'|'easeInOut' }`
 *          | `{ custom: true, curve: [x1,y1,x2,y2] }`（CSS cubic-bezier 四数）
 *          | `null`（跟随文档的 `ease` 默认曲线）
 *
 * ## 为什么是 keys 数组，不是 times/values 两条平行数组
 *
 * ArtCraft 的时间轴关键帧是 `KeyFrame` **对象数组**，带 `lerp` / `easing` 两个逐帧字段
 * （d3-ease 曲线，存在**左侧关键帧**上，描述「从左键到右键」那一段）。
 * 要 1:1 表达「每个关键帧一条曲线」，形状必须跟着走 —— 用平行数组的话，逐帧属性靠下标对齐，
 * 插入 / 拖动 / 删除三处都要同步两个数组的同一个下标，那正是「帧数与值数不匹配」类 bug 的温床
 * （v1 的 makeTrack 有 4 条校验全在给这个形状擦屁股）。
 *
 * 折中：**存储**用关键帧对象数组（逐帧属性天然跟着帧走，不会错位）；
 * **采样**时展平成 times/values 扁平数组做二分 + 插值（性能与 v1 同级）。
 * 展平由 `trackTimes()` / `trackValuesFlat()` 统一负责，形状只在 `normalizeTrack` 一处收口。
 *
 * ## 为什么只保留 position / quaternion
 *
 * glTF 的 Mixamo 动画每个骨骼都带一条 `.scale` 通道，内容恒为 (1,1,1)。
 * 保留它有三个害处：
 *   · 体积翻倍（三条通道变六条）
 *   · 采样时把骨骼 scale 覆盖成动画值 —— 一旦某帧是 0.9995，角色就会缩一下
 *   · 与姿势系统冲突：本项目姿势只改 position / quaternion，scale 通道
 *     会在播放时把骨骼缩放动画回「绑定姿态」的值
 * 因此导入时**剔除 scale 通道**，这是刻意的行为，不是遗漏。
 *
 * ## 为什么用短名而不是节点名
 *
 * GLB 里节点名是 "mixamorig:Hips"（带冒号），three 的轨道名却是
 * "mixamorigHips.position"（PropertyBinding.sanitizeNodeName 去掉了冒号），
 * 而项目内部骨骼名是 "mixamorigHips"（normalizeBoneName 归一后）。
 * 三套命名各不相等，字符串轨道绑定（AnimationMixer 的默认行为）会失配。
 * 本项目改为**显式解析轨道目标**（见 animImport.js），并统一用短名 "Hips"
 * 存进 clip —— 与 boneCodec.js 一致，跨素体可迁移。
 */

import { DEFAULT_EASING_KEY, easeProgress, normalizeEasing, PRESET_KEYS } from './easing.js';
import { isQuatFlat, lerpFlat, quatDelta, slerpFlat } from './quaternion.js';

/** 时间轴文档格式标识（v2：关键帧对象数组 + 逐帧曲线 + 整体姿势关键帧） */
export const TIMELINE_FORMAT = '3dpose.timeline/2';
/** 可读的旧版本：导入时自动迁移（见 migrateDocument） */
export const TIMELINE_FORMATS_COMPAT = ['3dpose.timeline/1'];
/** 单个 clip 的文件扩展名 */
export const CLIP_EXT = '.clip.json';

/** 通道类型：只支持局部位移与局部旋转 */
export const CHANNELS = ['position', 'quaternion'];

/** position 是 3 分量，quaternion 是 4 分量 */
export const CHANNEL_SIZE = { position: 3, quaternion: 4 };

/** 默认帧率（用于「帧 ↔ 秒」换算与 UI 显示） */
export const DEFAULT_FPS = 30;

/**
 * 新建动画的底板时长（秒）＝ 150 帧 @30fps。
 *
 * 为什么需要底板：clip 时长原本是**纯内容驱动**（最后一个关键帧的时刻）。
 * 空动画因此时长为 0，时间轴可视跨度回落到 1 帧（见面板 viewDuration），
 * 播放头拖不出 1 帧之外 —— 「拖到 3 秒处打个关键帧」这条路是死的；
 * 而时长又只能靠关键帧撑长，于是自己把自己锁死（时长 0 → 拖不到 → 录不到 → 还是 0）。
 *
 * 底板 = **可编辑 / 可播放区间的下限**，与「内容末尾」是两个独立概念：
 *   · 录制 / 拖关键帧只会把时长顶长，永远缩不掉底板
 *   · 缩短底板必须显式（面板「底板」输入框 / 刻度尺右端把手 /「裁到内容」）
 * 副作用是底板比内容长时尾段静默（采样钳制在最后一个关键帧，姿势保持不动），
 * 所以面板把「底板 / 内容 / 尾段」三段读数都显示出来，并配一键「裁到内容」。
 */
export const DEFAULT_ANIM_DURATION = 5;

/** 视为同一时刻的容差（秒） */
export const TIME_EPS = 1e-9;

/**
 * 轨道名 → { bone, channel }。
 *
 * three 的轨道名形如 "mixamorigHips.quaternion" 或 "Hips.position"。
 * 解析规则：从末尾切出通道名，剩下的是目标名；目标名再走短名化。
 *
 * @param {string} trackName
 * @returns {{ bone: string, channel: string } | null}
 */
export function parseTrackName(trackName) {
  const name = String(trackName ?? '');
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return null;
  const channel = name.slice(dot + 1);
  if (!CHANNELS.includes(channel)) return null;
  const bone = stripPrefix(name.slice(0, dot));
  if (!bone) return null;
  return { bone, channel };
}

/**
 * 去 mixamorig 命名空间前缀 → 短名。
 * "mixamorigHips" / "mixamorig:Hips" / "mixamorig5LeftArm" → "Hips" / "Hips" / "LeftArm"
 *
 * 与 boneCodec.shortBoneName 同规则，但这里额外兼容 sanitize 后的
 * "mixamorig5LeftArm"（数字前缀紧贴短名，冒号已被 three 去掉）。
 */
export function stripPrefix(name) {
  return String(name ?? '')
    .replace(/^mixamorig\d*[:._\-]*/i, '')
    .replace(/^mixamorig/i, '');
}

/**
 * 单条关键帧规整。
 *
 * 接受 `{ time, value, easing }`，也容忍 `{ time, values }`（松散手搓）；
 * 非法（时间非有限 / 分量数不符 / 含非有限数 / 四元数形状不对）→ null 由调用方丢弃。
 */
function normalizeKey(raw, size, channel) {
  if (!raw || typeof raw !== 'object') return null;
  const time = Number(raw.time);
  if (!Number.isFinite(time)) return null;
  const value = Array.isArray(raw.value) ? raw.value : Array.isArray(raw.values) ? raw.values : null;
  if (!value || value.length !== size) return null;
  const nums = value.map(Number);
  if (!nums.every((n) => Number.isFinite(n))) return null;
  if (channel === 'quaternion' && !isQuatFlat(nums)) return null;
  return { time, value: nums, easing: normalizeEasing(raw.easing) };
}

/**
 * 轨道规整 —— **形状的唯一收口点**。
 *
 * 接受 v2 的 `keys`，也接受 v1 的 `times` / `values` 平行数组（自动迁移）。
 * 做三件事：按时间升序 → 同刻合并（后写的覆盖）→ 丢弃非法关键帧。
 *
 * @param {object} track
 * @param {object} [opts]
 * @param {boolean} [opts.strict] true = 数据不合法直接抛错（构建 / 导出路径）
 * @returns {object|null} 规整后的轨道；无合法关键帧时返回 null
 */
export function normalizeTrack(track, opts = {}) {
  const strict = opts.strict === true;
  const bone = stripPrefix(String(track?.bone ?? ''));
  const channel = track?.channel;
  const size = CHANNEL_SIZE[channel];
  if (!bone) {
    if (strict) throw new Error('normalizeTrack: 缺少骨骼名');
    return null;
  }
  if (!size) {
    if (strict) throw new Error(`normalizeTrack: 未知通道 "${channel}"（只允许 ${CHANNELS.join(' / ')}）`);
    return null;
  }

  const raw = Array.isArray(track.keys)
    ? track.keys
    : Array.isArray(track.times) && Array.isArray(track.values)
      /* v1 平行数组 → 关键帧对象（迁移路径） */
      ? track.times.map((time, i) => ({
          time,
          value: track.values.slice(i * size, (i + 1) * size),
          easing: null,
        }))
      : [];

  /* 带原始下标一起排序：同刻时「后写的覆盖」= 输入顺序靠后的赢（与 v1 同规矩） */
  const staged = [];
  raw.forEach((k, i) => {
    const nk = normalizeKey(k, size, channel);
    if (nk) staged.push({ ...nk, _order: i });
  });
  if (!staged.length) {
    if (strict) throw new Error(`轨道 ${bone}.${channel} 没有合法关键帧`);
    return null;
  }
  staged.sort((a, b) => a.time - b.time || a._order - b._order);

  const keys = [];
  for (const k of staged) {
    const prev = keys[keys.length - 1];
    if (prev && Math.abs(k.time - prev.time) < TIME_EPS) {
      prev.time = k.time;
      prev.value = k.value;
      prev.easing = k.easing;
      continue;
    }
    keys.push({ time: k.time, value: k.value, easing: k.easing });
  }
  return { bone, channel, keys };
}

/**
 * 构建一条轨道（校验 + 规整，严格模式）。
 *
 * @param {{ bone: string, channel: string, keys?: object[], times?: number[], values?: number[] }} track
 * @returns {object} 规整后的轨道
 * @throws {Error} 数据不合法
 */
export function makeTrack(track, opts = {}) {
  if (!track || typeof track !== 'object') throw new Error('makeTrack: 缺少轨道对象');
  return normalizeTrack(track, { ...opts, strict: true });
}

/** 时间数组（UI 与采样共用；返回新数组，改它不影响轨道） */
export function trackTimes(track) {
  return (track?.keys ?? []).map((k) => k.time);
}

/** 扁平值数组（v1 兼容形状：UI 按 size 切片取值） */
export function trackValuesFlat(track) {
  const size = CHANNEL_SIZE[track?.channel] ?? 0;
  const keys = track?.keys ?? [];
  const out = new Array(keys.length * size);
  let p = 0;
  for (const k of keys) for (let i = 0; i < size; i++) out[p++] = k.value[i] ?? 0;
  return out;
}

export function trackKeyCount(track) {
  return track?.keys?.length ?? 0;
}

/** 取一条关键帧（副本：UI 改动不污染数据） */
export function trackKeyAt(track, index) {
  const k = track?.keys?.[Number(index)];
  return k ? { ...k, value: [...k.value] } : null;
}

/**
 * 设置某条关键帧的曲线（不可变）。
 *
 * 曲线语义与 ArtCraft 一致：挂在**左侧关键帧**上，描述「本帧 → 下一帧」那一段。
 *
 * @param {object} track
 * @param {number} index
 * @param {object|string|null} easing null = 跟随文档默认曲线
 * @returns {object}
 */
export function trackSetEasing(track, index, easing) {
  if (!track) throw new Error('trackSetEasing: 缺少 track');
  const keys = track.keys ?? [];
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= keys.length) {
    throw new Error(`trackSetEasing: 索引越界 ${index}（轨道只有 ${keys.length} 个关键帧）`);
  }
  return { ...track, keys: keys.map((k, i) => (i === idx ? { ...k, easing: normalizeEasing(easing) } : k)) };
}

/** 轨道时长（最后一个关键帧的时间）；v1 形状（只有 times）也认，迁移中途不崩 */
export function trackDuration(track) {
  const keys = track?.keys;
  if (keys?.length) return keys[keys.length - 1].time;
  const times = track?.times;
  return times?.length ? times[times.length - 1] : 0;
}


/**
 * 插入 / 更新轨道上的单个关键帧。
 *
 * 曲线跟着新帧走：`opts.easing` 给了就用它，没给则同刻覆盖时**保留原帧曲线**
 * （姿势刷帧时不该把用户手调的曲线抹掉），新帧则取 `opts.easing ?? null`（跟随文档默认）。
 */
export function trackInsertKeyframe(track, time, value, opts = {}) {
  if (!track) throw new Error('trackInsertKeyframe: 缺少 track');
  const size = CHANNEL_SIZE[track.channel];
  if (!Array.isArray(value) || value.length !== size) {
    throw new Error(`trackInsertKeyframe: ${track.channel} 需要 ${size} 个分量，得到 ${value?.length ?? 0}`);
  }
  const t = Number(time);
  if (!Number.isFinite(t)) throw new Error('trackInsertKeyframe: 时间不是有限数');
  const nums = value.map(Number);
  if (!nums.every((n) => Number.isFinite(n))) throw new Error('trackInsertKeyframe: 数值含非有限数值');

  const keys = (track.keys ?? []).slice();
  const explicit = opts.easing !== undefined;
  const easing = normalizeEasing(opts.easing ?? null);

  let idx = keys.findIndex((k) => Math.abs(k.time - t) < TIME_EPS);
  if (idx >= 0) {
    /* 同一时刻（容差内）：覆盖该帧的值 */
    keys[idx] = { ...keys[idx], time: t, value: nums, easing: explicit ? easing : keys[idx].easing };
  } else {
    idx = keys.findIndex((k) => k.time > t);
    if (idx < 0) idx = keys.length;
    keys.splice(idx, 0, { time: t, value: nums, easing });
  }
  return { ...track, keys };
}

/**
 * 把时间吸附到帧网格（UI 拖拽 / 逐帧步进用）。
 *
 * @param {number} time 秒
 * @param {number} [fps] 帧率，默认 DEFAULT_FPS
 * @returns {number} 秒（>= 0）
 */
export function quantizeToFrame(time, fps = DEFAULT_FPS) {
  const f = Number(fps) > 0 ? Number(fps) : DEFAULT_FPS;
  const t = Number(time);
  if (!Number.isFinite(t)) return 0;
  return Math.max(0, Math.round(t * f) / f);
}

/**
 * 移动轨道上的一个关键帧到新时间。
 *
 * v2 的形状把这件事变成「改一个对象的 time 字段」：时间 / 值 / 曲线天然一体，
 * 不存在 v1「times 重排时 values 必须跟着搬」的错位风险（平行数组的 bug 温床）。
 * 落在同一时刻（TIME_EPS 内）按「后写的覆盖」合并成一条 —— 被拖动的那条算后写的。
 *
 * @param {object} track
 * @param {number} index 关键帧索引
 * @param {number} newTime 新时间（秒）
 * @returns {object} 新轨道
 */
export function trackMoveKeyframe(track, index, newTime) {
  if (!track) throw new Error('trackMoveKeyframe: 缺少 track');
  const keys = track.keys ?? [];
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= keys.length) {
    throw new Error(`trackMoveKeyframe: 索引越界 ${index}（轨道只有 ${keys.length} 个关键帧）`);
  }
  const t = Number(newTime);
  if (!Number.isFinite(t)) throw new Error('trackMoveKeyframe: 时间不是有限数');

  const LAST = Number.MAX_SAFE_INTEGER;
  const staged = keys.map((k, i) => ({
    time: i === idx ? t : k.time,
    value: k.value,
    easing: k.easing,
    _order: i === idx ? LAST : i,
  }));
  staged.sort((a, b) => a.time - b.time || a._order - b._order);

  const out = [];
  for (const k of staged) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(k.time - prev.time) < TIME_EPS) {
      prev.time = k.time;
      prev.value = k.value;
      prev.easing = k.easing;
      continue;
    }
    out.push({ time: k.time, value: k.value, easing: k.easing });
  }
  return { ...track, keys: out };
}

/**
 * 删除轨道上的一个关键帧。
 *
 * @param {object} track
 * @param {number} index 关键帧索引
 * @returns {object|null} 新轨道；轨道删空时返回 null（由调用方移除整条轨道）
 */
export function trackRemoveKeyframe(track, index) {
  if (!track) throw new Error('trackRemoveKeyframe: 缺少 track');
  const keys = (track.keys ?? []).slice();
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= keys.length) {
    throw new Error(`trackRemoveKeyframe: 索引越界 ${index}（轨道只有 ${keys.length} 个关键帧）`);
  }
  if (keys.length === 1) return null;
  keys.splice(idx, 1);
  return { ...track, keys };
}

/**
 * clip 时长 = max(内容末尾, 底板 minDuration)。
 *
 * 注意入参是 **clip**（含 tracks），不是轨道 —— 与 trackDuration 区分开，
 * 避免「把 clip 当轨道取 times」这类张冠李戴（track.duration 会恒为 0）。
 *
 * 底板只抬不压：录制 / 拖帧只会把时长顶长，缩不掉用户设定的编辑区间。
 *
 * @param {object} clip
 * @returns {number} 秒
 */
export function clipDuration(clip) {
  let d = Math.max(clipContentEnd(clip), floorOf(clip?.minDuration));
  /* 无轨道 / 无底板（老数据只有 duration）时兜底，保证老形状仍给得出长度 */
  if (!d) d = Number(clip?.duration) || 0;
  return d;
}

/** 内容末尾 = 关键帧真正覆盖到的最后一刻（逐骨骼轨道 + 整体姿势关键帧，不含底板） */
export function clipContentEnd(clip) {
  let d = 0;
  for (const t of clip?.tracks ?? []) d = Math.max(d, trackDuration(t));
  /* 整体姿势关键帧也能撑长 clip：只录 K 帧、没有逐骨骼轨道的 clip 同样要能播 */
  const pk = clip?.poseKeys;
  if (pk?.length) d = Math.max(d, pk[pk.length - 1].time);
  return d;
}

/**
 * 底板时长规整：非负有限数 + 按帧量化（底板落在整帧上，时间码才读得准）。
 * 非法（NaN / 负数 / 字符串）→ 0 = 没有底板。
 *
 * @param {number} seconds
 * @param {number} [fps]
 * @returns {number} 秒（>= 0）
 */
export function floorOf(seconds, fps = DEFAULT_FPS) {
  const n = Number(seconds);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return quantizeToFrame(n, fps);
}

/**
 * 设定底板时长（不可变；时长随之重算）。
 *
 * @param {object} clip
 * @param {number} seconds 秒；0 = 取消底板（回到纯内容驱动）
 * @param {object} [opts]
 * @param {number} [opts.fps] 量化帧率
 * @returns {object} 新 clip
 * @throws {Error} 底板时长非法（负数 / 非有限数）
 */
export function setClipMinDuration(clip, seconds, opts = {}) {
  if (!clip) throw new Error('setClipMinDuration: 缺少 clip');
  const n = Number(seconds);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`setClipMinDuration: 底板时长必须是非负有限秒数，得到 ${seconds}`);
  }
  const out = { ...clip, minDuration: floorOf(n, opts.fps) };
  out.duration = clipDuration(out);
  return out;
}

/**
 * 底板裁到内容末尾：把「底板比内容长」的那段静默尾段消掉。
 * 内容也是空（没关键帧）→ 底板归 0。
 *
 * @param {object} clip
 * @param {object} [opts]
 * @param {number} [opts.fps]
 * @returns {object} 新 clip
 */
export function trimClipToContent(clip, opts = {}) {
  if (!clip) throw new Error('trimClipToContent: 缺少 clip');
  return setClipMinDuration(clip, clipContentEnd(clip), opts);
}

/**
 * 采样一条轨道：position 逐分量 lerp；**quaternion 走 slerp**（本项目存的就是骨骼四元数）。
 *
 * 段内进度先经曲线：`easing` 挂在**左侧关键帧**上（ArtCraft 语义 —— 曲线描述
 * 「从左键走到右键」那一段）。曲线输出夹在 [0,1]，所以四元数永远不会过冲。
 *
 * 超出轨道时长时**钳制**到端点（不是循环）—— 循环是 clip 层的语义，
 * 由 player 决定，不该藏在采样器里。
 *
 * @param {object} track
 * @param {number} time 秒
 * @param {number[]} out 长度 = CHANNEL_SIZE[channel] 的输出数组（可省略）
 * @param {object} [opts]
 * @param {object|string|null} [opts.easing] 关键帧未指定曲线时的兜底（文档的 doc.ease）
 * @returns {number[]}
 */
export function sampleTrack(track, time, out = null, opts = {}) {
  const channel = track?.channel;
  const size = CHANNEL_SIZE[channel];
  const result = out ?? new Array(size).fill(0);
  const keys = track?.keys ?? [];
  if (!keys.length) return result;

  const fallback = opts.easing ?? null;
  const t = Number(time);
  if (!Number.isFinite(t) || t <= keys[0].time) {
    const v = keys[0].value;
    for (let i = 0; i < size; i++) result[i] = v[i] ?? 0;
    return result;
  }
  const last = keys.length - 1;
  if (t >= keys[last].time) {
    const v = keys[last].value;
    for (let i = 0; i < size; i++) result[i] = v[i] ?? 0;
    return result;
  }

  /* 二分找区间 [lo, hi]（关键帧已按 time 升序，由 normalizeTrack 保证） */
  let lo = 0;
  let hi = last;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (keys[mid].time <= t) lo = mid;
    else hi = mid;
  }
  const a = keys[lo];
  const b = keys[hi];
  const span = b.time - a.time;
  const raw = span > TIME_EPS ? (t - a.time) / span : 0;
  const progress = easeProgress(a.easing ?? fallback, raw);

  if (channel === 'quaternion') return slerpFlat(a.value, b.value, progress, result);

  for (let i = 0; i < size; i++) {
    result[i] = (a.value[i] ?? 0) + ((b.value[i] ?? 0) - (a.value[i] ?? 0)) * progress;
  }
  return result;
}

/**
 * 采样整个 clip：返回 { bone: { position, quaternion } }。
 *
 * v2 合并规则 —— **整体姿势垫底，通道关键帧覆盖**（与 ArtCraft 的
 * 「K 帧 + 逐骨骼轨道」同构）：
 *   · `poseKeys` 在 time 处插值出整体姿势（姿势时录的 K 帧）；
 *   · 逐骨骼通道关键帧覆盖对应分量 —— quaternion 轨道覆盖旋转、position 轨道覆盖位移；
 *   · 没有轨道的骨骼沿用整体姿势。
 * 「在一段走路动画上单独摆一只手」就是这么落地的：手部轨道覆盖，其余骨骼跟着 K 帧走。
 *
 * @param {object} clip
 * @param {number} time
 * @param {object} [opts]
 * @param {object|string|null} [opts.easing] 曲线兜底（文档的 doc.ease）
 * @param {string[]} [opts.bones] 只要这些骨骼（播放时按可摆姿势骨骼过滤）
 * @returns {Record<string, {position?: number[], quaternion?: number[]}>}
 */
export function sampleClip(clip, time, opts = {}) {
  const wanted = opts.bones ? new Set(opts.bones) : null;
  const out = poseAt(clip, time, opts);
  for (const track of clip?.tracks ?? []) {
    if (wanted && !wanted.has(track.bone)) continue;
    const bucket = (out[track.bone] ??= {});
    bucket[track.channel] = sampleTrack(track, time, null, opts);
  }
  return out;
}

// ════════════════════════════════════════════════════════════
// 整体姿势关键帧（poseKeys）—— ArtCraft 的「K 帧」
// ════════════════════════════════════════════════════════════

/**
 *   PoseKey {
 *     time: number
 *     pose: { [bone短名]: { position?: [x,y,z], quaternion?: [x,y,z,w] } }   绝对局部变换
 *     easing: Easing|null
 *   }
 *
 * 分工：poseKeys 的粒度是**姿势**（整副骨架在这一刻的样子），
 * tracks 的粒度是**骨骼 × 通道**。两者共用同一条播放头，骨骼级覆盖姿势级（见 sampleClip）。
 *
 * 「姿势是否相同」用四元数角距离（quatDelta）判定，不用逐分量比较 ——
 * 同一旋转有 q 与 -q 两种写法，逐分量比较会把「同一个姿势」误判成新姿势。
 */

/** 判定「同一姿势」的阈值：旋转角距离 / 位移（米） */
export const POSE_SAME_QUAT_DELTA = 1e-6;
export const POSE_SAME_POS_DELTA = 1e-6;

/** 单条整体姿势关键帧规整（非法 → null） */
function normalizePoseKey(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const time = Number(raw.time);
  if (!Number.isFinite(time)) return null;
  const src = raw.pose ?? raw.value;
  if (!src || typeof src !== 'object' || Array.isArray(src)) return null;
  const pose = {};
  for (const [name, rec] of Object.entries(src)) {
    const bone = stripPrefix(name);
    if (!bone || !rec || typeof rec !== 'object') continue;
    const entry = {};
    if (Array.isArray(rec.position)) {
      const p = rec.position.map(Number);
      if (p.length === 3 && p.every((n) => Number.isFinite(n))) entry.position = p;
    }
    if (Array.isArray(rec.quaternion)) {
      const q = rec.quaternion.map(Number);
      if (isQuatFlat(q)) entry.quaternion = q;
    }
    if (Object.keys(entry).length) pose[bone] = entry;
  }
  if (!Object.keys(pose).length) return null;
  /* 骨骼名排序：同一份姿势在任何环境下都序列化出同一串字节（哈希稳定） */
  const sorted = {};
  for (const bone of Object.keys(pose).sort()) sorted[bone] = pose[bone];
  return { time, pose: sorted, easing: normalizeEasing(raw.easing) };
}

/** 整体姿势关键帧列表规整（升序 + 同刻合并 + 去非法） */
export function normalizePoseKeys(keys) {
  const staged = [];
  (Array.isArray(keys) ? keys : []).forEach((k, i) => {
    const nk = normalizePoseKey(k);
    if (nk) staged.push({ ...nk, _order: i });
  });
  staged.sort((a, b) => a.time - b.time || a._order - b._order);
  const out = [];
  for (const k of staged) {
    const prev = out[out.length - 1];
    if (prev && Math.abs(k.time - prev.time) < TIME_EPS) {
      prev.time = k.time;
      prev.pose = k.pose;
      prev.easing = k.easing;
      continue;
    }
    out.push({ time: k.time, pose: k.pose, easing: k.easing });
  }
  return out;
}

export function poseKeyTimes(clip) {
  return (clip?.poseKeys ?? []).map((k) => k.time);
}

export function poseKeyCount(clip) {
  return clip?.poseKeys?.length ?? 0;
}

/** 取一条整体姿势关键帧（深一层副本：UI 改动不污染数据） */
export function poseKeyAt(clip, index) {
  const k = clip?.poseKeys?.[Number(index)];
  if (!k) return null;
  const pose = {};
  for (const [bone, rec] of Object.entries(k.pose)) {
    /* 数组也要复制：UI 改一条 K 帧的分量不得污染 clip 数据 */
    const copy = {};
    if (Array.isArray(rec.position)) copy.position = [...rec.position];
    if (Array.isArray(rec.quaternion)) copy.quaternion = [...rec.quaternion];
    pose[bone] = copy;
  }
  return { time: k.time, pose, easing: k.easing };
}

/**
 * 两份整体姿势的差异量级：最大旋转角距离（quatDelta）+ 最大位移。只比两边都有的骨骼。
 *
 * @returns {{ quat: number, pos: number, bones: number }}
 */
export function poseRecordsDelta(a, b) {
  let quat = 0;
  let pos = 0;
  let bones = 0;
  for (const [bone, ra] of Object.entries(a ?? {})) {
    const rb = b?.[bone];
    if (!rb) continue;
    bones++;
    if (ra.quaternion && rb.quaternion) quat = Math.max(quat, quatDelta(ra.quaternion, rb.quaternion));
    if (ra.position && rb.position) {
      pos = Math.max(pos, Math.hypot(ra.position[0] - rb.position[0], ra.position[1] - rb.position[1], ra.position[2] - rb.position[2]));
    }
  }
  return { quat, pos, bones };
}

/** 两份姿势是否算同一姿势（q 与 -q 写法不同也算相同） */
export function isSamePose(a, b) {
  const d = poseRecordsDelta(a, b);
  return d.quat <= POSE_SAME_QUAT_DELTA && d.pos <= POSE_SAME_POS_DELTA;
}

/**
 * 在 time 处插值出整体姿势（poseKeys 采样）。
 *
 * 端点钳制；单帧直接返回；逐骨骼插值（旋转 slerp、位移 lerp）。
 * 只出现在一侧的骨骼照该侧取值 —— 「从这一刻才开始动的骨骼」不该被抹掉。
 *
 * @param {object} clip
 * @param {number} time
 * @param {object} [opts]
 * @param {string[]} [opts.bones] 只要这些骨骼
 * @param {object|string|null} [opts.easing] 曲线兜底
 */
export function poseAt(clip, time, opts = {}) {
  const keys = clip?.poseKeys ?? [];
  const out = {};
  if (!keys.length) return out;
  const wanted = opts.bones ? new Set(opts.bones) : null;

  const t = Number(time);
  let a = keys[0];
  let b = keys[0];
  let progress = 0;
  if (keys.length > 1 && Number.isFinite(t) && t > keys[0].time) {
    const last = keys.length - 1;
    if (t >= keys[last].time) {
      a = keys[last];
      b = keys[last];
      progress = 1;
    } else {
      let lo = 0;
      let hi = last;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (keys[mid].time <= t) lo = mid;
        else hi = mid;
      }
      a = keys[lo];
      b = keys[hi];
      const span = b.time - a.time;
      progress = easeProgress(a.easing ?? opts.easing ?? null, span > TIME_EPS ? (t - a.time) / span : 0);
    }
  }

  for (const bone of new Set([...Object.keys(a.pose), ...Object.keys(b?.pose ?? {})])) {
    if (wanted && !wanted.has(bone)) continue;
    const ra = a.pose?.[bone];
    const rb = b?.pose?.[bone];
    const rec = {};
    if (ra?.quaternion && rb?.quaternion) rec.quaternion = slerpFlat(ra.quaternion, rb.quaternion, progress);
    else if (ra?.quaternion) rec.quaternion = [...ra.quaternion];
    else if (rb?.quaternion) rec.quaternion = [...rb.quaternion];
    const pa = ra?.position;
    const pb = rb?.position;
    if (pa && pb) rec.position = lerpFlat(pa, pb, progress);
    else if (pa) rec.position = [...pa];
    else if (pb) rec.position = [...pb];
    if (Object.keys(rec).length) out[bone] = rec;
  }
  return out;
}

/**
 * 记录一条整体姿势关键帧。
 *
 * 重复姿势**不入库**（返回 reason）：播放头每帧刷记录时，静止段会堆出一串
 * 一模一样的 K 帧，把时间轴糊满、也让白白变大的数据进入哈希。
 *
 * @param {object} clip
 * @param {number} time
 * @param {Record<string, {position?, quaternion?}>} pose
 * @param {object} [opts]
 * @param {object|string|null} [opts.easing] 曲线（挂在左帧上）
 * @param {boolean} [opts.force] true = 跳过重复检测
 * @returns {{ clip: object, added: boolean, reason: string }}
 */
export function recordPoseKey(clip, time, pose, opts = {}) {
  if (!clip) throw new Error('recordPoseKey: 缺少 clip');
  const key = normalizePoseKey({ time, pose, easing: opts.easing });
  if (!key) return { clip, added: false, reason: '姿势数据为空或不合法' };

  const keys = normalizePoseKeys(clip.poseKeys ?? []);
  if (opts.force !== true) {
    /* 与时间上最近的左右两帧比较 */
    let idx = keys.findIndex((k) => k.time >= key.time);
    if (idx < 0) idx = keys.length;
    for (const n of [keys[idx - 1], keys[idx]].filter(Boolean)) {
      if (!isSamePose(n.pose, key.pose)) continue;
      if (Math.abs(n.time - key.time) < TIME_EPS) {
        /* 同刻：显式覆盖这一刻 */
        n.pose = key.pose;
        if (opts.easing !== undefined) n.easing = normalizeEasing(opts.easing);
        return { clip: { ...clip, poseKeys: keys }, added: true, reason: '已覆盖同刻的姿势关键帧' };
      }
      return { clip, added: false, reason: '与相邻姿势关键帧相同，已跳过' };
    }
  }
  keys.push(key);
  keys.sort((x, y) => x.time - y.time);
  return { clip: { ...clip, poseKeys: keys }, added: true, reason: '' };
}

/** 删除一条整体姿势关键帧（返回新 clip；删空后 poseKeys 为空数组） */
export function removePoseKey(clip, index) {
  if (!clip) throw new Error('removePoseKey: 缺少 clip');
  const keys = (clip.poseKeys ?? []).slice();
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= keys.length) {
    throw new Error(`removePoseKey: 索引越界 ${index}（只有 ${keys.length} 个姿势关键帧）`);
  }
  keys.splice(idx, 1);
  return { ...clip, poseKeys: keys };
}

/** 设置整体姿势关键帧的曲线 */
export function poseKeySetEasing(clip, index, easing) {
  if (!clip) throw new Error('poseKeySetEasing: 缺少 clip');
  const keys = (clip.poseKeys ?? []).slice();
  const idx = Number(index);
  if (!Number.isInteger(idx) || idx < 0 || idx >= keys.length) {
    throw new Error(`poseKeySetEasing: 索引越界 ${index}（只有 ${keys.length} 个姿势关键帧）`);
  }
  keys[idx] = { ...keys[idx], easing: normalizeEasing(easing) };
  return { ...clip, poseKeys: keys };
}

/**
 * clip 的骨骼列表（去重、短名）：逐骨骼轨道 + 整体姿势关键帧都算。
 */
export function clipBones(clip) {
  const set = new Set((clip?.tracks ?? []).map((t) => t.bone));
  for (const k of clip?.poseKeys ?? []) for (const bone of Object.keys(k.pose ?? {})) set.add(bone);
  return [...set];
}

/** clip 摘要 —— UI 用的一行信息（不含轨道数据） */
export function summarizeClip(clip) {
  const tracks = clip?.tracks ?? [];
  let keyCount = 0;
  for (const t of tracks) keyCount += t.keys?.length ?? t.times?.length ?? 0;
  return {
    id: clip?.id ?? '',
    name: clip?.name ?? '(未命名)',
    duration: clipDuration(clip),
    minDuration: floorOf(clip?.minDuration),
    contentEnd: clipContentEnd(clip),
    bones: clipBones(clip).length,
    tracks: tracks.length,
    keyCount,
    poseKeys: clip?.poseKeys?.length ?? 0,
    source: clip?.source?.type ?? 'unknown',
  };
}

// ════════════════════════════════════════════════════════════
// 时间轴文档：多泳道 + 共享播放头
// ════════════════════════════════════════════════════════════

/**
 * 一个时间轴文档（对应 ArtCraft 的 Timeline / 多泳道剪辑）。
 *
 * 决策：**一个时间轴驱动所有角色**。
 * 文档里每个泳道（lane）绑定一个 clip；所有在场角色共用同一个播放头
 * （playhead），因此「角色 A 走、角色 B 挥手」是天然可表达的 ——
 * 只要两条泳道的 clip 时长不同，靠 start / offset 错开即可。
 *
 *   Document {
 *     format: '3dpose.timeline/2'
 *     id: string
 *     name: string
 *     fps: number
 *     duration: number          文档总长（秒）
 *     ease: Easing              文档默认曲线（关键帧未指定曲线时用它）
 *     clips: Clip[]
 *     lanes: Lane[]
 *     meta: { ... }
 *     integrity: { hash }
 *   }
 *
 *   Lane {
 *     id: string
 *     name: string
 *     clipId: string | null     指向 clips 表
 *     start: number             泳道在时间轴上的起点（秒）
 *     offset: number            播放头相对 clip 起点的偏移（秒）
 *     loop: boolean
 *     speed: number             播放速率倍率
 *     muted: boolean            只影响本泳道
 *     solo: boolean
 *   }
 */
export const DEFAULT_LANE_HEIGHT = 44;

/**
 * 新建空文档。
 *
 * `ease` = 文档默认曲线（ArtCraft 的默认曲线语义：新关键帧没显式指定曲线时跟随它）。
 */
export function createDocument({ id = 'timeline', name = '时间轴', fps = DEFAULT_FPS, ease = DEFAULT_EASING_KEY } = {}) {
  return {
    format: TIMELINE_FORMAT,
    id,
    name,
    fps,
    duration: 0,
    ease: normalizeEasing(ease) ?? normalizeEasing(DEFAULT_EASING_KEY),
    clips: [],
    lanes: [],
    meta: { createdAt: null },
  };
}

/**
 * 文档校验：只判定「能不能安全加载」，不做合理性判断。
 *
 * @returns {{ ok: boolean, errors: string[], warnings: string[] }}
 */
export function validateDocument(doc) {
  const errors = [];
  const warnings = [];
  if (!doc || typeof doc !== 'object') {
    return { ok: false, errors: ['不是对象'], warnings };
  }
  if (doc.format !== TIMELINE_FORMAT && !TIMELINE_FORMATS_COMPAT.includes(doc.format)) {
    errors.push(`格式标识不符：期望 ${TIMELINE_FORMAT}，实际 ${doc.format ?? '(缺失)'}`);
  }
  if (doc.ease !== undefined && doc.ease !== null && !normalizeEasing(doc.ease)) {
    errors.push(`ease 曲线非法（预设 ${PRESET_KEYS.join(' / ')} 或 { custom, curve }）`);
  }
  if (!Array.isArray(doc.clips)) {
    errors.push('clips 必须是数组');
  } else {
    const ids = new Set();
    doc.clips.forEach((c, i) => {
      if (!c || typeof c !== 'object') {
        errors.push(`clips[${i}]: 不是对象`);
        return;
      }
      if (!c.id) errors.push(`clips[${i}]: 缺少 id`);
      else if (ids.has(c.id)) errors.push(`clips[${i}]: id 重复（${c.id}）`);
      else ids.add(c.id);
      if (!Array.isArray(c.tracks)) {
        errors.push(`clips[${i}]: tracks 必须是数组`);
        return;
      }
      for (const t of c.tracks) {
        if (!t || typeof t !== 'object') {
          errors.push(`clips[${i}]: 轨道不是对象`);
          continue;
        }
        if (!CHANNELS.includes(t.channel)) {
          errors.push(`clips[${i}]: 轨道 ${t.bone} 通道非法（${t.channel}）`);
          continue;
        }
        const size = CHANNEL_SIZE[t.channel];
        if (Array.isArray(t.keys)) {
          t.keys.forEach((k, ki) => {
            const where = `clips[${i}]: 轨道 ${t.bone}.${t.channel} 关键帧[${ki}]`;
            if (!k || typeof k !== 'object') {
              errors.push(`${where} 不是对象`);
              return;
            }
            if (!Number.isFinite(Number(k.time))) errors.push(`${where} 时间非法`);
            const v = Array.isArray(k.value) ? k.value : null;
            if (!v || v.length !== size) errors.push(`${where} 分量数应为 ${size}`);
            else if (!v.every((n) => Number.isFinite(Number(n)))) errors.push(`${where} 含非有限数值`);
            if (k.easing != null && !normalizeEasing(k.easing)) errors.push(`${where} 曲线非法`);
          });
        } else if (Array.isArray(t.times) && Array.isArray(t.values)) {
          /* v1 形状：合法（导入即迁移成 keys） */
          if (t.times.length !== t.values.length / size) {
            errors.push(`clips[${i}]: 轨道 ${t.bone}.${t.channel} 长度不匹配`);
          }
        } else {
          errors.push(`clips[${i}]: 轨道 ${t.bone}.${t.channel} 缺 keys`);
        }
      }
      /* 底板时长：只在字段存在时校验（老文件没这个字段是合法的） */
      if (c.minDuration !== undefined) {
        const md = Number(c.minDuration);
        if (!Number.isFinite(md) || md < 0) {
          errors.push(`clips[${i}]: minDuration（底板）必须是非负有限秒数`);
        }
      }
      if (c.poseKeys !== undefined) {
        if (!Array.isArray(c.poseKeys)) {
          errors.push(`clips[${i}]: poseKeys 必须是数组`);
        } else {
          c.poseKeys.forEach((k, ki) => {
            const where = `clips[${i}]: 姿势关键帧[${ki}]`;
            if (!k || typeof k !== 'object') {
              errors.push(`${where} 不是对象`);
              return;
            }
            if (!Number.isFinite(Number(k.time))) errors.push(`${where} 时间非法`);
            if (!k.pose || typeof k.pose !== 'object' || Array.isArray(k.pose)) {
              errors.push(`${where} 缺 pose`);
              return;
            }
            for (const [bone, rec] of Object.entries(k.pose)) {
              if (!rec || typeof rec !== 'object') {
                errors.push(`${where} ${bone} 记录不是对象`);
                continue;
              }
              if (rec.position !== undefined && !(rec.position.length === 3 && rec.position.every((n) => Number.isFinite(Number(n))))) {
                errors.push(`${where} ${bone} position 非法`);
              }
              if (rec.quaternion !== undefined && !isQuatFlat((rec.quaternion ?? []).map(Number))) {
                errors.push(`${where} ${bone} quaternion 非法`);
              }
            }
            if (k.easing != null && !normalizeEasing(k.easing)) errors.push(`${where} 曲线非法`);
          });
        }
      }
    });
  }
  if (!Array.isArray(doc.lanes)) {
    errors.push('lanes 必须是数组');
  } else {
    const clipIds = new Set((doc.clips ?? []).map((c) => c?.id));
    doc.lanes.forEach((l, i) => {
      if (!l || typeof l !== 'object') {
        errors.push(`lanes[${i}]: 不是对象`);
        return;
      }
      if (l.clipId && !clipIds.has(l.clipId)) {
        errors.push(`lanes[${i}]: 引用了不存在的 clip（${l.clipId}）`);
      }
      if (l.start !== undefined && !Number.isFinite(l.start)) {
        errors.push(`lanes[${i}]: start 必须是有限数值`);
      }
      if (l.speed !== undefined && !(Number.isFinite(l.speed) && l.speed !== 0)) {
        errors.push(`lanes[${i}]: speed 必须是有限非零数值`);
      }
    });
  }
  if (doc.duration !== undefined && !Number.isFinite(doc.duration)) {
    errors.push('duration 必须是有限数值');
  }
  return { ok: errors.length === 0, errors, warnings };
}

/**
 * 重算文档时长 = max(各泳道占用到的末尾)。
 *
 * 泳道占用区间 = [start, start + clipDuration / speed]。
 */
export function recomputeDuration(doc) {
  const clips = new Map((doc?.clips ?? []).map((c) => [c.id, c]));
  let max = 0;
  for (const lane of doc?.lanes ?? []) {
    const clip = lane.clipId ? clips.get(lane.clipId) : null;
    if (!clip) continue;
    const d = clipDuration(clip) / (lane.speed || 1);
    max = Math.max(max, (lane.start || 0) + d);
  }
  doc.duration = max;
  return max;
}

/**
 * 泳道在当前播放头位置对应的 clip 局部时间。
 *
 * 泳道从 start 时刻开始播放 clip 的 offset 位置；播放头 speed 倍速前进。
 *
 * @param {object} lane
 * @param {number} playhead 全局播放头（秒）
 * @returns {number | null} clip 内的时间；不在泳道范围内时返回 null
 */
export function laneTimeAt(lane, playhead) {
  if (!lane || lane.clipId === null || lane.clipId === undefined) return null;
  const start = lane.start || 0;
  const speed = lane.speed || 1;
  const local = (playhead - start) * speed + (lane.offset || 0);
  return local < 0 ? null : local;
}

/**
 * 泳道是否在播放头处「有内容」。
 *
 * 考虑 clip 长度与 loop：非循环泳道在播完 clip 后就结束（返回 false）。
 */
export function laneActiveAt(lane, playhead, clipDurationSec) {
  if (!lane) return false;
  if (lane.muted) return false;
  const local = laneTimeAt(lane, playhead);
  if (local === null) return false;
  if (lane.loop) return true;
  return local <= clipDurationSec + 1e-9;
}

/**
 * 泳道占用区间（UI 画色块用）。
 */
export function laneSpan(lane, clipDurationSec) {
  const speed = Math.abs(lane?.speed || 1);
  const d = clipDurationSec / speed;
  const start = lane?.start || 0;
  return { start, end: start + d };
}

/**
 * 新建泳道。
 */
export function makeLane({
  id,
  name = '泳道',
  clipId = null,
  instId = null,
  start = 0,
  offset = 0,
  loop = false,
  speed = 1,
  muted = false,
  solo = false,
} = {}) {
  return { id, name, clipId, instId, start, offset, loop, speed, muted, solo };
}

/**
 * 文档的 canonical JSON（哈希用，键序无关）。
 * 复用 boneCodec 的 canonJSON 规则，保持整个项目的指纹口径一致。
 */
export function canonTimeline(v) {
  if (v === null) return 'null';
  const t = typeof v;
  if (t === 'number') {
    const r = Number(Number(v).toFixed(9));
    return JSON.stringify(r === 0 ? 0 : r);
  }
  if (t === 'string' || t === 'boolean') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonTimeline).join(',')}]`;
  if (t === 'object') {
    const keys = Object.keys(v).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonTimeline(v[k])}`).join(',')}}`;
  }
  return 'null';
}

/**
 * 文档哈希（覆盖除 integrity 外的全部内容）。
 */
export function hashDocument(doc) {
  const { integrity, ...rest } = doc ?? {};
  let h = 0x811c9dc5;
  const s = canonTimeline(rest);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * 给文档打上 integrity 哈希。
 */
export function sealDocument(doc) {
  doc.integrity = { hash: hashDocument(doc) };
  return doc;
}

/**
 * clip 规整 / 迁移：轨道形状收口 + 补 poseKeys + 重算时长。
 * 非法轨道直接丢弃（导入路径要能容忍脏数据，诊断信息留给上层）。
 */
export function migrateClip(clip) {
  const tracks = (clip?.tracks ?? []).map((t) => normalizeTrack(t)).filter(Boolean);
  const poseKeys = normalizePoseKeys(clip?.poseKeys ?? []);
  const out = { ...clip, tracks, poseKeys };
  /* 底板透传（老 clip 没这个字段就**不新增**：导出字节与哈希口径保持不变）。
     非法值归 0 = 没有底板，导入脏数据不该把时长撑成 NaN。 */
  if (clip?.minDuration !== undefined) out.minDuration = floorOf(clip.minDuration);
  out.duration = clipDuration(out);
  return out;
}

/**
 * 文档迁移：旧格式（v1 平行数组）→ 当前格式（v2 关键帧对象 + 曲线 + poseKeys）。
 *
 * 迁移**不保留旧 integrity 哈希** —— 内容变了，旧哈希对新内容没有意义；
 * 导出时会用 v2 的 canonical 形式重新打封（见 documentToText）。
 *
 * @param {object} doc
 * @param {object} [opts]
 * @param {object|string|null} [opts.ease] 覆盖文档默认曲线
 * @returns {object} 迁移后的文档（format = TIMELINE_FORMAT）
 */
export function migrateDocument(doc, opts = {}) {
  if (!doc || typeof doc !== 'object') return doc;
  const out = { ...doc, format: TIMELINE_FORMAT };
  out.ease = opts.ease !== undefined ? normalizeEasing(opts.ease) ?? normalizeEasing(DEFAULT_EASING_KEY) : normalizeEasing(doc.ease) ?? normalizeEasing(DEFAULT_EASING_KEY);
  if (Array.isArray(out.clips)) out.clips = out.clips.map((c) => migrateClip(c));
  if (out.integrity !== undefined) delete out.integrity;
  return out;
}

/** 文档是否需要迁移（旧格式 / 缺 ease / 轨道仍是平行数组） */
export function documentNeedsMigration(doc) {
  if (!doc || typeof doc !== 'object') return false;
  if (doc.format !== TIMELINE_FORMAT) return true;
  if (doc.ease === undefined) return true;
  for (const c of doc.clips ?? []) {
    if (!Array.isArray(c?.poseKeys)) return true;
    for (const t of c?.tracks ?? []) {
      if (!Array.isArray(t?.keys)) return true;
    }
  }
  return false;
}

/**
 * 文档 → JSON 文本（带哈希）。
 */
export function documentToText(doc) {
  const copy = { ...doc };
  delete copy.integrity;
  return JSON.stringify(sealDocument(copy), null, 2);
}

/**
 * JSON 文本 → 文档（校验 + 迁移 + 哈希比对）。
 *
 * v1 文件在这里会被迁移成 v2：轨道变关键帧对象、补上 ease / poseKeys，
 * 旧哈希作废（迁移后的内容要用 v2 口径重新打封）。
 *
 * @returns {{ ok: boolean, document: object|null, errors: string[], warnings: string[], changed: boolean, migrated: boolean }}
 */
export function parseDocument(text) {
  let obj = null;
  try {
    obj = JSON.parse(String(text));
  } catch (err) {
    return {
      ok: false,
      document: null,
      errors: [`不是合法 JSON：${err.message}`],
      warnings: [],
      changed: false,
      migrated: false,
    };
  }
  const res = validateDocument(obj);
  const changed = !!obj?.integrity?.hash && obj.integrity.hash !== hashDocument(obj);
  if (changed) res.warnings.push('integrity.hash 与内容不符：文件被手工修改过');
  if (!res.ok) return { ...res, document: null, changed, migrated: false };

  const migrated = documentNeedsMigration(obj);
  const doc = migrated ? migrateDocument(obj) : obj;
  if (migrated) {
    res.warnings.push(`已从 ${obj.format ?? '(无格式标识)'} 迁移到 ${TIMELINE_FORMAT}：轨道改为关键帧对象，补上 ease / poseKeys`);
    /* 迁移后按 v2 口径重算哈希：与迁移前内容一致则视为「内容未变」 */
    res.changed = false;
    res.migrated = true;
  }
  return { ...res, document: doc, changed: migrated ? false : changed, migrated };
}
