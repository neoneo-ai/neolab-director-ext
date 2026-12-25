/**
 * GLB 内置动画导入 —— 把 three 的 AnimationClip 转成本项目的纯数据 clip。
 *
 * ## 为什么必须显式绑定轨道
 *
 * three 的 AnimationMixer 默认用**字符串轨道名**找目标节点
 * （PropertyBinding.parseTrackName → sanitizeNodeName → 场景里按 name 查找）。
 * 但本项目的命名有三重陷阱：
 *
 *   1. GLB 节点名是 "mixamorig:Hips"（带冒号），three 的轨道名却是
 *      "mixamorigHips.position"（sanitize 掉了冒号）—— 两者本就不相等；
 *   2. 项目加载时用 normalizeBoneName 把节点名改成 "mixamorigHips"，
 *      这时字符串绑定能对上，但**只在没有重名时**成立；
 *   3. 重名节点（部分素体有两个同名骨）会被 three 加 "_1" 后缀，
 *      此时轨道名里的 sanitize 结果与实际节点名彻底错开。
 *
 * 所以这里走**显式绑定**：把轨道数据搬到我们自己的 clip 结构里，
 * 用**骨骼短名**索引，再由 player 负责把短名解析回具体骨骼对象。
 * 未命中的轨道会被记录成诊断信息，而不是静默丢失。
 */

import {
  CHANNELS,
  CHANNEL_SIZE,
  makeTrack,
  stripPrefix,
  trackDuration,
} from './clip.js';

/**
 * 从 three 的 KeyframeTrack 读取时间与值（v1 扁平形状）。
 *
 * 保留这个导出是为了「读原始数据」这件事可单测；
 * 组装成关键帧对象是 importThreeClip 的活（见 keysOf）。
 *
 * @param {object} track three 的 KeyframeTrack
 * @returns {{ times: number[], values: number[] }}
 */
export function readKeyframeData(track) {
  return {
    times: Array.from(track.times ?? [], Number),
    values: Array.from(track.values ?? [], Number),
  };
}

/**
 * 扁平 times / values → 关键帧对象数组（v2 形状）。
 *
 * GLB 逐帧烘焙的动画没有曲线概念，全部关键帧取 `opts.easing ?? null`
 * （null = 跟随文档默认曲线）。
 */
export function keysOf(times, values, channel, easing = null) {
  const size = CHANNEL_SIZE[channel] ?? 0;
  return (times ?? []).map((time, i) => ({
    time: Number(time),
    value: (values ?? []).slice(i * size, (i + 1) * size).map(Number),
    easing: easing ?? null,
  }));
}

/**
 * 轨道名 → { bone, channel }。
 *
 * 与 clip.parseTrackName 同规则，这里单独导出是为了让导入器
 * 与数据层共用一套解析（避免两处规则漂移）。
 */
function splitTrackName(name) {
  const s = String(name ?? '');
  const dot = s.lastIndexOf('.');
  if (dot <= 0) return null;
  const channel = s.slice(dot + 1);
  if (!CHANNELS.includes(channel)) return null;
  const bone = stripPrefix(s.slice(0, dot));
  if (!bone) return null;
  return { bone, channel };
}

/**
 * 把 three 的 AnimationClip 导入为纯数据 clip。
 *
 * @param {import('three').AnimationClip} threeClip
 * @param {object} [opts]
 * @param {string} [opts.id] clip 标识（缺省用 threeClip.name）
 * @param {string} [opts.name] 显示名
 * @param {string} [opts.sourceType] 来源标记（'glb' / 'recording'）
 * @param {string} [opts.sourceCharacter] 源素体 key
 * @returns {{ clip: object, diagnostics: object }}
 */
export function importThreeClip(threeClip, opts = {}) {
  const diagnostics = {
    /* 被剔除的 scale 轨道数（Mixamo 的 scale 恒为 1，无用） */
    droppedScale: 0,
    /* 命名无法解析的轨道 */
    unparsable: [],
    /* 数据长度不合法而被跳过的轨道 */
    invalid: [],
    /* 最终成功导入的轨道数 */
    imported: 0,
    /* 骨骼短名列表（去重） */
    bones: [],
  };

  const tracks = [];
  for (const t of threeClip?.tracks ?? []) {
    const parsed = splitTrackName(t.name);
    if (!parsed) {
      /* scale 通道是已知要剔除的：单独计数，不算错误 */
      if (/\.scale$/.test(String(t.name ?? ''))) diagnostics.droppedScale++;
      else diagnostics.unparsable.push(String(t.name ?? ''));
      continue;
    }
    const { times, values } = readKeyframeData(t);
    const keys = keysOf(times, values, parsed.channel, opts.easing ?? null);
    try {
      const track = makeTrack({ bone: parsed.bone, channel: parsed.channel, keys });
      tracks.push(track);
      diagnostics.imported++;
    } catch (err) {
      diagnostics.invalid.push({ name: String(t.name ?? ''), reason: err.message });
    }
  }

  diagnostics.bones = [...new Set(tracks.map((t) => t.bone))];

  /* clip 时长 = 各轨道最后一个关键帧时间的最大值（与 clip.clipDuration 同口径） */
  let duration = 0;
  for (const t of tracks) duration = Math.max(duration, trackDuration(t));
  if (!duration) duration = Number(threeClip?.duration) || 0;

  const clip = {
    id: opts.id ?? threeClip?.name ?? 'clip',
    name: opts.name ?? threeClip?.name ?? '(未命名)',
    duration,
    tracks,
    source: {
      type: opts.sourceType ?? 'glb',
      ...(opts.sourceCharacter ? { character: opts.sourceCharacter } : {}),
      ...(threeClip?.name ? { originalName: threeClip.name } : {}),
    },
  };

  return { clip, diagnostics };
}

/**
 * 把角色已加载的 GLB 内置动画批量导入。
 *
 * @param {object} char character.js 的 loadCharacter 结果
 * @returns {{ clips: object[], diagnostics: object[] }}
 */
export function importCharacterAnimations(char, { idPrefix = '' } = {}) {
  const clips = [];
  const diagnostics = [];
  for (const threeClip of char?.animations ?? []) {
    const id = idPrefix ? `${idPrefix}:${threeClip.name}` : threeClip.name;
    const { clip, diagnostics: diag } = importThreeClip(threeClip, {
      id,
      sourceCharacter: char?.key,
    });
    clips.push(clip);
    diagnostics.push({ clipId: clip.id, ...diag });
  }
  return { clips, diagnostics };
}
