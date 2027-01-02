/**
 * 脚本动画 —— 「LLM 的动作意图」到「时间轴关键帧」的本地展开器。
 *
 * 存在的理由：让模型写骨骼数值等于让它同时懂骨架名、单位与轴向，写错了没人兜底。
 * 这一层只吃动作名与几个参数，展开过程是确定性的（同拍必同果），也不需要视频生成模型。
 * 动作名的解析（中文词 → 哪个源）在宿主 Neo Studio 做，这里只认已经解析好的源。
 *
 * 展开口径（宿主命令 timeline/script 按这个跑，改动前必读）：
 *   · 预设 / 库姿态是静态源：这一拍只写「末尾那一帧」，曲线交给 easing 关键帧。
 *   · 动作原语是曲线已烘进姿态的密帧：密帧之间一律 linear，别和贝塞尔混，混了角色会抖。
 *   · 一帧姿态 = 各骨骼的绝对局部变换（由宿主从画布取），关节限幅与解穿由控制器做完。
 *   · move（根运动）与道具轨同属旁路通道：基准位不进 clip，rootTrackAt 按时刻现算，
 *     宿主跟着播放头平移 / 旋转 holder —— 页面刷新即失，道具轨同款口径。
 */

import { slerpFlat, lerpFlat, clamp01 } from './quaternion.js';
import { qMul, qFromAxis, qNorm, toRad } from '../pose/jointLimits.js';
import { MOTION, motionPose } from '../motion/primitives.js';
import { FLIGHT_AXES, FLIGHT_DISTANCES } from '../core/propKit.js';

/** 导出用的采样率：宿主按这个逐帧取画布，后端把它当成视频帧率 */
export const SCRIPT_FPS = 24;
export const MAX_BEATS = 12;
export const MAX_SECONDS = 6;
export const MAX_KEYS_PER_BEAT = 16;
/** 一摆最多挂几个道具：超过就一眼看不出「这一拍在干什么」 */
export const MAX_PROPS_PER_BEAT = 3;
/** 根运动目标坐标上限（米）：台面就这么大，越界一律夹回来，别让模型把角色推出棚外 */
export const MAX_MOVE_RANGE = 30;
/** 撒手发生在这一拍的中途，剩下半拍用来飞（0.5 = 拉满再放） */
export const RELEASE_AT = 0.5;
/** 镜头只有枚举档：时间轴里没有相机通道，逐帧由这几个枚举算，别处不存相机数值 */
export const CAMERA_KEYS = ['static', 'orbitLeft', 'orbitRight', 'dollyIn', 'dollyOut'];
export const EASING_KEYS = ['linear', 'easeIn', 'easeOut', 'easeInOut'];

/* 枚举名是驼峰，模型写的可能是 ORBITLEFT / easeout：查表一律先转小写，认不出的落到默认值 */
const CAMERA_LOOKUP = Object.fromEntries(CAMERA_KEYS.map((key) => [key.toLowerCase(), key]));
const EASING_LOOKUP = Object.fromEntries(EASING_KEYS.map((key) => [key.toLowerCase(), key]));

const word = (v) => String(v ?? '').trim().toLowerCase();

const num = (v, lo, hi, fallback) => {
  const n = Number(v);
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : fallback;
};

/**
 * 姿态表里的骨键查找：poseTable 的键是短名，重名关节带 `#序号`（boneCodec.uniqueBoneKeys 的产物，
 * 与 jointLimits.limitOf 同一口径）。对不上的键返回 null —— 调用方跳过这根骨，不猜一根顶上。
 */
function keyOf(pose, short) {
  if (!pose) return null;
  if (Object.prototype.hasOwnProperty.call(pose, short)) return short;
  return Object.keys(pose).find((k) => k.split('#')[0] === short) ?? null;
}

