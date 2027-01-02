/**
 * 动作原语 —— 「一个动作名 + 几个参数」到「逐帧姿态」的确定性程序层。
 *
 * 存在的理由：姿态预设是一份静态角度表，「走路」在它里只有一个中跨帧。
 * LLM 要的是动作意图（走路 / 挥手 / 鞠躬），不是骨骼数值，中间这一层只能本地代码来写：
 * 每个原语是一个纯函数 `(u, params) => 预设形状`，同拍必同果 —— 不需要视频生成模型，
 * 也不需要 LLM 会算三角函数。
 *
 * 输出形状与 src/pose/presets.js 的 Preset 完全一致（`bones` 局部欧拉角 + `hips` 世界朝向），
 * 所以控制器与姿势页的既有条路（applyRecords / clampPoseLimits / groundPose）照用，
 * 本模块不许自己限幅或解穿。
 *
 * 左右两侧的数值口径（ybot 骨架实测，XYZ 欧拉序 R = Rx·Ry·Rz：先绕 Z、再绕 Y、最后绕 X）：
 *   腿 UpLeg / Leg   X 同号同向：X+ 后摆、X- 前摆；膝 X+ 屈。
 *   臂 Arm           T-Pose 下臂沿 ±X 平举：Z 是「上下收放」（左 Z- 垂 / 右 Z+ 垂），Y 是「水平前后转」，
 *                    X 是绕臂长轴。臂一旦被 Z 放到身侧，Y 转的就变成绕臂长轴（原地扭、手不摆），
 *                    此时**绕肩前后摆必须用 X**（X- 向前、X+ 向后，左右同号同向）。
 *   臂 ForeArm       肘铰链在 Y：左 Y- / 右 Y+ 为前屈。
 *   脊柱 Spine*       X+ 前倾、Y 扭转、Z+ 向世界 -x（右侧）侧屈；颈 / 头 X+ 低头、Y 转头、Z+ 向右歪头。
 *   注：手臂挂在躯干下，躯干 X 前倾会连带把垂下的手臂往后带 —— 大前倾动作要给手臂 X 负向抵消。
 */

import { PRESETS } from '../pose/presets.js';
import { withRelaxedHands } from '../pose/handPoses.js';

/** @typedef {{ bones: Record<string, number[]>, hips?: number[], ground?: boolean }} Pose */

const TAU = Math.PI * 2;

const clamp01 = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** 去回包络：0 → 1 → 0。单次手势（鞠躬 / 投掷）起步与收尾都停在静止，中途到位 */
const hull = (u) => Math.sin(Math.PI * clamp01(u));

/** 周期摆动：cycles = 这一拍里跑几个来回（由调用方按秒数与倍率算好） */
const swing = (u, cycles) => Math.sin(TAU * clamp01(u) * cycles);

/**
 * 步态腿角（度）：站相（q∈[0.25,0.75)，腿由前摆 +A 线性落到后摆 -A）走线性，
 * 摆相（q∈[0.75,1.25)）用 smoothstep 由 -A 返回 +A。
 * 线性站相是关键：脚在站相里相对髋以恒定速率向后移，holder 以恒定速率前进时
 * 脚在世界里就钉住 —— 正弦站相的脚速在落脚/抬脚处为零、中间峰值，恒定根速必然滑。
 * @param {number} phase 步周期相位（cycles × u）
 * @param {number} ampDeg 摆幅（度）
 */
const strideAngle = (phase, ampDeg) => {
  const q = ((phase % 1) + 1) % 1;
  if (q >= 0.25 && q < 0.75) return ampDeg * (1 - 2 * (q - 0.25) / 0.5);
  const t = q >= 0.75 ? (q - 0.75) / 0.5 : (q + 0.25) / 0.5;
  return ampDeg * (-1 + 2 * t * t * (3 - 2 * t));
};

/** 摆相进度 0..1（站相返回 null）：膝只在摆相弯，站相脚直 */
const swingT = (phase) => {
  const q = ((phase % 1) + 1) % 1;
  if (q >= 0.25 && q < 0.75) return null;
  return q >= 0.75 ? (q - 0.75) / 0.5 : (q + 0.25) / 0.5;
};

/** 预设表拷一份出来逐帧加摆幅：预设是共享数据，就地改会把别的动作一起改掉 */
function base(key) {
  const out = {};
  for (const [name, deg] of Object.entries(PRESETS[key]?.bones ?? {})) out[name] = [...deg];
  return out;
}

