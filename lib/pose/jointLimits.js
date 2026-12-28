/**
 * 关节活动域（cone-twist）限幅 —— 治「自身网格自交」的根。
 *
 * 四条写姿态的通路（FK 拖拽 / 预设套用 / 关键点导入 / 视频重定向）过去只管「转多少」，
 * 没管过「这根骨最多能转多少」，于是肘反折、前臂插进腹腔、双膝互穿全靠运气。
 *
 * 分解（基线 = 绑定姿态；Mixamo 骨架 local +Y 沿骨方向，见 presets.js 顶部的实测轴语义）：
 *   q_rel = bindQ⁻¹ · q_cur
 *   twist = 绕 local +Y 的沿骨扭转        → clamp 到 [twistMin, twistMax]（肘/膝左右镜像，分骨写）
 *   swing = 绕 local X-Z 平面的摆动       → clamp 到 [0, swingMax]，可选 wedge 把摆动轴锁在铰链方向附近
 *   q_cur = bindQ · q_twist' · q_swing'
 * 未越界时 twist ⊕ swing 重构 ≡ q_rel（数学上可证，测试里逐条断言）。
 *
 * 纯四元数数组数学（**不 import three**）—— 浏览器姿势与 scripts/ 下的 Node 脚本共用同一张表，
 * 沿用 src/core/boneFilter.js 的规矩：一处定义，两处消费（历史上 hmr2_to_animation.mjs 里
 * 自写了一份 BONE_LIMITS_DEG，两处各写一份迟早演变成两套规则）。
 */

const DEG = Math.PI / 180;

export const toRad = (d) => (Number.isFinite(d) ? d * DEG : 0);
export const toDeg = (r) => (Number.isFinite(r) ? r / DEG : 0);

// ════════════════════════════════════════════════════════════
// 纯四元数数组数学（q = [x, y, z, w]，与 THREE.Quaternion.toArray 同序）
// ════════════════════════════════════════════════════════════

export function qNorm(q) {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** 单位四元数求逆 = 共轭 */
export const qInv = (q) => [-q[0], -q[1], -q[2], q[3]];

export function qMul(a, b) {
  return [
    a[3] * b[0] + a[0] * b[3] + a[1] * b[2] - a[2] * b[1],
    a[3] * b[1] - a[0] * b[2] + a[1] * b[3] + a[2] * b[0],
    a[3] * b[2] + a[0] * b[1] - a[1] * b[0] + a[2] * b[3],
    a[3] * b[3] - a[0] * b[0] - a[1] * b[1] - a[2] * b[2],
  ];
}

/** 绕局部 +Y（沿骨轴）转 angle 弧度 */
export const qFromY = (angle) => [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)];

/** 绕任意轴转 angle 弧度（内部自动单位化） */
export function qFromAxis(axis, angle) {
  const l = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const s = Math.sin(angle / 2) / l;
  return [axis[0] * s, axis[1] * s, axis[2] * s, Math.cos(angle / 2)];
}

/** 角度折到 (-180, 180] */
export function wrapDeg(d) {
  let x = ((Number(d) || 0) + 180) % 360;
  if (x < 0) x += 360;
  return x - 180;
}

// ════════════════════════════════════════════════════════════
// 活动域表
// ════════════════════════════════════════════════════════════

/**
 * 一条活动域。两种写法都吃：
 *   [twistMin°, twistMax°, swingMax°]
 *   { twist: [min°, max°], swing: max°, wedge: { center: 摆动轴方位°, half: 允许偏° } }
 * wedge 用来把「摆动轴」锁在铰链方向附近（膝盖只能在屈伸面里摆，不许往后折）；
 * 也可写**数组** = 多个允许扇区（髋是球窝关节：前屈要到 125°，后伸只给 35°，
 * 一个扇区盖不住两头，数组才表达得下）。方位角 = atan2(axis.z, axis.x)：local X = 0°，local Z = 90°。
 * 未登记的骨（手指/面部/骨骼变体）= 不限幅，行为与加这张表之前完全一致。
 */
export function normalizeLimit(lim) {
  if (!lim) return null;
  if (lim.norm) return lim; // 已归一（limitOf 的产物）→ 直接返回，二次归一会吃掉 wedges
  if (Array.isArray(lim)) {
    return { norm: true, twist: [lim[0] ?? -180, lim[1] ?? 180], swing: lim[2] ?? 180, wedges: null };
  }
  const raw = Array.isArray(lim.wedge) ? lim.wedge : lim.wedge ? [lim.wedge] : [];
  const wedges = raw
    .filter((w) => w && Number.isFinite(w.center))
    .map((w) => ({
      center: w.center,
      half: Number.isFinite(w.half) ? w.half : 180,
      swing: Number.isFinite(w.swing) ? w.swing : null, // 该扇区的摆角上限（髋后伸只给 35°）
    }));
  return {
    norm: true,
    twist: Array.isArray(lim.twist) ? [lim.twist[0] ?? -180, lim.twist[1] ?? 180] : [-180, 180],
    swing: Number.isFinite(lim.swing) ? lim.swing : 180,
    wedges: wedges.length ? wedges : null,
  };
}