/**
 * 已解析的动作源：`{kind:'motion'|'preset'|'file'}`。
 * 场景文件的 JSON 随脚本带过来 —— 页面拉宿主会被跨域拦，后端代读后直接把场景递进来。
 * 认不出的源返回 null —— 上层按「这个动作不存在」丢弃这一拍，不猜一个顶上。
 */
export function normalizeSource(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = word(raw.kind ?? raw.sourceKind ?? raw.type);
  const key = String(raw.key ?? '').trim();
  if (kind === 'motion' && MOTION[key]) return { kind: 'motion', key };
  if (kind === 'preset' && key) return { kind: 'preset', key };
  const data = raw.data;
  if (kind === 'file' && data && Array.isArray(data.subjects)) return { kind: 'file', data };
  return null;
}

/** 修饰词：{joint:'leftArm', action:'raise', amount:0.6} —— 只夹数值，不认的修饰词丢掉 */
function normalizeModify(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    const action = word(item?.action);
    if (!MODIFY_ACTIONS[action]) continue;
    out.push({ joint: String(item?.joint ?? '').trim(), action, amount: num(item?.amount, 0, 1, 0.5) });
  }
  return out.slice(0, 6);
}

/**
 * 道具通道：`prop: {prop:'builtin:bow', bone:'LeftHand', draw:1}` 或一组。
 * 模型不写坐标也不写四元数 —— 摆哪个道具（道具清单里的 key）、挂哪根骨（骨骼清单）、
 * 拉多少（0..1）、射多远（射程档位）全在枚举 / 清单里，对不上的宿主按「不认识」处理。
 */
function normalizeProp(raw) {
  const list = Array.isArray(raw) ? raw.slice(0, MAX_PROPS_PER_BEAT) : raw && typeof raw === 'object' ? [raw] : [];
  const out = [];
  for (const item of list) {
    const prop = String(item?.prop ?? item?.propKey ?? '').trim();
    if (!prop) continue;
    const flight = item?.flight ?? (item?.range ? { range: item.range } : null);
    const axis = FLIGHT_AXES.includes(word(flight?.axis)) ? word(flight?.axis) : null;
    const range = word(flight?.range ?? flight?.distance);
    const meters = FLIGHT_DISTANCES[range] ?? null;
    out.push({
      prop,
      bone: String(item?.bone ?? '').trim(),
      draw: item?.draw === undefined || item?.draw === null ? null : num(item.draw, 0, 1, 0),
      release: item?.release === true || item?.loose === true || item?.shoot === true,
      flight: flight && (axis || meters !== null) ? { axis: axis ?? 'aim', meters: meters ?? FLIGHT_DISTANCES.mid } : null,
    });
  }
  return out;
}

/**
 * 归一份根运动：`{to:[x,z], facing?}`。写法宽容 —— to / target / x+z 直写都认；
 * 目标解析不出来返回 null（这一拍照常做动作，只是不挪位）。
 * facing 是度（与 beat.facing 同口径），不写就默认「面朝行进方向」。
 */
function normalizeMove(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const arr = Array.isArray(raw.to) ? raw.to : Array.isArray(raw.target) ? raw.target : Array.isArray(raw.pos) ? raw.pos : null;
  const x = arr ? Number(arr[0]) : Number(raw.x);
  const z = arr ? Number(arr[1]) : Number(raw.z);
  if (!Number.isFinite(x) || !Number.isFinite(z)) return null;
  const facing = raw.facing === undefined || raw.facing === null ? null : num(raw.facing, -360, 360, null);
  return {
    to: [Math.min(MAX_MOVE_RANGE, Math.max(-MAX_MOVE_RANGE, x)), Math.min(MAX_MOVE_RANGE, Math.max(-MAX_MOVE_RANGE, z))],
    facing,
  };
}

/**
 * 归一份 LLM 脚本：字段名宽容读（beats / timeline / segments 都认），越界一律夹，
 * 认不出的动作丢掉并回报原因 —— 旧脚本缺新字段照这套读法走，语义不变。
 * @param {object} raw
 * @returns {{ beats: Array<object>, dropped: Array<{action: string, reason: string}>, seconds: number }}
 */
