/**
 * 手部手势库 —— 手指链角度、掌向手势、一键手势表。
 *
 * 存在的理由：手指骨是 20 根（每边 5 指 × 4 骨），逐骨写角度等于让用户敲 40 个数字。
 * 这层把「手势 → 逐骨局部欧拉」的换算收在一处，UI 与宿主命令都只发手势 key 或 0..1 参数。
 *
 * 轴语义全部由 scripts/handCalibrate.mjs 在真骨架上量出来（不是照 Mixamo 文档拍脑袋）：
 *   屈肌（指尖弯向掌心）= 指骨 local Z；左 = 负角、右 = 正角
 *   外展（指离手心中线）= 指骨 local Y；同上左负右正
 *   local X = 滚转：指尖几乎不动 —— 不进 UI
 *   拇指另有一套（拇指骨在绑定期是单位四元数，指段朝「掌下前方」，离掌面 28°、离掌心 10.3cm）：
 *     屈 = local X 正角（两侧同为正，这对镜像不翻号）—— 拇指尖折向掌心（离掌心 10.3 → 6.5cm）
 *     展 = local Y 负角（左）/ 正角（右），上限 55°：拇指跟食指垂直（39° → 86°）、跟手掌共面
 *     （绑定期拇指几乎跟食指平行，展 24° 只开到 58° —— 枪指的拇指看着就贴在手背上立不起来）
 *   掌向（掌心朝哪）= Hand local X / Z：X−90 掌心朝人物前方、X+90 手背朝前、
 *   X±180 掌心朝上、Z+90 掌心朝外、Z−90 掌心朝内（绑定掌向 = 朝下）
 *   Hand 的轴左右不镜像：两手掌心在绑定期都是朝 −Y，同一个局部角对两侧成立
 * 量测口径：绕骨自己的局部轴后乘（与 poseController 写局部欧拉同一口径）。
 * 改这张表前先跑 `npm run hand:calib`，符号写反 = 右手往手背弯。
 */
import * as THREE from 'three';

import { shortBoneName } from './boneCodec.js';

/** 指骨链的骨序（Mixamo 标准：X1 = 指根 / X2、X3 = 中间两段；X4 是指尖末梢标记骨，不写角度） */
export const HAND_FINGERS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];
export const HAND_SIDES = ['Left', 'Right'];

/**
 * 逐骨的屈伸上限（度）与展收上限（度）：curl 的 0..1 按骨分配到这个上限。
 * 拇指只有三节可用骨（Thumb4 是末梢标记），展收只落在指根那节 —— 中间段不参与外展。
 */
export const FINGER_CHAINS = {
  Thumb: [
    { bone: 1, curlDeg: 45, spreadDeg: 55 }, // 展 55°：拇指才跟食指垂直（量测：24° 只开到 58°、55° 到 86°）
    { bone: 2, curlDeg: 50, spreadDeg: 0 },
    { bone: 3, curlDeg: 30, spreadDeg: 0 },
  ],
  Index: [
    { bone: 1, curlDeg: 45, spreadDeg: 14 },
    { bone: 2, curlDeg: 95, spreadDeg: 0 },
    { bone: 3, curlDeg: 45, spreadDeg: 0 },
  ],
  Middle: [
    { bone: 1, curlDeg: 45, spreadDeg: 12 },
    { bone: 2, curlDeg: 95, spreadDeg: 0 },
    { bone: 3, curlDeg: 45, spreadDeg: 0 },
  ],
  Ring: [
    { bone: 1, curlDeg: 45, spreadDeg: 14 },
    { bone: 2, curlDeg: 95, spreadDeg: 0 },
    { bone: 3, curlDeg: 45, spreadDeg: 0 },
  ],
  Pinky: [
    { bone: 1, curlDeg: 45, spreadDeg: 16 },
    { bone: 2, curlDeg: 85, spreadDeg: 0 },
    { bone: 3, curlDeg: 40, spreadDeg: 0 },
  ],
};