/** 取某根骨的活动域；key 带 #序号（uniqueBoneKeys 的产物）时剥掉再查 */
export function limitOf(shortKey, table = JOINT_LIMITS) {
  if (!shortKey) return null;
  const base = String(shortKey).split('#')[0];
  return normalizeLimit(table[base] ?? null);
}

/**
 * 活动域表（度）—— 数值由 `npm run pose:limits`（scripts/poseLimits.mjs）在仓库 6 副真骨架上
 * 跑「全预设 + 全姿势库」标定，测量依据见 docs/limits-calibration.md。
 *
 * 轴语义（轴探针实测，docs/limits-calibration.md 第 1 节）：
 *   脊柱/颈/头 = local +Y 沿骨；腿 = local -Y；臂 = local X。
 *   于是本表的 twist/swing 一律按「twist = 绕 local +Y，swing = 绕 local X-Z 平面」写，
 *   因为 Mixamo 预设的铰链就是写在 +Y 上（肘 = Y，膝 = X），实测极值与预设同源，
 *   不搞逐骨轴映射（那等于重定义整张表的语义，收益只有可读性）。
 *
 * 落表原则：宁松勿紧。阈值 = 实测极值 + 余量，门禁 = 现有预设与库姿态命中数 0。
 * 左右镜像骨（肘）符号相反，依据 presets.js 的 Left*:[0,-96,…] / Right*:[0,+96,…]。
 * Hips 不登记：整体转身/前倾是表现力所在，转身穿模由动画通路的 yaw 全局化负责。
 */
export const JOINT_LIMITS = {
  /* ── 脊柱 / 颈 / 头：crawl（四肢跪撑）实测 Spine swing 104°、Neck 62°，是预设的地板 ── */
  Spine: { twist: [-45, 45], swing: 110 },
  Spine1: { twist: [-40, 40], swing: 50 },
  Spine2: { twist: [-35, 35], swing: 45 },
  Neck: { twist: [-45, 45], swing: 70 },
  Head: { twist: [-50, 50], swing: 45 },

  /* ── 锁骨：只做小幅抬压，大幅靠上臂（实测极值 0°，给足余量） ── */
  LeftShoulder: { twist: [-25, 25], swing: 45 },
  RightShoulder: { twist: [-25, 25], swing: 45 },

  /* ── 上臂：实测 tw -88..+52 / sw 96；为「手贴近身体」类姿态放宽——
     swing 120 → 150（手搭对肩 / 抱臂 / 手背到腰后合十 = 肱骨内旋与前屈的复合摆动），
     twist ±110 → ±135（肱骨更深的前屈/后摆，如俯身够鞋尖）。预设地板不动。 ── */
  LeftArm: { twist: [-135, 135], swing: 150 },
  RightArm: { twist: [-135, 135], swing: 150 },

  /* ── 肘：铰链写在 local +Y（twist）上，左负右正；swing 55 → 70（更深叉腰 / 抱臂变体
     会把 preset 的 Z 向偏离 46° 推得更外）。
     twist 正方向 = 肘**过伸**：实测 handsBehind（双手背后）用到 44°，是预设的地板。
     解剖上肘不能过伸到 44°，收紧前必须先改这个预设 —— 已在 docs/limits-calibration.md 记账。 ── */
  LeftForeArm: { twist: [-150, 45], swing: 70 },
  RightForeArm: { twist: [-45, 150], swing: 70 },

  /* ── 手（腕）：掌向手势 = Hand 绕自身 local X/Z 转 ±90°、翻掌 = ±180°
     （轴与角度表见 src/pose/handPoses.js，量测见 scripts/handCalibrate.mjs）。
     预设只用到 ±30° 级别，所以放宽这一档对既有预设 / 库姿态仍是恒等的；
     手指骨不在本表（逐骨屈角由手势表层说了算，见 FINGER_CHAINS）。 */
  LeftHand: { twist: [-90, 90], swing: 185 },
  RightHand: { twist: [-90, 90], swing: 185 },

  /* ── 髋（球窝）：为体操幅度放宽（站立一字马 / 贴墙一字马）——
     前屈扇区摆角 125 → 170（地面全前屈 ~150–165°、抬腿贴墙 ~170°；squat/hugKnees 实测 104° 的地板不变），
     后伸扇区摆角 35 → 60、方位角半宽 45 → 60（前屈的后腿后伸 / 控腿；crawl 的「后伸+外展」对角 45° 仍在扇区内），
     twist ±35 → ±60（侧一字马脚尖朝上时的股骨内外旋）。
     放宽只会减少命中、不新增：既有预设与姿势库仍是 0 命中 ── */
  LeftUpLeg: {
    twist: [-60, 60],
    swing: 170,
    wedge: [{ center: 180, half: 100, swing: 170 }, { center: 0, half: 60, swing: 60 }],
  },
  RightUpLeg: {
    twist: [-60, 60],
    swing: 170,
    wedge: [{ center: 180, half: 100, swing: 170 }, { center: 0, half: 60, swing: 60 }],
  },

  /* ── 膝（单铰链）：摆动轴锁在 local X 附近，实测极值 124°（hugKnees）；轴 -50° 之外 = 小腿反折 ── */
  LeftLeg: { twist: [-25, 25], swing: 135, wedge: { center: 0, half: 50 } },
  RightLeg: { twist: [-25, 25], swing: 135, wedge: { center: 0, half: 50 } },

  /* ── 踝 / 趾：kneelSit 实测踝 swing 48° ── */
  LeftFoot: { twist: [-30, 30], swing: 55 },
  RightFoot: { twist: [-30, 30], swing: 55 },
  LeftToeBase: { twist: [-20, 20], swing: 25 },
  RightToeBase: { twist: [-20, 20], swing: 25 },
};