export function normalizeScript(raw) {
  const list = raw?.beats ?? raw?.timeline ?? raw?.segments;
  if (!Array.isArray(list) || !list.length) return { beats: [], dropped: [], seconds: 0 };
  const beats = [];
  const dropped = [];
  for (const item of list.slice(0, MAX_BEATS)) {
    const action = String(item?.action ?? '').trim();
    const raw = item?.source ?? item?.pose ?? item;
    const source = normalizeSource(raw);
    if (!source) {
      dropped.push({
        action,
        reason: word(raw?.kind ?? raw?.type) === 'file'
          ? '库姿态文件没随脚本带过来'
          : '这个动作不在本地能动库里',
      });
      continue;
    }
    const blend = normalizeSource(item?.blend?.source ?? item?.blendTo ?? item?.blend);
    const same = (s) => s && s.kind === source.kind && (s.kind === 'file' ? s.data === source.data : s.key === source.key);
    const beat = {
      action,
      source,
      blend: blend && !same(blend) ? { source: blend, weight: num(item?.blend?.weight ?? item?.blendWeight, 0, 1, 0.5) } : null,
      modify: normalizeModify(item?.modify ?? item?.mods),
      prop: normalizeProp(item?.prop ?? item?.props),
      seconds: num(item?.seconds ?? item?.duration, 0.2, MAX_SECONDS, 2),
      easing: EASING_LOOKUP[word(item?.easing)] ?? 'easeOut',
      camera: CAMERA_LOOKUP[word(item?.camera)] ?? 'static',
      speed: num(item?.speed, 0.25, 3, 1),
      amp: num(item?.amplitude ?? item?.amp, 0, 1, 0.8),
      facing: num(item?.facing, -180, 180, 0),
      direction: ['left', 'right', 'back', 'front', 'up', 'down'].includes(word(item?.direction)) ? word(item?.direction) : '',
      move: normalizeMove(item?.move ?? item?.moveTo),
      from: 0,
    };
    beats.push(beat);
  }
  let cursor = 0;
  for (const beat of beats) {
    beat.from = cursor;
    cursor += beat.seconds;
  }
  return { beats, dropped, seconds: cursor };
}
/**
 * 修饰词表：部位 → 骨骼短名（左右一次给全），动作 → 局部轴与左右符号。
 *
 * 符号口径照 src/pose/presets.js 的实测注释：臂 Y 左右同值 = 世界反向、腿 X 左右镜像 =
 * 世界反向、Z 左右镜像。写反了两侧一起朝同一边动，那才叫「双手同向」。
 */
const PART_BONES = {
  arm: ['LeftArm', 'RightArm'],
  forearm: ['LeftForeArm', 'RightForeArm'],
  hand: ['LeftHand', 'RightHand'],
  shoulder: ['LeftShoulder', 'RightShoulder'],
  leg: ['LeftUpLeg', 'RightUpLeg'],
  knee: ['LeftLeg', 'RightLeg'],
  foot: ['LeftFoot', 'RightFoot'],
  spine: ['Spine', 'Spine1'],
  neck: ['Neck'],
  head: ['Head', 'Neck'],
  hips: ['Hips'],
};

