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
 * 左右两侧的数值口径照 presets.js 头部实测：腿 X 左右镜像（同值 = 同向），
 * 臂 Y 左右同值（同值 = 反向）。写摆幅时两侧取相反数，别写同值。
 */

import { PRESETS } from '../pose/presets.js';

/** @typedef {{ bones: Record<string, number[]>, hips?: number[], ground?: boolean }} Pose */

const TAU = Math.PI * 2;

const clamp01 = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** 去回包络：0 → 1 → 0。单次手势（鞠躬 / 投掷）起步与收尾都停在静止，中途到位 */
const hull = (u) => Math.sin(Math.PI * clamp01(u));

/** 周期摆动：cycles = 这一拍里跑几个来回（由调用方按秒数与倍率算好） */
const swing = (u, cycles) => Math.sin(TAU * clamp01(u) * cycles);

/** 预设表拷一份出来逐帧加摆幅：预设是共享数据，就地改会把别的动作一起改掉 */
function base(key) {
  const out = {};
  for (const [name, deg] of Object.entries(PRESETS[key]?.bones ?? {})) out[name] = [...deg];
  return out;
}

/** 加角度：只加表里有的骨，缺骨留在绑定姿态 —— 缺骨比猜骨安全 */
function addPose(bones, deltas) {
  for (const [name, d] of Object.entries(deltas)) {
    const cur = bones[name];
    if (!cur) continue;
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
      const bones = base('walk');
      addPose(bones, {
        LeftUpLeg: [-26 * s, 0, 0],
        RightUpLeg: [26 * s, 0, 0],
        LeftLeg: [32 * Math.max(0, s), 0, 0],
        RightLeg: [32 * Math.max(0, -s), 0, 0],
        LeftArm: [0, 16 * s, 0],
        RightArm: [0, 16 * s, 0],
      });
      return { bones, hips: yaw(p.facing, 3 * s) };
    },
  },

  run: {
    label: '奔跑',
    group: '移动',
    rate: 1.6,
    frame: (u, p) => {
      const s = swing(u, p.cycles) * p.amp;
      const bones = base('run');
      addPose(bones, {
        LeftUpLeg: [-30 * s, 0, 0],
        RightUpLeg: [30 * s, 0, 0],
        LeftLeg: [28 * Math.max(0, s), 0, 0],
        RightLeg: [28 * Math.max(0, -s), 0, 0],
        LeftArm: [0, 14 * s, 0],
        RightArm: [0, 14 * s, 0],
      });
      return { bones, hips: yaw(p.facing, 4 * s) };
    },
  },

  breathe: {
    label: '站立呼吸',
    group: '待机',
    rate: 0.35,
    frame: (u, p) => {
      const s = swing(u, p.cycles) * p.amp;
      const bones = base('stand');
      addPose(bones, {
        Spine: [1.6 * s, 0, 0],
        Head: [-1.4 * s, 0, 0],
        LeftArm: [0, 0, 1.6 * s],
        RightArm: [0, 0, -1.6 * s],
      });
      return { bones, hips: yaw(p.facing) };
    },
  },

  wave: {
    label: '挥手',
    group: '手势',
    rate: 2.2,
    frame: (u, p) => {
      const s = swing(u, p.cycles) * p.amp;
      const bones = base('wave');
      /* 挥手是前臂绕自己的轴摆，幅度给到 ±26°：再大就把手腕甩成抽搐 */
      addPose(bones, { RightForeArm: [0, 0, 26 * s], RightArm: [0, 4 * s, 0] });
      return { bones, hips: yaw(p.facing) };
    },
  },

  point: {
    label: '指向前方',
    group: '手势',
    rate: 1.1,
    frame: (u, p) => {
      const s = swing(u, p.cycles) * p.amp;
      const bones = base('pointFwd');
      addPose(bones, { RightArm: [0, 8 * s, 0], Spine: [0, 4 * s, 0] });
      return { bones, hips: yaw(p.facing) };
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

  bow: {
    label: '鞠躬',
    group: '手势',
    frame: (u, p) => {
      const k = hull(u) * p.amp;
      const bones = base('stand');
      addPose(bones, {
        Spine: [46 * k, 0, 0],
        Spine1: [16 * k, 0, 0],
        Neck: [14 * k, 0, 0],
        Head: [10 * k, 0, 0],
        LeftArm: [0, 12 * k, 0],
        RightArm: [0, 12 * k, 0],
      });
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

  squat: {
    label: '蹲下起立',
    group: '动态',
    rate: 0.6,
    frame: (u, p) => {
      const k = hull(u) * p.amp;
      const bones = base('stand');
      addPose(bones, {
        LeftUpLeg: [-90 * k, 0, 0],
        RightUpLeg: [-90 * k, 0, 0],
        LeftLeg: [100 * k, 0, 0],
        RightLeg: [100 * k, 0, 0],
        LeftFoot: [-24 * k, 0, 0],
        RightFoot: [-24 * k, 0, 0],
        Spine: [20 * k, 0, 0],
        Head: [-14 * k, 0, 0],
        LeftArm: [0, -60 * k, 0],
        RightArm: [0, 60 * k, 0],
      });
      return { bones, hips: yaw(p.facing) };
    },
  },

  bendPick: {
    label: '弯腰捡东西',
    group: '动态',
    frame: (u, p) => {
      const k = hull(u) * p.amp;
      const bones = base('stand');
      addPose(bones, {
        Spine: [40 * k, 0, 0],
        Spine1: [18 * k, 0, 0],
        Neck: [16 * k, 0, 0],
        Head: [12 * k, 0, 0],
        LeftUpLeg: [-34 * k, 0, 0],
        RightUpLeg: [-34 * k, 0, 0],
        LeftLeg: [42 * k, 0, 0],
        RightLeg: [42 * k, 0, 0],
        LeftArm: [0, -78 * k, 0],
        RightArm: [0, 78 * k, 0],
        LeftForeArm: [0, -22 * k, 0],
        RightForeArm: [0, 22 * k, 0],
      });
      return { bones, hips: yaw(p.facing) };
    },
  },

  throwBall: {
    label: '投掷',
    group: '动态',
    frame: (u, p) => {
      const k = clamp01(u * 1.4);
      const bones = base('pointFwd');
      /* 出手前先把臂后摆到位（u<0.35），u>0.35 之后一路向前推出去：
         一条匀速直线看着像「挥胳膊」不像投掷，破绽靠这条两段曲线 */
      const wind = k < 0.35 ? 1 - k / 0.35 : 0;
      const push = Math.max(0, (k - 0.35) / 0.65);
      addPose(bones, {
        RightArm: [0, -56 * wind + 26 * push, 0],
        RightForeArm: [0, -46 * wind + 40 * push, 0],
        Spine: [6 * push, -18 * wind, 0],
        Head: [-6 * push, 0, 0],
      });
      return { bones, hips: yaw(p.facing) };
    },
  },

  bounce: {
    label: '蹦跳',
    group: '动态',
    rate: 1.6,
    frame: (u, p) => {
      const s = swing(u, p.cycles) * p.amp;
      const bones = base('stand');
      addPose(bones, {
        /* 落地深蹲（s<0）与起跳伸展（s>0）分两半：同一条正弦会让角色一半时间都在半蹲 */
        LeftUpLeg: [-22 * Math.max(0, -s), 0, 0],
        RightUpLeg: [-22 * Math.max(0, -s), 0, 0],
        LeftLeg: [30 * Math.max(0, -s), 0, 0],
        RightLeg: [30 * Math.max(0, -s), 0, 0],
        LeftArm: [0, 0, 70 * Math.max(0, s)],
        RightArm: [0, 0, -70 * Math.max(0, s)],
        Spine: [-8 * Math.max(0, s), 0, 0],
        Head: [-6 * Math.max(0, s), 0, 0],
      });
      return { bones, hips: yaw(p.facing) };
    },
  },

  punch: {
    label: '出拳',
    group: '格斗',
    rate: 1.2,
    frame: (u, p) => {
      const k = hull(u) * p.amp;
      const bones = base('handsHips');
      addPose(bones, {
        RightArm: [0, 84 * k, 0],
        RightForeArm: [0, -22 * k, 0],
        Spine: [4 * k, -10 * k, 0],
        LeftArm: [0, -18 * k, 0],
        Head: [0, -8 * k, 0],
      });
      return { bones, hips: yaw(p.facing) };
    },
  },

  kick: {
    label: '踢腿',
    group: '格斗',
    frame: (u, p) => {
      const k = hull(u) * p.amp;
      const bones = base('stand');
      addPose(bones, {
        RightUpLeg: [-72 * k, 0, 0],
        RightLeg: [46 * k, 0, 0],
        RightFoot: [-26 * k, 0, 0],
        Spine: [10 * k, 0, 0],
        LeftArm: [0, 28 * k, 0],
        RightArm: [0, -28 * k, 0],
        Head: [-6 * k, 0, 0],
      });
      return { bones, hips: yaw(p.facing) };
    },
  },

  /* ── 射箭：左手臂平举举弓（弓挂在左手上），右手在脸侧管弦与箭 ──
     三个原语共用 bowShape：拉弓量 k 是唯一变量，道具侧的弦形变与箭尾位置都跟这个 k 对齐。 */
  bowAim: {
    label: '举弓上弦',
    group: '射箭',
    frame: (u, p) => {
      /* 上弓：把姿势举到位并停住（hull 让起步与收尾都停在静止，中途才到位） */
      return { bones: bowShape(0.12 * hull(u) * p.amp), hips: yaw(p.facing) };
    },
  },

  drawBow: {
    label: '拉弓',
    group: '射箭',
    frame: (u, p) => {
      /* 单向拉到 amp 并停住：同 turn 一样不回摆 —— 弦拉开不能自己放回去，
         放开是 looseBow 那一拍的事（脚本里「拉满 → 撒手」是两拍） */
      const k = 0.12 + (p.amp - 0.12) * clamp01(u);
      return { bones: bowShape(k), hips: yaw(p.facing) };
    },
  },

  looseBow: {
    label: '撒手放箭',
    group: '射箭',
    frame: (u, p) => {
      /* 撒手：k 一路回落到 0（弦放开），手臂在这拍里往脸后随势走 —— bowShape 的 k 就是这条随势 */
      const k = Math.max(0, p.amp - clamp01(u * 1.6) * p.amp);
      return { bones: bowShape(k), hips: yaw(p.facing) };
    },
  },
};

/**
 * 射箭的姿态形状表：k = 拉弓量（0 = 刚上弦，1 = 拉满）。
 * 三个射箭原语共用这一份 —— 道具侧的弦形变与箭尾位置都按这个 k 走，
 * 姿态与道具才可能同一条口径（分两处写角度迟早会互相拧着）。
 */
function bowShape(k) {
  const d = clamp01(k);
  const bones = base('stand');
  addPose(bones, {
    /* 左手臂平举把弓举着：弓挂在左手上，拉弓时弓臂不动，只有弦在动 */
    LeftArm: [0, -84, -6 - 5 * d],
    LeftForeArm: [0, -6 - 3 * d, 0],
    /* 右手：上弦时抬到脸侧，拉满时肘抬高、前臂收拢，手落到脸颊后 */
    RightArm: [0, 72 - 24 * d, 14 + 12 * d],
    RightForeArm: [0, -96 - 42 * d, 0],
    /* 拉满时身体往弓的方向转一点点并微微后仰：胸口开向目标，头再转向目标 */
    Spine: [3 + 4 * d, -6 - 7 * d, 0],
    Head: [0, -6 - 5 * d, 0],
  });
  return bones;
}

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
  return def.frame(clamp01(u), params);
}