/**
 * 屈 / 展的局部轴与左右符号（量测值：四指左负右正，镜像骨必须各自取号）。
 * 拇指的四节骨在绑定期是单位四元数（指段朝掌下前方、离掌面 28°、几乎跟食指平行）：
 *   绕 X 才把拇指尖折向掌心（离掌心 10.3 → 6.5cm），而且两侧同正角 —— 镜像不翻号；
 *   绕 Y（左负右正）在掌面内把拇指绕开食指，开到 55° 才与食指垂直、与手掌共面；
 *   绕 Z 只会把拇指尖抬/压离掌面（跟掌中方向无关），不能当屈用。
 */
export const HAND_AXES = {
  curl: { axis: 'Z', sign: { Left: -1, Right: 1 } },
  spread: { axis: 'Y', sign: { Left: -1, Right: 1 } },
  /** 拇指专用覆盖：屈 = X（折向掌心，两侧同正）、展 = Y（在掌面内绕离食指，左负右正） */
  Thumb: {
    curl: { axis: 'X', sign: { Left: 1, Right: 1 } },
    spread: { axis: 'Y', sign: { Left: -1, Right: 1 } },
  },
};

/** 局部欧拉的槽位：X/Y/Z → 0/1/2（写骨与读回都按这根轴落槽） */
const AXIS_SLOT = { X: 0, Y: 1, Z: 2 };

/**
 * 某指用的屈 / 展轴（拇指走 HAND_AXES.Thumb 覆盖，其余指走默认）；
 * 左右符号仍在调用处按 side 取（镜像骨各自取号）。
 * @param {string} finger HAND_FINGERS 之一
 */
export function handAxesFor(finger = 'Index') {
  const override = HAND_AXES[finger];
  return {
    curl: override?.curl ?? HAND_AXES.curl,
    spread: override?.spread ?? HAND_AXES.spread,
    slotCurl: AXIS_SLOT[override?.curl?.axis ?? HAND_AXES.curl.axis],
    slotSpread: AXIS_SLOT[override?.spread?.axis ?? HAND_AXES.spread.axis],
  };
}

/** 掌向手势：Hand 的局部欧拉（度）—— 两侧同值（见模块头的量测说明） */
export const PALM_FACES = {
  down: { label: '掌心朝下（绑定原样）', euler: [0, 0, 0] },
  front: { label: '掌心朝前（人物正面）', euler: [-90, 0, 0] },
  back: { label: '手背朝前', euler: [90, 0, 0] },
  up: { label: '掌心朝上', euler: [180, 0, 0] },
  outward: { label: '掌心朝外（离身）', euler: [0, 0, 90] },
  inward: { label: '掌心朝内（朝身）', euler: [0, 0, -90] },
};

/** 掌向滑杆的行程（度）：tilt = local X、roll = local Z（与 PALM_FACES 同一套轴） */
export const PALM_TILT_RANGE = [-180, 180];
export const PALM_ROLL_RANGE = [-180, 180];

/**
 * 自然垂手（预设 / 动作原语不写手指时的默认垫底形状）：
 * 四指微屈并向中间合拢（T-Pose 绑定是摊开扇形的，指数/中指差 16°、小指偏 33°），
 * 拇指内收贴近食指（绑定拇指与食指张开 52°，自然手约 22°）—— 不垫这一层，
 * 预设和走路/奔跑片段的手指会停在绑定摊开状，看起来僵硬、大拇指张得过大。
 * spread 为负 = 内收（0..1 是外展，见 handBoneEulers）。
 */
export const RELAXED_HAND = {
  curl: { Thumb: 0.38, Index: 0.25, Middle: 0.3, Ring: 0.35, Pinky: 0.4 },
  spread: { Thumb: -0.75, Index: -1.4, Middle: 0.1, Ring: 0.5, Pinky: 0.85 },
};