/** 写法宽容：'leftArm' / 'left_arm' 都能落到部位，中文写法也接（'手臂' 要先判 '臂' 再判 '手'） */
const JOINT_WORDS = [
  ['forearm', 'forearm'], ['elbow', 'forearm'], ['arm', 'arm'], ['shoulder', 'shoulder'],
  ['hand', 'hand'], ['wrist', 'hand'], ['upleg', 'leg'], ['thigh', 'leg'], ['knee', 'knee'],
  ['leg', 'leg'], ['foot', 'foot'], ['ankle', 'foot'], ['chest', 'spine'], ['spine', 'spine'],
  ['neck', 'neck'], ['head', 'head'], ['hip', 'hips'], ['hips', 'hips'],
  ['臂', 'arm'], ['肘', 'forearm'], ['腕', 'hand'], ['手', 'hand'], ['肩', 'shoulder'],
  ['腿', 'leg'], ['膝', 'knee'], ['脚', 'foot'], ['踝', 'foot'], ['髋', 'hips'], ['胯', 'hips'],
  ['颈', 'neck'], ['头', 'head'], ['腰', 'spine'], ['身', 'spine'], ['胸', 'spine'],
];

/* 手臂修饰词分一点给锁骨：只转 Arm 不转 Shoulder 时抬臂 / 前摆会把肩头压塌（姿势僵硬）。
   比例与前摆封顶口径同 poseController.followShoulders，但这里逐词只加增量，不再二次封顶。 */
const ARM_SHOULDER_FOLLOW = { raise: 0.28, lower: 0.07, forward: 0.2, back: 0.09 };

const MODIFY_ACTIONS = {
  raise: { part: 'arm', axis: 'Z', left: 1, right: -1, deg: 90 },
  lower: { part: 'arm', axis: 'Z', left: -1, right: 1, deg: 90 },
  forward: { part: 'arm', axis: 'Y', left: -1, right: 1, deg: 90 },
  back: { part: 'arm', axis: 'Y', left: 1, right: -1, deg: 90 },
  bend: { part: 'forearm', axis: 'Y', left: -1, right: 1, deg: 80 },
  straight: { part: 'forearm', axis: 'Y', left: 1, right: -1, deg: 80 },
  kneeBend: { part: 'knee', axis: 'X', left: 1, right: 1, deg: 80 },
  legForward: { part: 'leg', axis: 'X', left: -1, right: -1, deg: 60 },
  open: { part: 'leg', axis: 'Z', left: 1, right: -1, deg: 30 },
  lean: { part: 'spine', axis: 'X', left: 1, right: 1, deg: 35 },
  leanBack: { part: 'spine', axis: 'X', left: -1, right: -1, deg: 35 },
  lookDown: { part: 'head', axis: 'X', left: 1, right: 1, deg: 25 },
  lookUp: { part: 'head', axis: 'X', left: -1, right: -1, deg: 25 },
  turnLeft: { part: 'head', axis: 'Y', left: 1, right: 1, deg: 35 },
  turnRight: { part: 'head', axis: 'Y', left: -1, right: -1, deg: 35 },
};

/** 修饰词里的部位：认得出部位就盖过动作自带的部位，认不出按动作的来 */
function partOfJoint(joint) {
  const text = String(joint ?? '').toLowerCase().replace(/[^a-z\u4e00-\u9fff]/g, '');
  for (const [word, part] of JOINT_WORDS) if (text.includes(word)) return part;
  return null;
}

/** 'leftArm' / 'rightArm' → 只动某一侧；没写侧 = 两侧都动 */
function sidesOfJoint(joint) {
  const text = String(joint ?? '').toLowerCase().replace(/[^a-z\u4e00-\u9fff]/g, '');
  if (text.startsWith('left') || text.startsWith('左')) return ['Left'];
  if (text.startsWith('right') || text.startsWith('右')) return ['Right'];
  return ['Left', 'Right'];
}

/** 欧拉角（度，XYZ 序）→ 四元数：与预设写骨同一条口径 */
function eulerToQuat(x, y, z) {
  const qx = qFromAxis([1, 0, 0], toRad(x));
  const qy = qFromAxis([0, 1, 0], toRad(y));
  const qz = qFromAxis([0, 0, 1], toRad(z));
  return qNorm(qMul(qMul(qx, qy), qz));
}

