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

/** 投掷三套关键姿态（站姿 → 引臂蓄力 → 出手），帧函数只在三者间混合 */
const THROW_WINDUP = {
  RightArm: [0, -10, -20],
  RightForeArm: [0, 0, -85],
  LeftArm: [-10, -8, -80],
  LeftForeArm: [0, -16, 0],
  Spine: [-4, 10, 0],
  Head: [2, -6, 0],
};
const THROW_RELEASE = {
  RightArm: [0, 84, -6],
  RightForeArm: [0, 8, 0],
  LeftArm: [-24, -8, -78],
  LeftForeArm: [0, -20, 0],
  Spine: [6, -8, 0],
  Head: [-2, -4, 0],
};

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
      const c = Math.cos(TAU * clamp01(u) * p.cycles);
      /* 对称步态：不叠预设站姿（预设左右偏置会把 ±摆动抵消成「腿并拢」），直接写对称绝对姿态。
         +X = 后腿蹬方向；摆动腿大腿前摆、膝中期伸直 → 脚送到前面；膝只在回摆段弯；踝随动；躯干/头反配平。 */
      const bones = {};
      const set = (n, x, y = 0, z = 0) => { bones[n] = [x, y, z]; };
      set('LeftUpLeg', 28 * s);
      set('RightUpLeg', -28 * s);
      set('LeftLeg', 30 * Math.max(0, -c));
      set('RightLeg', 30 * Math.max(0, c));
      set('LeftFoot', 8 * s);
      set('RightFoot', -8 * s);
      /* 手臂：先 Z 从 T-Pose 放垂到身侧（同站姿 ±82°），再由 X 绕肩前后摆。
         臂垂下来后 Y 转的是臂自己的长轴（原地扭、手不摆），X 才是绕肩的摆轴：
         实测 X- 向前、X+ 向后（左右同号同向），与同侧腿反相（s>0 左腿后蹬 → 左臂前摆）。
         肘只绕 Y 屈（左 Y- / 右 Y+ 为前屈），前摆的一侧略多屈一点。 */
      set('LeftArm', -28 * s, 0, -82);
      set('RightArm', 28 * s, 0, 82);
      set('LeftForeArm', 0, -(12 + 10 * Math.max(0, s)), 0);
      set('RightForeArm', 0, 12 + 10 * Math.max(0, -s), 0);
      set('Spine', 0, -5 * s, 0);
      set('Head', 0, 5 * s, 0);
      return { bones, hips: yaw(p.facing, 3 * s) };
    },
  },

  run: {
    label: '奔跑',
    group: '移动',
    rate: 1.6,
    frame: (u, p) => {
      const s = swing(u, p.cycles) * p.amp;
      const c = Math.cos(TAU * clamp01(u) * p.cycles);
      const bones = {};
      const set = (n, x, y = 0, z = 0) => { bones[n] = [x, y, z]; };
      set('LeftUpLeg', 36 * s);
      set('RightUpLeg', -36 * s);
      set('LeftLeg', 44 * Math.max(0, -c));
      set('RightLeg', 44 * Math.max(0, c));
      set('LeftFoot', 10 * s);
      set('RightFoot', -10 * s);
      /* 摆臂同走路：Z 放垂、X 绕肩前后摆，摆幅更大；肘深屈 ~80° 前后泵臂 */
      set('LeftArm', -42 * s, 0, -80);
      set('RightArm', 42 * s, 0, 80);
      set('LeftForeArm', 0, -(78 + 12 * Math.max(0, s)), 0);
      set('RightForeArm', 0, 78 + 12 * Math.max(0, -s), 0);
      set('Spine', 8, -6 * s, 0);
      set('Head', -6, 6 * s, 0);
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
        /* 躯干前倾 46+16=62° 时，垂下的手臂若只跟躯干转会整条向后翘；
           臂挂 Spine2 下、X 轴同向相加，给 -66° 抵消前倾让手臂自然垂向地面（多 4° 让手略在身前），肘微屈。 */
        LeftArm: [-66 * k, 0, 0],
        RightArm: [-66 * k, 0, 0],
        LeftForeArm: [0, -12 * k, 0],
        RightForeArm: [0, 12 * k, 0],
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
        /* 下蹲双臂前伸保持平衡：X 负向绕肩前摆（Y 只会让垂臂原地扭） */
        LeftArm: [-68 * k, 0, 0],
        RightArm: [-68 * k, 0, 0],
        LeftForeArm: [0, -20 * k, 0],
        RightForeArm: [0, 20 * k, 0],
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
        /* 躯干前倾 58° → 手臂 X 负向摆到身前偏下（世界前倾约 20°）去够地面，肘微屈 */
        LeftArm: [-80 * k, 0, 0],
        RightArm: [-80 * k, 0, 0],
        LeftForeArm: [0, -12 * k, 0],
        RightForeArm: [0, 12 * k, 0],
      });
      return { bones, hips: yaw(p.facing) };
    },
  },

  throwBall: {
    label: '投掷',
    group: '动态',
    frame: (u, p) => {
      /* 两段曲线：前 35% 从站姿引臂蓄力（上臂抬到肩侧略后、屈肘竖前臂、躯干微后拧），
         后 65% 从蓄力顶点直接挥到出手位（臂向前平送、肘伸直、躯干前送前拧）——
         不经过站姿，否则中途会「先收回再推出去」看着像挥胳膊。 */
      const k = clamp01(u * 1.4);
      const a = p.amp;
      const rest = base('stand');
      const windup = lerpBones(rest, THROW_WINDUP, a);
      const release = lerpBones(rest, THROW_RELEASE, a);
      const bones = k < 0.35
        ? lerpBones(rest, windup, clamp01(k / 0.35))
        : lerpBones(windup, release, clamp01((k - 0.35) / 0.65));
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
        /* 起跳双臂侧上举：左 Z 正向（Z+ 抬）/ 右 Z 负向（Z- 抬），举过水平 */
        LeftArm: [0, 0, 120 * Math.max(0, s)],
        RightArm: [0, 0, -120 * Math.max(0, s)],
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
      /* 站姿起步：右臂向前平送出拳（Z 抬平 + Y 转正前，同 pointFwd 口径），
         左手收在胸前护架（前摆 + 屈肘上举）；躯干前倾、左拧带动右肩前送，头微转。 */
      const bones = base('stand');
      addPose(bones, {
        RightArm: [0, 80 * k, -88 * k],
        RightForeArm: [0, -2 * k, 0],
        LeftArm: [-32 * k, -16 * k, 12 * k],
        LeftForeArm: [0, -82 * k, 0],
        Spine: [4 * k, -10 * k, 0],
        Head: [-2 * k, -8 * k, 0],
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
        /* 踢右腿：左臂前摆、右臂后摆配平（X 绕肩摆，不是 Y 扭转） */
        LeftArm: [-20 * k, 0, 0],
        RightArm: [20 * k, 0, 0],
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
  const set = (n, x, y = 0, z = 0) => { bones[n] = [x, y, z]; };
  /* 左臂平举向前托弓（同 fwd 预设口径：Y- 把水平臂转到正前方，Z 微垂定高度） */
  set('LeftArm', 0, -86, -6);
  set('LeftForeArm', 0, -8, 0);
  /* 右手：上弦时在胸前（水平前伸 + 屈肘），拉满时上臂外展到肩侧略后、肘弯收手到右脸颊前 */
  set('RightArm', -10 * d, 60 - 55 * d, -10 * d);
  set('RightForeArm', 0, 80 + 60 * d, 0);
  /* 拉弓时右肩后撤、胸口略开向目标，头回正看向前方 */
  set('Spine', 2 + 2 * d, -8 * d, 0);
  set('Head', 2, 6 * d, 0);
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
  const pose = def.frame(clamp01(u), params);
  /* 原语表只写躯干 / 四肢：补自然垂手垫底，否则手指停在绑定摊开状（大拇指外张、僵硬）。
     显式写了指骨的帧（手势类）不动。 */
  return { ...pose, bones: withRelaxedHands(pose.bones ?? {}) };
}