/**
 * 一键手势表：curl / spread 是 0..1（标量 = 五指同值，对象 = 逐指给值），
 * spread 允许负值（内收，仅自然手 / 默认垫底用；面板滑杆仍是 0..1 外展），
 * palm = PALM_FACES 的键（null = 掌向不动）。角度上限见 FINGER_CHAINS。
 */
export const HAND_GESTURES = {
  openHand: { label: '手掌张开', group: '手掌', curl: 0, spread: 0.8, palm: 'down' },
  spreadFingers: { label: '十指分开', group: '手掌', curl: 0, spread: 1, palm: 'down' },
  relaxedHand: {
    label: '自然半松',
    group: '手掌',
    curl: RELAXED_HAND.curl,
    spread: RELAXED_HAND.spread,
    palm: 'down',
  },
  fist: {
    label: '握拳',
    group: '握',
    curl: { Thumb: 0.9, Index: 1, Middle: 1, Ring: 1, Pinky: 1 },
    spread: 0,
    palm: 'down',
  },
  halfFist: { label: '半握拳', group: '握', curl: 0.5, spread: 0.08, palm: 'down' },
  drawHook: {
    label: '拉弓钩弦',
    group: '握',
    // 食指 / 中指 / 无名指钩住弦（屈浅，指头不能合死把弦夹住），拇指与掌心收向脸侧
    curl: { Thumb: 0.55, Index: 0.35, Middle: 0.45, Ring: 0.5, Pinky: 0.45 },
    spread: 0.12,
    palm: 'inward',
  },
  claw: {
    label: '爪形（指钩）',
    group: '握',
    curl: { Thumb: 0.5, Index: 0.7, Middle: 0.75, Ring: 0.7, Pinky: 0.65 },
    spread: 0.45,
    palm: 'down',
  },
  pointIndex: {
    label: '食指指点',
    group: '指',
    // 拇指竖直撑开（其余三指握拢）：屈几乎不折，展开到接近与食指垂直
    curl: { Thumb: 0.1, Index: 0, Middle: 1, Ring: 1, Pinky: 1 },
    spread: { Thumb: 0.9, Index: 0.15, Middle: 0.05, Ring: 0.05, Pinky: 0.05 },
    palm: 'front',
  },
  peaceSign: {
    label: '剪刀手（V）',
    group: '指',
    curl: { Thumb: 0.5, Index: 0, Middle: 0, Ring: 1, Pinky: 1 },
    spread: 0.6,
    palm: 'front',
  },
  gunSign: {
    label: '枪指',
    group: '指',
    // 拇指要「立」在掌面内跟食指垂直：屈 0（不折进掌心）、展拉满（55° → 与食指 ~85°）
    curl: { Thumb: 0, Index: 0, Middle: 1, Ring: 1, Pinky: 1 },
    spread: { Thumb: 1, Index: 0.2, Middle: 0.05, Ring: 0.05, Pinky: 0.05 },
    palm: 'front',
  },
  okSign: {
    label: 'OK 环指',
    group: '指',
    curl: { Thumb: 0.72, Index: 0.66, Middle: 0.12, Ring: 0.1, Pinky: 0.08 },
    spread: 0.25,
    palm: 'down',
  },
  thumbExtended: {
    label: '拇指伸出（其余握拢）',
    group: '指',
    curl: { Thumb: 0, Index: 1, Middle: 1, Ring: 1, Pinky: 1 },
    spread: { Thumb: 1 },
    palm: 'down',
  },
  palmUpOffer: { label: '摊手向上', group: '掌向', curl: 0, spread: 0.4, palm: 'up' },
  palmForwardShow: { label: '掌心朝前（展示）', group: '掌向', curl: 0, spread: 0.25, palm: 'front' },
  palmInwardHold: { label: '掌心朝内（端拳）', group: '掌向', curl: 0.15, spread: 0.1, palm: 'inward' },
};

const clamp01 = (v) => Math.min(1, Math.max(0, Number.isFinite(+v) ? +v : 0));
/** 逐指给值 / 全指标量：null = 「这一项没给」→ 不写指骨，别把现成手指姿态抹平。
 *  min/max 放开下界给 spread 用：负值 = 内收（自然手要把 T-Pose 摊开的五指收回来）。 */