/**
 * 在绝对局部变换上加一层欧拉增量：q_new = q_base · q_delta。
 * 后乘 = 绕骨骼自己的轴转，正对应预设「角度写在这个骨骼的局部轴空间」的口径。
 */
function rotateRecord(rec, deg, axis) {
  const q = Array.isArray(rec?.quaternion) && rec.quaternion.length === 4 ? rec.quaternion : [0, 0, 0, 1];
  const delta = axis === 'X' ? eulerToQuat(deg, 0, 0) : axis === 'Y' ? eulerToQuat(0, deg, 0) : eulerToQuat(0, 0, deg);
  return { ...rec, quaternion: qNorm(qMul(q, delta)) };
}

/**
 * 整体朝向：hips 的父级不带旋转，局部 Y = 世界 Y，后乘就是转身。
 * @param {object} pose 绝对局部变换表
 * @param {number} facingDeg 度
 */
export function applyFacing(pose, facingDeg) {
  const deg = Number(facingDeg);
  if (!Number.isFinite(deg) || !deg) return pose;
  const out = { ...pose };
  const key = keyOf(pose, 'Hips');
  if (key) out[key] = rotateRecord(pose[key], deg, 'Y');
  return out;
}

/**
 * 修饰词落在绝对姿态上：认不出的动作丢，表里没这根骨也丢 —— 其余部分原样不动。
 * @param {object} pose 绝对局部变换表
 * @param {Array<{joint:string, action:string, amount:number}>} modify
 */
export function applyModify(pose, modify) {
  if (!modify?.length) return pose;
  const out = { ...pose };
  for (const item of modify) {
    const act = MODIFY_ACTIONS[item?.action];
    if (!act) continue;
    const part = partOfJoint(item.joint) ?? act.part;
    const sides = sidesOfJoint(item.joint);
    const amount = clamp01(item.amount ?? 0.5);
    const armFollow = part === 'arm' ? ARM_SHOULDER_FOLLOW[item?.action] ?? 0 : 0;
    for (const bone of PART_BONES[part] ?? []) {
      /* 中线骨（Spine / Neck / Head）没有左右前缀，两侧请求都要落到它身上 */
      const side = bone.startsWith('Left') ? 'Left' : bone.startsWith('Right') ? 'Right' : '';
      if (side && !sides.includes(side)) continue;
      const key = keyOf(out, bone);
      if (!key) continue;
      const sign = side === 'Right' ? act.right : act.left;
      out[key] = rotateRecord(out[key], act.deg * amount * sign, act.axis);
    }
    if (armFollow > 0) {
      for (const bone of PART_BONES.shoulder) {
        const side = bone.startsWith('Left') ? 'Left' : bone.startsWith('Right') ? 'Right' : '';
        if (!side || !sides.includes(side)) continue;
        const key = keyOf(out, bone);
        if (!key) continue;
        const sign = side === 'Right' ? act.right : act.left;
        out[key] = rotateRecord(out[key], act.deg * amount * sign * armFollow, act.axis);
      }
    }
  }
  return out;
}

/**
 * 两副姿态加权：旋转走 slerp（最短路径，退化时退成线性），位移逐量插值。
 * @param {object} a 基准
 * @param {object} b 目标
 * @param {number} w 权重 0..1（0 = 完全用 a）
 */
export function blendPose(a, b, w) {
  const k = clamp01(w);
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  const out = {};
  for (const key of keys) {
    const ra = a?.[key];
    const rb = b?.[key];
    if (!ra && !rb) continue;
    out[key] = {
      position: lerpFlat(ra?.position ?? rb?.position ?? [0, 0, 0], rb?.position ?? ra?.position ?? [0, 0, 0], k),
      quaternion: slerpFlat(ra?.quaternion ?? rb?.quaternion ?? [0, 0, 0, 1], rb?.quaternion ?? ra?.quaternion ?? [0, 0, 0, 1], k),
    };
  }
  return out;
}