// ════════════════════════════════════════════════════════════
// 拆分 / 限幅
// ════════════════════════════════════════════════════════════

/**
 * 把「绑定 → 当前」的局部旋转拆成 twist / swing。
 * @param {number[]} bindQ 绑定姿态局部四元数
 * @param {number[]} qCur  当前局部四元数
 * @returns {{ rel, twist, swing, axis }} twist° 带符号（绕 local +Y）、swing° 非负、
 *          axis = 摆动轴单位向量 [x,0,z]（swing≈0 时为 null）
 */
export function twistSwingOf(bindQ, qCur) {
  const rel = qMul(qInv(qNorm(bindQ)), qNorm(qCur));
  const tl = Math.hypot(rel[1], rel[3]) || 1;
  const qt = [0, rel[1] / tl, 0, rel[3] / tl];
  const qs = qMul(qInv(qt), rel);
  let twist = 2 * Math.atan2(qt[1], qt[3]) / DEG;
  if (twist > 180) twist -= 360;
  if (twist < -180) twist += 360;
  const swing = (2 * Math.acos(Math.min(1, Math.abs(qs[3])))) / DEG;
  const ax = Math.hypot(qs[0], qs[2]);
  /* 度数**不取整**：限幅要拿它反构造四元数，取整会让「限内不改形」出现 1e-6 级偏离 */
  return {
    rel,
    twist,
    swing,
    axis: ax < 1e-9 ? null : [qs[0] / ax, 0, qs[2] / ax],
  };
}

/**
 * 单根骨限幅。
 * @param {object} o { bindQ, q, lim, toleranceDeg }
 * @returns {{ q, clamped, twist, swing, over: { twist, swing, wedge } }}
 *          未越界时 q ≡ 入参 q（同序单位化），clamped = false。
 */