const perFinger = (value, finger, { min = 0, max = 1 } = {}) => {
  const clamp = (v) => Math.min(max, Math.max(min, Number.isFinite(+v) ? +v : 0));
  if (value === undefined || value === null) return null;
  if (typeof value === 'number') return clamp(value);
  const hit = value?.[finger];
  return hit === undefined || hit === null ? null : clamp(hit);
};

/** 'both' → 两侧；单侧原样（手势表与面板共用这一条口径） */
export function sidesOf(side = 'both') {
  return side === 'both' ? [...HAND_SIDES] : HAND_SIDES.includes(side) ? [side] : [...HAND_SIDES];
}

/** 某侧某指的骨名（含末梢标记骨：只用来判「这副骨架有没有手指」，不写角度） */
export function fingerBoneNames(side, finger = 'Index') {
  const chain = FINGER_CHAINS[finger] ?? FINGER_CHAINS.Index;
  return [...chain.map((j) => `${side}Hand${finger}${j.bone}`), `${side}Hand${finger}4`];
}

/** 某侧全部手骨（腕 + 五指 1..4）：面板的「缺指骨架」统计用 */
export function handBoneNames(side) {
  return [`${side}Hand`, ...HAND_FINGERS.flatMap((f) => fingerBoneNames(side, f))];
}


/**
 * 手部姿态 → 逐骨**局部欧拉（相对绑定姿态）**。
 * curl / spread 给 0..1（标量或逐指对象）；没给 = 不写那类骨头（掌向手势不该抹平手指）。
 * palm = PALM_FACES 键；palmTilt / palmRoll 直接给度数（面板滑杆走这条）。
 * @param {object} o { side, curl, spread, palm, palmTilt, palmRoll }
 * @returns {{ side: string[], bones: Record<string, number[]> }}
 */
export function handBoneEulers({ side = 'both', curl, spread, palm = null, palmTilt = null, palmRoll = null } = {}) {
  const sides = sidesOf(side);
  const bones = {};
  for (const s of sides) {
    for (const finger of HAND_FINGERS) {
      const axes = handAxesFor(finger);
      const signC = axes.curl.sign[s];
      const signS = axes.spread.sign[s];
      const c = perFinger(curl, finger);
      const sp = perFinger(spread, finger, { min: -2, max: 1 });
      if (c === null && sp === null) continue;
      for (const joint of FINGER_CHAINS[finger]) {
        const euler = [0, 0, 0];
        const curlDeg = c === null ? 0 : c * joint.curlDeg * signC;
        const spreadDeg = sp === null || !joint.spreadDeg ? 0 : sp * joint.spreadDeg * signS;
        euler[axes.slotCurl] = curlDeg;
        euler[axes.slotSpread] = spreadDeg;
        bones[`${s}Hand${finger}${joint.bone}`] = euler;
      }
    }
    /* 掌向：Hand 的局部欧拉（两侧同值 —— 绑定期两手掌心都朝 −Y，见模块头） */
    const face = palm ? PALM_FACES[palm] : null;
    const hasTilt = palmTilt !== null && palmTilt !== undefined;
    const hasRoll = palmRoll !== null && palmRoll !== undefined;
    if (!face && !hasTilt && !hasRoll) continue;
    const tilt = hasTilt ? Number(palmTilt) || 0 : 0;
    const roll = hasRoll ? Number(palmRoll) || 0 : 0;
    bones[`${s}Hand`] = face ? [face.euler[0] + tilt, face.euler[1], face.euler[2] + roll] : [tilt, 0, roll];
  }
  return { side: sides, bones };
}

/**
 * 手势 key + 覆盖参数 → 逐骨局部欧拉（覆盖项缺省走手势表）。
 * @param {string} side 'Left' | 'Right' | 'both'
 * @param {string} key HAND_GESTURES 的键
 * @param {object} [options] { curl, spread, palm, palmTilt, palmRoll }
 * @returns {{ side: string[], bones: Record<string, number[]> } | null} 手势不存在 → null
 */