/** 周期原语要密帧，单次手势也走同一条采样路（曲线已经烘在原语里，密帧之间一律 linear） */
export function isCyclicalMotion(source) {
  return source?.kind === 'motion' && MOTION[source.key]?.rate !== undefined;
}

/** 原语在进度 u 上的预设形状姿态；非原语源返回 null（静态源由宿主按预设 / 库文件套） */
export function motionPoseAt(beat, u) {
  if (beat.source.kind !== 'motion') return null;
  return motionPose(beat.source.key, u, {
    seconds: beat.seconds, speed: beat.speed, amp: beat.amp, facing: beat.facing, direction: beat.direction,
  });
}

/**
 * 这一拍写几帧：静态源只写末尾那一帧（曲线交给 easing 关键帧），
 * 原语按秒数与倍率密写，上限 6 帧 —— 一次往返取一次画布，帧数太多次要就编不进视频。
 */
export function keyCountFor(beat) {
  if (beat.source.kind !== 'motion') return 1;
  /* 每周期至少 4 帧：walk 3s 有 2.7 周期，6 帧时相位步进 0.54 周期，
     线性插值只剩弦、站相脚速失真。poseKeys 采样不走画布往返，加密无代价。 */
  const rate = MOTION[beat.source.key]?.rate ?? 1;
  const cycles = Math.max(0.5, beat.seconds * beat.speed * rate);
  return Math.min(MAX_KEYS_PER_BEAT, Math.max(2, Math.ceil(cycles * 4) + 1));
}

/**
 * 展开成关键帧表：宿主逐帧把姿态套到骨架上，再记成 clip 的姿势关键帧。
 * @param {Array<object>} beats normalizeScript 的产物
 * @returns {Array<{time:number,u:number,easing:string,beat:object}>}
 */
export function planFrames(beats) {
  const frames = [];
  for (const beat of beats) {
    const n = keyCountFor(beat);
    const easing = beat.source.kind === 'motion' ? 'linear' : beat.easing;
    for (let i = 0; i < n; i++) {
      const u = n === 1 ? 1 : i / (n - 1);
      frames.push({ time: beat.from + u * beat.seconds, u, easing, beat });
    }
  }
  return frames;
}

/** 逐帧取画布的上限：一次 postMessage 回 144 张 PNG 还在范围内，再多就该分块了 */
export const MAX_EXPORT_FRAMES = 144;

/**
 * 某一时刻的道具通道状态：从第一拍折到 time（纯函数，同拍同果）。
 * draw 在本拍内线性插到目标；release 过本拍中途才脱离骨骼；flight 从脱手起沿 axis
 * 线性走完射程。重力弧不进这一层 —— 先保证「飞多远、往哪飞」可预期，
 * 抛物线以后要加也只改这一个函数。
 * @param {Array<object>} beats normalizeScript 的产物
 * @param {number} time 全局秒
 * @returns {Array<{prop:string,bone:string,draw:number,released:boolean,travel:number,axis:string|null}>}
 */
export function propTrackAt(beats, time) {
  const state = new Map();
  for (const beat of beats ?? []) {
    if (time <= beat.from) break; // 还没走到这一拍
    const u = beat.seconds > 0 ? clamp01((time - beat.from) / beat.seconds) : 1;
    for (const item of beat.prop ?? []) {
      const prev = state.get(item.prop) ?? {
        prop: item.prop, bone: '', draw: 0, released: false, travel: 0, axis: null,
      };
      const flight = item.flight ?? null;
      const released = item.release ? u >= RELEASE_AT : prev.released;
      const fired = Boolean(flight) && released;
      state.set(item.prop, {
        prop: item.prop,
        bone: item.bone || prev.bone,
        draw: item.draw === null ? prev.draw : prev.draw + (item.draw - prev.draw) * u,
        released,
        axis: flight ? flight.axis : prev.axis,
        /* 脱手之后剩下的半拍走完射程；还没脱手就保持在原地的距离 */
        travel: fired ? flight.meters * clamp01((u - RELEASE_AT) / (1 - RELEASE_AT)) : prev.travel,
      });
    }
  }
  return [...state.values()];
}