/**
 * 加角度：表外骨骼以 [0,0,0] 为底新建。
 * 早期版本只加「表里已有的骨」、缺骨直接丢 —— 而 stand 预设表里只有双臂/前臂/头，
 * 于是给鞠躬加的 Spine、给下蹲加的腿、给踢腿加的腿全被静默丢掉（动作整个不动）。
 * 绑定姿态的局部旋转就是单位值，新建条目 + 增量 = 在原姿态上转过去，与「留在绑定姿态」一致。
 */
function addPose(bones, deltas) {
  for (const [name, d] of Object.entries(deltas)) {
    const cur = bones[name] ?? [0, 0, 0];
    bones[name] = cur.map((v, i) => v + (Number(d[i]) || 0));
  }
  return bones;
}

/** 两份预设表按权重混合：blend 用在「挥手 → 抱臂」这类名单外的中间姿态上 */
export function lerpBones(a, b, w) {
  const k = clamp01(w);
  const keys = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  const out = {};
  for (const name of keys) {
    const pa = a?.[name] ?? [0, 0, 0];
    const pb = b?.[name] ?? [0, 0, 0];
    out[name] = [0, 1, 2].map((i) => (Number(pa[i]) || 0) + ((Number(pb[i]) || 0) - (Number(pa[i]) || 0)) * k);
  }
  return out;
}

/** 朝向写进 hips：Y = 转身，X = 躺下（与预设同一口径） */
const yaw = (facingDeg, sway = 0) => [0, (Number(facingDeg) || 0) + sway, 0];

/**
 * 原语表：`frame(u, p)` 里 u = 这一拍内的进度 0..1，
 * p = { amp（摆幅 0..1）、facing（度）、cycles（这一拍跑几个来回，只有周期动作用）、dir（±1） }。
 * 一个原语不许读全局状态：同拍必须同果，展开过程才可能重跑。
 */
export const MOTION = {
  walk: {
    label: '走路',
    group: '移动',
    rate: 0.9,
    frame: (u, p) => {
      const s = swing(u, p.cycles) * p.amp;
      const phase = clamp01(u) * p.cycles;
      /* 对称步态：不叠预设站姿（预设左右偏置会把 ±摆动抵消成「腿并拢」），直接写对称绝对姿态。
         站相腿角线性（脚钉住，见 strideAngle），摆相膝弯、脚送到前面；踝随动；躯干/头反配平。 */
      const bones = {};
      const set = (n, x, y = 0, z = 0) => { bones[n] = [x, y, z]; };
      const leftLeg = strideAngle(phase, 28 * p.amp);
      const rightLeg = strideAngle(phase + 0.5, 28 * p.amp);
      set('LeftUpLeg', leftLeg);
      set('RightUpLeg', rightLeg);
      const lt = swingT(phase);
      const rt = swingT(phase + 0.5);
      set('LeftLeg', lt === null ? 0 : 30 * Math.sin(Math.PI * lt));
      set('RightLeg', rt === null ? 0 : 30 * Math.sin(Math.PI * rt));
      set('LeftFoot', leftLeg * (8 / 28));
      set('RightFoot', rightLeg * (8 / 28));
      /* 手臂：先 Z 从 T-Pose 放垂到身侧（同站姿 ±82°），再由 X 绕肩前后摆。
         臂垂下来后 Y 转的是臂自己的长轴（原地扭、手不摆），X 才是绕肩的摆轴：
         实测 X- 向前、X+ 向后（左右同号同向），与同侧腿反相。
         肘只绕 Y 屈（左 Y- / 右 Y+ 为前屈），前摆的一侧略多屈一点。 */
      set('LeftArm', -leftLeg, 0, -82);
      set('RightArm', -rightLeg, 0, 82);
      set('LeftForeArm', 0, -(12 + 10 * Math.max(0, leftLeg / 28)), 0);
      set('RightForeArm', 0, 12 + 10 * Math.max(0, rightLeg / 28), 0);
      set('Spine', 0, -5 * s, 0);
      set('Head', 0, 5 * s, 0);
      return { bones, hips: yaw(p.facing, 3 * s) };
    },
  },

  run: {
    label: '原地奔跑',
    group: '移动',
    rate: 1.6,
    frame: (u, p) => {
      const s = swing(u, p.cycles) * p.amp;
      const phase = clamp01(u) * p.cycles;
      const bones = {};
      const set = (n, x, y = 0, z = 0) => { bones[n] = [x, y, z]; };
      const leftLeg = strideAngle(phase, 36 * p.amp);
      const rightLeg = strideAngle(phase + 0.5, 36 * p.amp);
      set('LeftUpLeg', leftLeg);
      set('RightUpLeg', rightLeg);
      const lt = swingT(phase);
      const rt = swingT(phase + 0.5);
      set('LeftLeg', lt === null ? 0 : 44 * Math.sin(Math.PI * lt));
      set('RightLeg', rt === null ? 0 : 44 * Math.sin(Math.PI * rt));
      set('LeftFoot', leftLeg * (10 / 36));
      set('RightFoot', rightLeg * (10 / 36));
      /* 摆臂同走路：Z 放垂、X 绕肩前后摆，摆幅更大；肘深屈 ~80° 前后泵臂 */
      set('LeftArm', -leftLeg * (42 / 36), 0, -80);
      set('RightArm', -rightLeg * (42 / 36), 0, 80);
      set('LeftForeArm', 0, -(78 + 12 * Math.max(0, leftLeg / 36)), 0);
      set('RightForeArm', 0, 78 + 12 * Math.max(0, rightLeg / 36), 0);
      set('Spine', 8, -6 * s, 0);
      set('Head', -6, 6 * s, 0);
      return { bones, hips: yaw(p.facing, 4 * s) };
    },
  },

  nod: {
    label: '点头',
    group: '头部',
    rate: 1.4,
    frame: (u, p) => {
      const s = swing(u, p.cycles) * p.amp;
      const bones = base('stand');
      addPose(bones, { Head: [11 * s, 0, 0], Neck: [4 * s, 0, 0] });
      return { bones, hips: yaw(p.facing) };
    },
  },

  shakeHead: {
    label: '摇头',
    group: '头部',
    rate: 1.8,
    frame: (u, p) => {
      const s = swing(u, p.cycles) * p.amp;
      const bones = base('stand');
      addPose(bones, { Head: [0, 22 * s, 0], Neck: [0, 8 * s, 0] });
      return { bones, hips: yaw(p.facing) };
    },
  },

  turn: {
    label: '转身',
    group: '移动',
    frame: (u, p) => {
      const bones = base('stand');
      addPose(bones, { Spine: [0, 14 * p.dir * hull(u), 0], Head: [0, 12 * p.dir * hull(u), 0] });
      /* 转身按进度单向转到 ±180°×摆幅并停住，不回摆：hull 会让角色「转出去又转回来」，那不是转身 */
      return { bones, hips: yaw(p.facing + 180 * p.amp * p.dir * clamp01(u)) };
    },
  },

  sitDown: {
    label: '坐下',
    group: '坐姿',
    frame: (u, p) => ({
      bones: lerpBones(base('stand'), base('sitChair'), clamp01(u * 1.2) * p.amp),
      hips: yaw(p.facing),
    }),
  },

  standUp: {
    label: '起身',
    group: '坐姿',
    frame: (u, p) => ({
      bones: lerpBones(base('sitChair'), base('stand'), clamp01(u * 1.2) * p.amp),
      hips: yaw(p.facing),
    }),
  },
};