export function clampQuat({ bindQ, q, lim, toleranceDeg = 0.05 } = {}) {
  const limit = normalizeLimit(lim);
  const ts = twistSwingOf(bindQ, q);
  if (!limit) return { q: qNorm(q), clamped: false, twist: ts.twist, swing: ts.swing, over: { twist: 0, swing: 0, wedge: 0 } };

  /* twist：绕 local +Y，带符号 */
  const tRad = toRad(ts.twist);
  const tClamped = Math.min(toRad(limit.twist[1]), Math.max(toRad(limit.twist[0]), tRad));
  const overTwist = Math.abs(tClamped - tRad) / DEG;
  const qt = qFromY(tClamped);

  /* swing：X-Z 平面内的摆动，锥形限幅 + 可选 wedge 锁轴（每个扇区还可自带摆角上限） */
  const swRad = toRad(ts.swing);
  const swGlobal = toRad(limit.swing);
  let qs;
  let overWedge = 0;
  let swClamped = Math.min(swGlobal, swRad);
  if (!ts.axis) {
    qs = [0, 0, 0, 1]; // 纯 twist，没有摆动
  } else {
    let axis = ts.axis;
    if (limit.wedges) {
      /* 多扇区：选「总越界最小」的那个扇区（髋 = 前屈扇区 125° / 后伸扇区只给 35°） */
      const az = Math.atan2(ts.axis[2], ts.axis[0]) / DEG;
      let best = null;
      for (const w of limit.wedges) {
        const delta = wrapDeg(az - w.center);
        const target = Math.min(w.half, Math.max(-w.half, delta));
        const cap = w.swing === null ? swGlobal : Math.min(swGlobal, toRad(w.swing));
        const overAxis = Math.abs(target - delta);
        const overAngle = Math.max(0, swRad - cap) / DEG;
        const over = overAxis + overAngle;
        if (!best || over < best.over) best = { over, overAxis, az: w.center + target, cap };
      }
      overWedge = best.overAxis;
      swClamped = Math.min(best.cap, swRad);
      const nz = toRad(best.az);
      axis = [Math.cos(nz), 0, Math.sin(nz)];
    }
    qs = qFromAxis(axis, swClamped);
  }
  const overSwing = Math.abs(swClamped - swRad) / DEG;

  const out = qNorm(qMul(qNorm(bindQ), qMul(qt, qs)));
  const over = { twist: +overTwist.toFixed(3), swing: +overSwing.toFixed(3), wedge: +overWedge.toFixed(3) };
  return {
    q: out,
    clamped: over.twist > toleranceDeg || over.swing > toleranceDeg || over.wedge > toleranceDeg,
    twist: ts.twist,
    swing: ts.swing,
    over,
  };
}

/**
 * 批量限幅：绑定记录 + 姿态记录 → 限幅后的记录 + 命中清单。
 * 记录形状与 boneCodec.js 一致：{ key, p, q }（局部，短名 key）。
 * @param {Array} bindRecords 绑定姿态记录（基线）
 * @param {Array} poseRecords 当前姿态记录
 * @param {object} o { table, keys } keys 限定只处理这些 key（IK 链局部限时用）
 * @returns {{ records, hits: [{key, twist, swing, over}], maxOverDeg }}
 */
export function clampRecords(bindRecords, poseRecords, { table = JOINT_LIMITS, keys = null } = {}) {
  const bindMap = new Map((bindRecords ?? []).map((r) => [r.key, r]));
  const only = keys ? new Set(keys) : null;
  const hits = [];
  let maxOverDeg = 0;
  const records = (poseRecords ?? []).map((r) => {
    const lim = limitOf(r.key, table);
    if (!lim || (only && !only.has(r.key))) return r;
    const bind = bindMap.get(r.key);
    if (!bind) return r;
    const res = clampQuat({ bindQ: bind.q, q: r.q, lim });
    const over = Math.max(res.over.twist, res.over.swing, res.over.wedge);
    if (res.clamped) {
      hits.push({ key: r.key, twist: res.twist, swing: res.swing, over: +over.toFixed(2) });
      maxOverDeg = Math.max(maxOverDeg, over);
    }
    return { ...r, q: res.q };
  });
  return { records, hits, maxOverDeg: +maxOverDeg.toFixed(2) };
}

/** 命中清单 → 一行警告文案（进 poseController 的 warnings 通道 / 脚本 console） */
export function summarizeClamp(hits, { max = 4 } = {}) {
  if (!hits?.length) return '';
  const top = hits.slice().sort((a, b) => b.over - a.over).slice(0, max);
  const rest = hits.length - top.length;
  const txt = top.map((h) => `${h.key} 越界 ${h.over.toFixed(1)}°`).join(' · ');
  return `关节活动域限幅：${hits.length} 根${rest > 0 ? `（其余 ${rest} 根省略）` : ''} — ${txt}`;
}

/**
 * 单根 THREE 骨骼按活动域限幅（鸭子类型：只用 bone.quaternion.toArray/fromArray，
 * 本模块不 import three，浏览器与 Node 共用）。
 * @param {object} bone 骨骼（其局部四元数即当前姿态）
 * @param {number[]} bindQ 该骨绑定姿态局部四元数
 * @param {object} o { table } 可换活动域表
 * @returns {boolean} 是否发生了限幅（true = 姿态被拉回可行域）
 */
export function clampBone(bone, bindQ, { table = JOINT_LIMITS } = {}) {
  if (!bone || !bone.quaternion || !bindQ) return false;
  const short = String(bone.name).replace(/^mixamorig\d*[:._\-]*/i, '').split('#')[0];
  const lim = limitOf(short, table);
  if (!lim) return false;
  const res = clampQuat({ bindQ, q: bone.quaternion.toArray(), lim });
  if (!res.clamped) return false;
  bone.quaternion.fromArray(res.q);
  return true;
}