/** 角度最短路插值（弧度）：跨过 ±180° 边界走近的那边，别绕远路转整圈 */
function lerpAngle(a, b, k) {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
}

/**
 * 某一时刻的根运动通道状态：从第一拍折到 time（纯函数，同拍同果）。
 * 与道具轨同一条纪律 —— 位置不进 clip，按时刻现算，播放头来回扫必须得到同一个画面。
 * start 是套用脚本那一刻抓的基准位姿（场景状态，不进脚本）；带 move 的拍在拍内
 * 从上一拍终点线性平移到目标，朝向默认跟着行进方向走；写了 facing 就最短路插到该朝向。
 * 没写 move 的拍：位姿停在上一拍终点不动。
 * 只有 locomotion 原语（walk / run，腿在迈步）驱动位移：静态 / 手势拍带 move
 * 只改朝向、不平移 holder —— 否则腿不动身体滑行（首拍从箱后滑到箱前实测）。
 * @param {Array<object>} beats normalizeScript 的产物
 * @param {{x:number,z:number,rotationY:number}} start 基准位姿（rotationY 是弧度）
 * @param {number} time 全局秒
 * @returns {{x:number,z:number,rotationY:number}} rotationY 是弧度（holder.rotation.y 口径）
 */
export function rootTrackAt(beats, start, time) {
  const finite = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  let x = finite(start?.x);
  let z = finite(start?.z);
  let rotY = finite(start?.rotationY);
  /* 上一拍终点 = 这一拍的起点；没 move 的拍不改写它 */
  let px = x;
  let pz = z;
  let prot = rotY;
  for (const beat of beats ?? []) {
    if (time <= beat.from) break; // 还没走到这一拍
    const u = beat.seconds > 0 ? clamp01((time - beat.from) / beat.seconds) : 1;
    const move = beat.move;
    if (!move) continue;
    const [tx, tz] = move.to;
    /* 只有 walk / run 驱动位移；其他拍只改朝向 */
    const drives = beat.source?.kind === 'motion' && (beat.source.key === 'walk' || beat.source.key === 'run');
    if (drives) {
      x = px + (tx - px) * u;
      z = pz + (tz - pz) * u;
    }
    if (move.facing !== null) rotY = lerpAngle(prot, toRad(move.facing), u);
    else {
      const dx = tx - px;
      const dz = tz - pz;
      /* 原地不动（目标 = 起点）就没有行进方向，朝向保持上一拍的 */
      if (dx * dx + dz * dz > 1e-9) rotY = Math.atan2(dx, dz);
    }
    if (u >= 1) {
      if (drives) { px = tx; pz = tz; }
      prot = rotY;
    }
  }
  return { x, z, rotationY: rotY };
}


/** 按 SCRIPT_FPS 算要取几帧画布（含首帧）：后端按这个逐帧解 PNG */
export function frameCount(seconds) {
  return Math.min(MAX_EXPORT_FRAMES, Math.max(2, Math.floor(seconds * SCRIPT_FPS) + 1));
}

/**
 * 步态校准：walk / run 带 move 时，根速 = 位移 / 秒数是既定的，步长必须跟上。
 * 站相脚相对髋以恒定速率向后移（strideAngle 线性站相），脚钉住要求
 * 根速 = 4 × 腿长 × 每秒周期数 × sin(摆幅) —— 摆幅 / 周期数不匹配时
 * 脚必然滑（实测第一拍：根速 1.67 m/s，amp 0.8 只支持 ~1.23 m/s）。
 * 这里按上一拍实际终点算本拍位移，解出摆幅；摆幅出界就改周期数（speed），
 * 两者都钳在 motionPose 的可达范围。无 move / 原地不动不校准。
 * @param {Array<object>} beats normalizeScript 的产物（原地改 amp / speed）
 * @param {{x:number,z:number}} start 套用那一刻的 holder 位姿
 * @returns {number} 校准过的拍数
 */