export function gestureBoneEulers(side, key, options = {}) {
  const gesture = HAND_GESTURES[key];
  if (!gesture) return null;
  return handBoneEulers({
    side,
    curl: options.curl ?? gesture.curl,
    spread: options.spread ?? gesture.spread,
    palm: options.palm ?? gesture.palm ?? null,
    palmTilt: options.palmTilt ?? null,
    palmRoll: options.palmRoll ?? null,
  });
}

/** 骨骼名里是否已有指骨（带不带 mixamorig 前缀 / 重名 #号都算） */
const FINGER_BONE_RE = /Hand(?:Thumb|Index|Middle|Ring|Pinky)\d(?:#\d+)?$/;
export function hasFingerBones(bones = {}) {
  return Object.keys(bones ?? {}).some((name) => FINGER_BONE_RE.test(String(name)));
}

/** 自然垂手的逐骨局部欧拉（默认垫底形状，见 RELAXED_HAND） */
export function relaxedHandBones(side = 'both') {
  return handBoneEulers({ side, curl: RELAXED_HAND.curl, spread: RELAXED_HAND.spread }).bones;
}

/**
 * 姿态补默认自然手：只补表里缺的指骨（已写的手指姿态原样保留，不碰 Hand 腕骨 / 掌向）。
 * 预设与动作原语都没写手指 —— 不补这一层，手就停在绑定的摊开扇形、大拇指外张。
 */
export function withRelaxedHands(bones = {}) {
  const out = { ...bones };
  const relaxed = relaxedHandBones('both');
  for (const [name, deg] of Object.entries(relaxed)) {
    if (!(name in out)) out[name] = [...deg];
  }
  return out;
}

/** 手势清单（面板按钮 / 宿主词表：按 group 成组，顺序即表序） */
export function listGestures() {
  return Object.entries(HAND_GESTURES).map(([key, g]) => ({
    key,
    label: g.label,
    group: g.group,
    palm: g.palm ?? null,
    curl: g.curl ?? 0,
    spread: g.spread ?? 0,
  }));
}


/**
 * 局部欧拉（相对绑定）→ 面板读数：把写回骨头这件事还原成滑杆值。
 * curl / spread 取该指各骨的**最大值** —— 逐骨给值的姿态读回来不缩水。
 * @param {string} side 'Left' | 'Right'
 * @param {Record<string, number[]>} eulers {短名: [X,Y,Z]}（四指 Z = 屈 / Y = 展；拇指 X = 屈 / Y = 展）
 */
export function handParamsFromEulers(side, eulers = {}) {
  const curl = {};
  const spread = {};
  for (const finger of HAND_FINGERS) {
    const axes = handAxesFor(finger);
    const signC = axes.curl.sign[side];
    const signS = axes.spread.sign[side];
    let c = 0;
    let s = 0;
    for (const joint of FINGER_CHAINS[finger]) {
      const deg = eulers[`${side}Hand${finger}${joint.bone}`] ?? [0, 0, 0];
      c = Math.max(c, clamp01(((Number(deg[axes.slotCurl]) || 0) * signC) / joint.curlDeg));
      if (joint.spreadDeg) s = Math.max(s, clamp01(((Number(deg[axes.slotSpread]) || 0) * signS) / joint.spreadDeg));
    }
    curl[finger] = c;
    spread[finger] = s;
  }
  const hand = eulers[`${side}Hand`] ?? [0, 0, 0];
  return { curl, spread, palmTilt: Number(hand[0]) || 0, palmRoll: Number(hand[2]) || 0 };
}

/**
 * MediaPipe HandLandmarker 的 21 点序：0 腕，1-4 拇指（CMC / MCP / IP / TIP），
 * 5-8 食指、9-12 中指、13-16 无名指、17-20 小指（各自 MCP / PIP / DIP / TIP）。
 */
export const MP_HAND_INDEX = {
  wrist: 0,
  Thumb: [1, 2, 3, 4],
  Index: [5, 6, 7, 8],
  Middle: [9, 10, 11, 12],
  Ring: [13, 14, 15, 16],
  Pinky: [17, 18, 19, 20],
};

/** 自然松手时各指与中指指根方向的夹角（度）：外展量要减掉它才是「主动张开」 */
const SPREAD_NOMINAL = { Thumb: 55, Index: 8, Middle: 0, Ring: 8, Pinky: 18 };

const _sub = (a, b) => [a[0] - b[0], a[1] - b[1], (a[2] ?? 0) - (b[2] ?? 0)];
const _angleDeg = (u, v) => {
  const lu = Math.hypot(u[0], u[1], u[2]);
  const lv = Math.hypot(v[0], v[1], v[2]);
  if (lu < 1e-6 || lv < 1e-6) return 180;
  const c = Math.min(1, Math.max(-1, (u[0] * v[0] + u[1] * v[1] + u[2] * v[2]) / (lu * lv)));
  return (Math.acos(c) * 180) / Math.PI;
};
/** 关节弯曲量 = 180° − 两侧骨段夹角（伸直 = 0） */
const _flexAt = (a, o, b) => Math.max(0, 180 - _angleDeg(_sub(a, o), _sub(b, o)));

/**
 * 21 点手部关键点 → 指骨局部欧拉（相对绑定）+ 面板口径的屈 / 展读数。
 *
 * 与手势表的差别：手势表是一条曲线套到整根手指（同一 curl 乘每节上限），
 * 这里的角度是**逐节量出来的**（指根 / 中节 / 末节各用自己那节的上限封顶），
 * 所以半握、勾指这类姿态能保留。左右符号仍取 HAND_AXES，与面板写骨同一条口径。
 *
 * 只写指骨、不写腕骨：手掌朝向由 HMR2 的腕关节带进来了，再叠一层掌向是双计。
 * @param {string} side 'Left' | 'Right'
 * @param {number[][]} landmarks 21 个点（[x, y] 像素或 [x, y, z]）
 * @returns {{ bones: Record<string, number[]>, curl: Record<string, number>, spread: Record<string, number> } | null}
 */
export function handBonesFromLandmarks(side, landmarks = []) {
  if (!HAND_SIDES.includes(side) || !Array.isArray(landmarks) || landmarks.length < 21) return null;
  const at = (i) => landmarks[i];
  const midDir = _sub(at(10), at(9));
  const bones = {};
  const curl = {};
  const spread = {};
  for (const finger of HAND_FINGERS) {
    const [i0, i1, i2, i3] = MP_HAND_INDEX[finger];
    const axes = handAxesFor(finger);
    const chain = FINGER_CHAINS[finger];
    const signC = axes.curl.sign[side];
    const signS = axes.spread.sign[side];
    /* 拇指只有 4 个点覆盖 3 节骨（CMC→MCP→IP→TIP）：末节没有单独观测，取中节的一半 */
    const seg = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1], (b[2] ?? 0) - (a[2] ?? 0));
    /* 指根的屈不能用「腕—掌—指」的夹角量：摊平的手本来就有这个夹角，测出来是假屈。
       用整根手指的弓形曲率补：折线长与弦长之比越小越蜷（摊平 = 0，握拳接近 1）。 */
    const poly = seg(at(i0), at(i1)) + seg(at(i1), at(i2)) + seg(at(i2), at(i3));
    const chord = seg(at(i0), at(i3));
    const knuckle = poly > 1e-6 ? clamp01(1 - chord / poly) : 0;
    const flexes = finger === 'Thumb'
      ? [knuckle * chain[0].curlDeg, _flexAt(at(i0), at(i1), at(i2)), _flexAt(at(i1), at(i2), at(i3)) * 0.5]
      : [knuckle * chain[0].curlDeg, _flexAt(at(i0), at(i1), at(i2)), _flexAt(at(i1), at(i2), at(i3))];
    const angle = _angleDeg(_sub(at(i1), at(i0)), midDir);
    const sp = clamp01((angle - (SPREAD_NOMINAL[finger] ?? 0)) / Math.max(1, chain[0].spreadDeg));
    chain.forEach((joint, k) => {
      const euler = [0, 0, 0];
      euler[axes.slotCurl] = +(Math.min(joint.curlDeg, flexes[k] ?? 0) * signC).toFixed(1);
      if (k === 0 && joint.spreadDeg) euler[axes.slotSpread] = +(sp * joint.spreadDeg * signS).toFixed(1);
      bones[`${side}Hand${finger}${joint.bone}`] = euler;
    });
    /* 面板读数：逐节弯曲除以该节上限再平均（与 handParamsFromEulers 的 0..1 口径一致） */
    curl[finger] = clamp01(
      flexes.reduce((n, f, k) => n + clamp01(f / Math.max(1, chain[k]?.curlDeg ?? 45)), 0) / flexes.length,
    );
    spread[finger] = sp;
  }
  return { bones, curl, spread };
}