/** 原语清单（宿主下发给 prompt 与控件）：label 就是中文动作词，模型不必背 key */
export function motionMeta() {
  return Object.entries(MOTION).map(([key, def]) => ({
    key,
    label: def.label,
    group: def.group,
    cycle: def.rate !== undefined,
  }));
}

export const MOTION_KEYS = Object.keys(MOTION);

/**
 * 一个原语在进度 u 上的姿态。
 * @param {string} key MOTION 的键
 * @param {number} u 这一拍内的进度 0..1
 * @param {object} p { seconds, speed, amp, facing, direction }
 * @returns {Pose|null} 原语不存在时 null —— 上层按「认不出这个动作」处理，这里不猜一个顶上
 */
export function motionPose(key, u, p = {}) {
  const def = MOTION[key];
  if (!def) return null;
  const speed = Number.isFinite(Number(p.speed)) ? Math.min(3, Math.max(0.25, Number(p.speed))) : 1;
  const seconds = Number(p.seconds);
  const cycles = Math.min(12, Math.max(0.5,
    (Number.isFinite(seconds) ? seconds : 2) * speed * (def.rate ?? 1)));
  const params = {
    amp: Number.isFinite(Number(p.amp)) ? Math.min(1, Math.max(0, Number(p.amp))) : 0.8,
    facing: Number.isFinite(Number(p.facing)) ? Math.min(180, Math.max(-180, Number(p.facing))) : 0,
    cycles,
    dir: Number(p.direction) < 0 || p.direction === 'left' || p.direction === 'back' ? -1 : 1,
  };
  const pose = def.frame(clamp01(u), params);
  /* 原语表只写躯干 / 四肢：补自然垂手垫底，否则手指停在绑定摊开状（大拇指外张、僵硬）。
     显式写了指骨的帧（手势类）不动。 */
  return { ...pose, bones: withRelaxedHands(pose.bones ?? {}) };
}