export function calibrateLocomotionBeats(beats, start) {
  const LEG_LEN = 0.94; // 髋→脚直线长度（实测骨局部偏移 0.12+0.41+0.42）
  let px = Number.isFinite(Number(start?.x)) ? Number(start.x) : 0;
  let pz = Number.isFinite(Number(start?.z)) ? Number(start.z) : 0;
  let calibrated = 0;
  for (const beat of beats ?? []) {
    const drives = beat.source?.kind === 'motion' && (beat.source.key === 'walk' || beat.source.key === 'run');
    if (!drives || !beat.move) continue;
    const [tx, tz] = beat.move.to;
    const dist = Math.hypot(tx - px, tz - pz);
    px = tx; pz = tz;
    if (dist < 1e-6 || !(beat.seconds > 0)) continue;
    const rate = MOTION[beat.source.key]?.rate ?? 1;
    const baseDeg = beat.source.key === 'walk' ? 28 : 36;
    const speedReq = dist / beat.seconds;
    const cps = Math.max(0.25, beat.speed) * rate;
    const sinA = speedReq / (4 * LEG_LEN * cps);
    if (sinA <= 0 || sinA > 1) {
      beat.amp = 1;
      const cpsNeed = speedReq / (4 * LEG_LEN * Math.sin(baseDeg * Math.PI / 180));
      beat.speed = Math.min(3, Math.max(0.25, cpsNeed / rate));
      calibrated += 1;
      continue;
    }
    const aDeg = Math.asin(sinA) * 180 / Math.PI;
    const amp = aDeg / baseDeg;
    if (amp >= 0.35 && amp <= 1) {
      beat.amp = amp;
    } else {
      beat.amp = Math.min(1, Math.max(0.35, amp));
      const cpsNeed = speedReq / (4 * LEG_LEN * Math.sin(beat.amp * baseDeg * Math.PI / 180));
      beat.speed = Math.min(3, Math.max(0.25, cpsNeed / rate));
    }
    calibrated += 1;
  }
  return calibrated;
}

const DEG = Math.PI / 180;

/**
 * 某一时刻的相机位姿：镜头只有枚举档，数值一律从基准相机算出来，不存第二个相机表。
 * @param {Array<object>} beats normalizeScript 的产物
 * @param {number} time 全局秒
 * @param {{camera:number[], target:number[]}} view 当前的相机基准
 * @returns {{position:number[], target:number[]}}
 */
export function cameraAt(beats, time, view) {
  const camera = (view?.camera ?? []).map(Number);
  const target = (view?.target ?? []).map(Number);
  if (!camera.length || !target.length) return { position: camera, target };
  const beat = beats.find((b) => time < b.from + b.seconds) ?? beats[beats.length - 1];
  if (!beat || beat.camera === 'static') return { position: camera, target };
  const progress = clamp01((time - beat.from) / (beat.seconds || 1));
  const delta = camera.map((v, i) => v - (target[i] ?? 0));
  if (beat.camera === 'dollyIn' || beat.camera === 'dollyOut') {
    const k = beat.camera === 'dollyIn' ? 1 - 0.45 * progress : 1 + 0.5 * progress;
    return { position: target.map((v, i) => v + delta[i] * k), target };
  }
  /* 绕 target 转：高度原样留着，俯视时转出来不会翻到地板下面 */
  const rad = (beat.camera === 'orbitLeft' ? -90 : 90) * progress * DEG;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  return {
    position: [
      target[0] + delta[0] * cos + delta[2] * sin,
      camera[1],
      target[2] - delta[0] * sin + delta[2] * cos,
    ],
    target,
  };
}