/**
 * 屈 / 展读数 → 最接近的手势表 key（只做标签：写骨走 handBonesFromLandmarks，不套手势曲线）。
 * @param {{curl: Record<string, number>, spread: Record<string, number>}} params
 */
export function gestureFromParams({ curl = {}, spread = {} } = {}) {
  let best = null;
  let bestD = Infinity;
  for (const [key, g] of Object.entries(HAND_GESTURES)) {
    let d = 0;
    for (const finger of HAND_FINGERS) {
      const gc = typeof g.curl === 'number' ? g.curl : g.curl?.[finger] ?? 0;
      const gs = typeof g.spread === 'number' ? g.spread : g.spread?.[finger] ?? 0;
      d += ((curl[finger] ?? 0) - gc) ** 2 + ((spread[finger] ?? 0) - gs) ** 2;
    }
    if (d < bestD) {
      bestD = d;
      best = key;
    }
  }
  return best;
}

/**
 * 把局部欧拉（相对绑定姿态）落到骨头树上 —— 纯骨头操作，浏览器 / Node 共用这一条。
 * 绑定四元数优先取 bind 表（{短名: [x,y,z,w]}），退回 bone.userData.bindQ，再退回单位四元数。
 * @param {THREE.Object3D} hips 髋骨子树
 * @param {Record<string, number[]>} bones {短名: [X,Y,Z]}
 * @param {object} o { bind }
 * @returns {{ applied: string[], missing: string[] }} missing = 这副骨架里没有的骨头
 */
export function applyHandEulers(hips, bones = {}, { bind = null } = {}) {
  const applied = [];
  const missing = [];
  const names = Object.keys(bones);
  if (!hips) return { applied, missing: names };
  const byShort = new Map();
  hips.traverse((o) => {
    if (o.isBone) byShort.set(shortBoneName(o.name), o);
  });
  const bindQ = new THREE.Quaternion();
  const degQ = new THREE.Quaternion();
  const e = new THREE.Euler();
  for (const name of names) {
    const deg = bones[name];
    const bone = byShort.get(name);
    if (!bone) {
      missing.push(name);
      continue;
    }
    const src = bind?.[name] ?? bone.userData?.bindQ ?? null;
    if (Array.isArray(src) && src.length === 4) bindQ.fromArray(src);
    else bindQ.identity();
    e.set(
      THREE.MathUtils.degToRad(Number(deg[0]) || 0),
      THREE.MathUtils.degToRad(Number(deg[1]) || 0),
      THREE.MathUtils.degToRad(Number(deg[2]) || 0),
      'XYZ',
    );
    degQ.setFromEuler(e);
    bone.quaternion.copy(bindQ).multiply(degQ);
    applied.push(name);
  }
  hips.updateMatrixWorld(true);
  return { applied, missing };
}

