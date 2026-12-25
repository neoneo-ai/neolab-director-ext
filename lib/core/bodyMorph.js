/**
 * 区域级网格形变（P1）—— 纯逻辑层（浏览器与 Node 共用，不 import three、不碰 DOM）。
 *
 * 为什么是「区域形变」而不是「形状参数」：P0 实验（.tmp-diag/p0-report.md）已否证
 * 剪影拟合驱动 SMPL betas 这条路 —— 合理先验下 β 位移恒为 0，无先验时全撞 ‖β‖≤3 边界
 * 换来身高 +25cm 的畸形解。结论是：**PoseMy 那套细腰 / 宽髋 / 长腿的审美在 SMPL 线性
 * 形状空间之外**，只能在网格层做。于是这里不碰 betas，直接在这具身体已有的网格上，
 * 按解剖锚点做局部尺度形变。
 *
 * 三个设计要点（这层能用的前提）：
 *  1. **锚点来自骨骼，不来自网格**：22 根 Mixamo 骨（Hips / Spine* / *Arm / *UpLeg …）
 *     在任何一具 Mixamo 骨架里都在，所以腰在哪、腿轴在哪、肩在哪是**量出来的**，
 *     不是按 y 写死的常数 —— 1.60m 与 1.90m 的素体用同一个参数得到的是同一个相对变化。
 *  2. **只动绑定姿态（bind pose）的顶点**：蒙皮权重定义在绑定姿态上 → 改绑定姿态的
 *     顶点 = 身体变粗 / 变长，姿势、FK、CCD IK、预设、限位**零改动照常工作**
 *     （tests/bodyMorph.node.test.mjs 的「绑定姿态 LBS 复现形变后顶点」就是这条自检）。
 *  3. **过渡用 smoothstep，不用硬边界**：每个区域的影响权重 = 轴带（band）× 径向衰减，
 *     两端都平滑到 0 → C0 连续，网格不会在带的边缘裂开；每顶点每方向的合成尺度再夹进
 *     [MIN_FACTOR, MAX_FACTOR]，把「腰缩成一条线」这类自交解挡在数值层。
 *
 * 单位：内部权重与带宽度全部按**米**算，进出接口乘 unitScale（米制 GLB = 1，
 * 厘米制 Mixamo = 100）—— 与 src/pose/bodyRadii.js 的 unitScale 口径同源。
 */

/* ── 参数表 ─────────────────────────────────────────────────────────── */

/**
 * 形变参数表：全部是**乘子**（1 = 不变），每个参数只驱动自己那片区域、方向唯一（单调）。
 * 范围写死在这里 —— UI 滑杆、持久化校验、烘焙 CLI 共用这一份，不分叉。
 */
export const MORPH_PARAM_SPECS = [
  { id: 'height', label: '身高', min: 0.75, max: 1.35, step: 0.01, group: '长度', metric: 'heightCm' },
  { id: 'legLen', label: '腿长', min: 0.70, max: 1.45, step: 0.01, group: '长度', metric: 'legCm' },
  { id: 'armLen', label: '臂长', min: 0.70, max: 1.40, step: 0.01, group: '长度', metric: 'armCm' },
  { id: 'waist', label: '腰围', min: 0.50, max: 1.70, step: 0.01, group: '围度', metric: 'waistCm' },
  { id: 'chest', label: '胸围', min: 0.55, max: 1.70, step: 0.01, group: '围度', metric: 'chestCm' },
  { id: 'bust', label: '胸部', min: 0.50, max: 2.00, step: 0.01, group: '围度', metric: 'bustCm' },
  { id: 'hip', label: '髋臀', min: 0.55, max: 1.75, step: 0.01, group: '围度', metric: 'hipCm' },
  { id: 'shoulder', label: '肩宽', min: 0.55, max: 1.70, step: 0.01, group: '围度', metric: 'shoulderCm' },
  { id: 'legThick', label: '腿粗', min: 0.50, max: 1.70, step: 0.01, group: '围度', metric: 'legGirthCm' },
  { id: 'armThick', label: '臂粗', min: 0.50, max: 1.70, step: 0.01, group: '围度', metric: 'armGirthCm' },
  { id: 'head', label: '头围', min: 0.60, max: 1.45, step: 0.01, group: '围度', metric: 'headCm' },
];

export const MORPH_PARAM_IDS = MORPH_PARAM_SPECS.map((s) => s.id);
export const MORPH_SPEC_BY_ID = Object.fromEntries(MORPH_PARAM_SPECS.map((s) => [s.id, s]));

/** 每顶点每方向的合成尺度上下限（挡住自交 / 塌成一个点的解） */
export const MIN_FACTOR = 0.30;
export const MAX_FACTOR = 3.40;
/** 单顶点最大位移（米）：超过它说明权重串到了不该动的区域 */
export const MAX_DISPLACEMENT_M = 1.30;

/** 区域预设：UI 一键套用 + CLI --preset 共用（值就是参数乘子） */
export const MORPH_PRESETS = {
  neutral: { label: '原样（不形变）', params: {} },
  'posemy-female': {
    label: 'PoseMy 风格女体（细腰宽髋长腿）',
    params: { height: 1.02, legLen: 1.12, armLen: 1.03, waist: 0.86, hip: 1.14, chest: 0.97, bust: 1.25, shoulder: 0.92, head: 0.96, armThick: 0.95 },
  },
  'long-leg': { label: '长腿（腰略细）', params: { legLen: 1.20, height: 1.03, waist: 0.92 } },
  'slim-waist-wide-hip': { label: '细腰宽髋（身高不变）', params: { waist: 0.78, hip: 1.24, chest: 0.98, bust: 1.15 } },
  'athletic-male': { label: '运动男体（宽肩窄腰四肢粗）', params: { shoulder: 1.24, chest: 1.12, bust: 0.82, waist: 0.9, armThick: 1.15, legThick: 1.10 } },
  petite: { label: '娇小（整体缩、腿略长）', params: { height: 0.88, legLen: 1.08, head: 1.04, armThick: 0.92 } },
};

/* ── 参数归一 ───────────────────────────────────────────────────────── */

/**
 * 参数归一：认不出的丢掉、非有限的丢掉、超范围的**夹到边界**并记原因。
 * 从 localStorage 读回来的脏数据（手改过的 / 旧版字段）不许形变出畸形网格。
 * @param {object|null} input { [paramId]: number }
 * @returns {{ ok: boolean, morph: object, notes: string[] }}
 */
export function normalizeMorph(input) {
  const morph = {};
  const notes = [];
  if (!input || typeof input !== 'object') return { ok: true, morph, notes: [] };
  for (const spec of MORPH_PARAM_SPECS) {
    const raw = input[spec.id];
    if (raw === undefined || raw === null) continue;
    const v = Number(raw);
    if (!Number.isFinite(v)) { notes.push(`「${spec.label}」不是数，已忽略`); continue; }
    const clamped = Math.min(spec.max, Math.max(spec.min, v));
    if (clamped !== v) notes.push(`「${spec.label}」${v.toFixed(3)} 超出 ${spec.min}~${spec.max}，已夹到 ${clamped.toFixed(2)}`);
    morph[spec.id] = clamped;
  }
  const known = new Set(MORPH_PARAM_IDS);
  for (const k of Object.keys(input)) {
    if (!known.has(k)) notes.push(`不认识的形变参数「${k}」，已忽略`);
  }
  return { ok: notes.length === 0, morph, notes };
}

/** 「有没有真的形变」：全部参数都缺省或等于 1 = 几何上等于绑定姿态（UI「重置」与烘焙 CLI 都认它） */
export function isIdentityMorph(morph) {
  const { morph: m } = normalizeMorph(morph);
  return MORPH_PARAM_IDS.every((k) => m[k] === undefined || Math.abs(m[k] - 1) < 1e-6);
}

/** 人话摘要（面板状态行 / CLI 报告 / meta 注释同一口径） */
export function describeMorph(morph) {
  const { morph: m } = normalizeMorph(morph);
  const parts = MORPH_PARAM_SPECS.filter((s) => m[s.id] !== undefined)
    .map((s) => `${s.label} ${Math.round(m[s.id] * 100)}%`);
  return parts.length ? parts.join(' · ') : '原样（不形变）';
}

/** 参数 → CLI 的 `k=v,k=v` 串（面板「复制烘焙命令」用） */
export function morphToString(morph) {
  const { morph: m } = normalizeMorph(morph);
  return MORPH_PARAM_SPECS.filter((s) => m[s.id] !== undefined)
    .map((s) => `${s.id}=${m[s.id].toFixed(3)}`).join(',');
}

/** CLI / URL 的 `k=v,k=v` → 参数表（认不出的片段忽略并记原因） */
export function morphFromString(str) {
  const morph = {};
  const notes = [];
  for (const part of String(str ?? '').split(',')) {
    const t = part.trim();
    if (!t) continue;
    const i = t.indexOf('=');
    const id = (i < 0 ? t : t.slice(0, i)).trim();
    if (!MORPH_SPEC_BY_ID[id]) { notes.push(`不认识的形变参数「${id}」，已忽略`); continue; }
    const v = Number(i < 0 ? NaN : t.slice(i + 1));
    if (!Number.isFinite(v)) { notes.push(`「${MORPH_SPEC_BY_ID[id].label}」的值不是数，已忽略`); continue; }
    const spec = MORPH_SPEC_BY_ID[id];
    const clamped = Math.min(spec.max, Math.max(spec.min, v));
    if (clamped !== v) notes.push(`「${spec.label}」${v} 超出范围，已夹到 ${clamped.toFixed(2)}`);
    morph[id] = clamped;
  }
  return { morph, notes };
}



/* ── 平滑工具（这层的全部连续性都从这里来）─────────────────────────── */

/** smoothstep(0..1)：两端导数为 0 → 带的边界不产生折痕 */
function smoothstep01(t) {
  const x = t <= 0 ? 0 : t >= 1 ? 1 : t;
  return x * x * (3 - 2 * x);
}

/** 斜坡：v=a 时 0，v=b 时 1（b<a 反向；a===b 退化阶跃） */
function ramp(v, a, b) {
  if (b === a) return v >= b ? 1 : 0;
  return smoothstep01((v - a) / (b - a));
}

/** 轴带权重：[c-full, c+full] 内 = 1，[c-zero, c+zero] 外 = 0，中间平滑过渡 */
function band(v, center, full, zero) {
  return ramp(v, center - zero, center - full) * (1 - ramp(v, center + full, center + zero));
}

/** 左右分侧权重：x=-w 全右（0）、x=+w 全左（1），胯部 x=0 附近平滑混合（不产生胯部裂缝） */
function sideWeight(x, w) {
  return ramp(x, -w, w);
}

/** 椭圆周长（Ramanujan 二级近似）：宽 / 深 → 围度 */
export function ellipsePerimeter(width, depth) {
  const a = Math.max(0, width) / 2;
  const b = Math.max(0, depth) / 2;
  if (a <= 0 || b <= 0) return 0;
  return Math.PI * (3 * (a + b) - Math.sqrt(Math.max(0, (3 * a + b) * (a + 3 * b))));
}

const hypot3 = (x, y, z) => Math.sqrt(x * x + y * y + z * z);
const cross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];
const norm3 = (v) => {
  const l = hypot3(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};
const clampF = (f) => (f < MIN_FACTOR ? MIN_FACTOR : f > MAX_FACTOR ? MAX_FACTOR : f);

/* ── 锚点与形变上下文 ──────────────────────────────────────────────── */

/** 建锚点必须的骨骼短名（22 骨 Mixamo 规范的核心子集：SMPL 产物与 Mixamo GLB 都有） */
export const REQUIRED_JOINTS = [
  'Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head',
  'LeftArm', 'RightArm', 'LeftForeArm', 'RightForeArm', 'LeftHand', 'RightHand',
  'LeftUpLeg', 'RightUpLeg', 'LeftLeg', 'RightLeg', 'LeftFoot', 'RightFoot',
];

/** 带宽度与径向衰减（米）：解剖量，与身高无关，进出几何空间时乘 unitScale */
/** 形变调参表（导出给 E2E / 标定脚本：滑杆手感是量出来的，不许写死在别处） */
export const C = {
  SIDE_W: 0.05,
  /** 腿长：髋关节往下多少距离进入「全额拉伸」 */
  LEG_TRANS: 0.22,
  /** 腿轴径向：内侧全影响、外侧不影响 */
  LEG_NEAR: 0.055, LEG_FAR: 0.20,
  /** 臂长：肩袖区不动，ARM_FULL 之后全额拉伸；臂轴径向同上 */
  ARM_START: 0.05, ARM_FULL: 0.24, ARM_NEAR: 0.055, ARM_FAR: 0.19,
  WAIST_FULL: 0.050, WAIST_ZERO: 0.15, WAIST_NEAR: 0.10, WAIST_FAR: 0.26,
  CHEST_FULL: 0.09, CHEST_ZERO: 0.23, CHEST_NEAR: 0.12, CHEST_FAR: 0.32,
  /* 胸部（乳房）：紧支撑椭球核的**球形隆起** —— 中心落在乳房 apex（胸骨中点两侧、胸腔带中点偏下），
     位移沿胸腔轴的外法线 + 越往下越大的下垂分量 + 乳头顶点。核外**精确为 0**（边界 = 中心 y ± 竖向
     半径，tests 钉住这条）→ 位移不会泄进肚子 / 腿；边界处值与导数同为 0（C¹）→ 下缘不留折痕。
     BUST_AMP = 乘子每 +100% 的位移幅（米）；核半径 = 整个乳房的尺寸。 */
  BUST_DX: 0.062, BUST_DY: -0.07,
  /* 竖向核**上下不对称**：上半（锁骨方向）半径大 → 凸出平滑并入胸壁，不留折缝；
     下半半径小 → 乳房下缘收得满（泪滴形 + 下皱襞）。ybot 胸前三角形粗，上缘梯度一陡就撕开 */
  BUST_RX: 0.135, BUST_RY_UP: 0.17, BUST_RY_DOWN: 0.1, BUST_RZ: 0.12,
  BUST_INSET: 0.05, BUST_AMP: 0.18,
  /** 胸骨压平带（分侧 + 中间不凸 → 挤出乳沟，也不会把两侧乳球在正中拉成一块板） */
  BUST_MID: 0.06,
  /** 大胸往下坠：乘子每 +100% 中心下移；下垂分量 = 位移 × 此比例 × 下半权重 */
  BUST_PTOSIS: 0.035, BUST_DROOP: 0.65,
  /** 乳头顶点：随乳房长大而挺（核要铺得开：SMPL 胸前三角形约 2~3cm，核太窄会顶出一个包） */
  NIPPLE_DY: 0.012, NIPPLE_RZ: 0.06, NIPPLE_R: 0.045, NIPPLE_AMP: 0.009,
  /** 髋带向上只到骨盆上缘（拉到腰 band 的高度 = 细腰滑杆被髋的滑杆抵消，两个滑杆就没意义了） */
  HIP_FULL: 0.07, HIP_ZERO: 0.17, HIP_NEAR: 0.12, HIP_FAR: 0.34,
  SHOULDER_UP_FULL: 0.04, SHOULDER_UP_ZERO: 0.17,
  SHOULDER_DOWN_FULL: 0.07, SHOULDER_DOWN_ZERO: 0.26,
  SHOULDER_NEAR: 0.17, SHOULDER_FAR: 0.36,
  HEAD_UP_FULL: 0.03, HEAD_UP_ZERO: 0.14, HEAD_DOWN_FULL: 0.02, HEAD_DOWN_ZERO: 0.16,
  HEAD_NEAR: 0.10, HEAD_FAR: 0.26,
  /** 腿粗上界（胯以下一点）与下界（踝以下到脚不增粗） */
  LEG_THICK_HI: 0.03, LEG_THICK_FOOT: 0.06, LEG_THICK_RAMP: 0.14,
};

/** 骨段轴（根 → 末端）+ 截面正交基，腿与臂共用同一构造；key 用于锚点缓存 */
function segment(root, mid, end, side, key) {
  const dir = norm3([end[0] - root[0], end[1] - root[1], end[2] - root[2]]);
  const ref = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const e1 = norm3(cross(ref, dir));
  const e2 = norm3(cross(dir, e1));
  return {
    key, side, root, mid, end, dir, e1, e2,
    len: hypot3(end[0] - root[0], end[1] - root[1], end[2] - root[2]),
  };
}

/**
 * 关节表 → 形变上下文（锚点全部换算到米，内部计算一律米制）。
 * @param {Record<string, number[]>} joints { 骨骼短名: [x,y,z] }，单位 = 几何空间单位
 *        （SMPL 产物 = 米；Mixamo GLB = 厘米）
 * @param {object} o { unitScale } 几何空间单位数 / 米（米制 = 1，厘米制 = 100）
 * @returns {{ok:boolean, ctx:object|null, error:string|null}}
 */
export function createMorphContext(joints, { unitScale = 1 } = {}) {
  const missing = REQUIRED_JOINTS.filter(
    (n) => !Array.isArray(joints?.[n]) || joints[n].length < 3 || !joints[n].slice(0, 3).every(Number.isFinite),
  );
  if (missing.length) return { ok: false, ctx: null, error: `缺少骨骼关节：${missing.join(' / ')}` };

  const us = Number.isFinite(unitScale) && unitScale > 0 ? unitScale : 1;
  const J = {};
  for (const n of REQUIRED_JOINTS) {
    const p = joints[n];
    J[n] = [p[0] / us, p[1] / us, p[2] / us];
  }

  const lerp = (a, b, t) => a + (b - a) * t;
  const legL = segment(J.LeftUpLeg, J.LeftLeg, J.LeftFoot, 1, 'legL');
  const legR = segment(J.RightUpLeg, J.RightLeg, J.RightFoot, -1, 'legR');
  const armL = segment(J.LeftArm, J.LeftForeArm, J.LeftHand, 1, 'armL');
  const armR = segment(J.RightArm, J.RightForeArm, J.RightHand, -1, 'armR');

  const hipsY = J.Hips[1];
  const chestY = J.Spine2[1];
  /* 腰 = 髋 → 胸带按解剖比例取点（写死绝对高度 = 换个身高的素体腰就跑位） */
  const waistY = lerp(hipsY, chestY, 0.30);
  const pelvisY = hipsY - 0.04;
  const shoulderY = (J.LeftArm[1] + J.RightArm[1]) / 2;
  const shoulderX = Math.abs(J.LeftArm[0] - J.RightArm[0]) / 2;
  const neckY = J.Neck[1];
  const headCenter = [J.Head[0], J.Head[1] + 0.09, J.Head[2]];

  /* 胸前面 z（乳房核中心要落在皮肤里侧，凸起才像从身上长出来）：
     胸腔是椭球，前面深度 ≈ 0.55 × 肩半宽 —— 量过 SMPL 产物（0.536~0.562 稳定），
     不必吃顶点，锚点口径与其余滑杆一致 */
  const chestFrontZ = J.Spine2[2] + 0.55 * shoulderX;

  return {
    ok: true,
    error: null,
    ctx: { unitScale: us, joints: J, legL, legR, armL, armR, hipsY, waistY, chestY, pelvisY, shoulderY, shoulderX, neckY, headCenter, chestFrontZ },
  };
}
/* ── 形变核心（逐点映射：网格顶点与骨骼锚点走同一条链，绝不分叉）──── */

/** 参数 → 全 10 个乘子都在的表（缺省补 1 = 恒等） */
export function resolveMorphParams(morphIn) {
  const { morph } = normalizeMorph(morphIn);
  const P = {};
  for (const id of MORPH_PARAM_IDS) P[id] = morph[id] ?? 1;
  return P;
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, k) => [a[0] * k, a[1] * k, a[2] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

/**
 * 造一条形变映射。**每步的锚点是「前序步骤作用后的关节」**，不是绑定坐标 ——
 * 肩加宽之后臂轴就跟着加宽后的肩走，腿加长之后腿粗绕的是加长后的腿轴。
 * 空参数时每步都恒等 → 输出逐位等于输入（tests/bodyMorph.node.test.mjs 钉这条）。
 * @param {object} ctx createMorphContext().ctx（米制）
 * @param {object} morphIn 形变参数（未归一也认）
 * @returns {(p:number[], stats?:object|null)=>number[]} 绑定姿态单点映射（米 → 米）
 */
/**
 * 胸前面 z（米）：从**网格**量（乳房核中心必须落在真实皮肤里侧，锚点代理只是兜底）。
 * 取胸腔带内、肩宽以内顶点的前 10% 分位 —— 逐行取最前会被单个尖顶点带走，分位稳。
 * 量不到（顶点太少 / 带外）返回 null，由调用方退回锚点代理。
 */
export function estimateChestFrontZ(positions, ctx) {
  const us = ctx.unitScale;
  const sx = Math.abs(ctx.joints.LeftArm[0] - ctx.joints.RightArm[0]) / 2;
  const zs = [];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    const y = positions[i + 1] / us, x = positions[i] / us;
    if (Math.abs(y - ctx.chestY) > 0.10) continue;
    /* 只量胸前区（±16cm）：肩宽以内会把三角肌 / 上臂卷进来，前面就量浅了 */
    if (Math.abs(x) > Math.min(sx * 1.1, 0.16)) continue;
    zs.push(positions[i + 2] / us);
  }
  if (zs.length < 24) return null;
  zs.sort((a, b) => a - b);
  return zs[Math.floor(zs.length * 0.95)];
}

export function createMorphMapper(ctx, morphIn, chestFrontZ = null) {
  const P = resolveMorphParams(morphIn);
  const frontZ = Number.isFinite(chestFrontZ) ? chestFrontZ : ctx.chestFrontZ;
  const steps = [];
  /**
   * 每步**在构建时**取「前序步骤合成后的锚点」：前序快照不含自己 → 不会自递归；
   * 锚点与顶点无关，算一次就够（6890 个顶点共用同一批骨段）。
   * @param {(A:{prefix:Function, segOf:Function}) => (q:number[])=>number[]} make
   */
  const step = (make) => {
    const prefixSteps = steps.slice();
    const prefix = (q) => { let r = q; for (const s of prefixSteps) r = s(r); return r; };
    const segOf = (bind) => segment(prefix(bind.root), prefix(bind.mid), prefix(bind.end), bind.side, bind.key);
    steps.push(make({ prefix, segOf }));
  };

  /* ① 肩宽：只动 X。颈根以上衰减为 0（脖子不会被加宽），胸带以下衰减为 0；
     肩峰以内绕体轴缩放，肩峰以外（手臂）跟着肩关节**刚性平移** → 加宽肩膀不会把臂长拉短 */
  step(() => {
    const shX = ctx.shoulderX;
    return (q) => {
      if (P.shoulder === 1) return q;
      const [x, y, z] = q;
      const bandY = ramp(y, ctx.shoulderY - C.SHOULDER_DOWN_ZERO, ctx.shoulderY - C.SHOULDER_DOWN_FULL)
        * (1 - ramp(y, ctx.shoulderY + C.SHOULDER_UP_FULL, ctx.shoulderY + C.SHOULDER_UP_ZERO));
      const radial = ramp(Math.abs(x), C.SHOULDER_NEAR, C.SHOULDER_FAR);
      const k = P.shoulder - 1;
      const f = clampF(1 + k * bandY * (1 - radial));
      const shift = Math.sign(x || 1) * shX * k * bandY * radial;
      return [x * f + shift, y, z];
    };
  });

  /* ② 躯干围度：绕体轴（x=0, z=0）的 XZ 缩放。带外衰减到 0 → 腰的滑杆不会把胸 / 骨盆带走；
     臂管遮罩 → T-pose 的手臂不被躯干围度拽走（肩宽与臂长各有自己的滑杆，互不串味） */
  const armTube = (bind) => {
    const { root, dir } = bind;
    return (q) => {
      const d = sub(q, root);
      const u = dot(d, dir);
      const p = sub(d, scale(dir, u));
      return ramp(u, -0.03, 0.06) * (1 - ramp(hypot3(p[0], p[1], p[2]), 0.12, 0.17));
    };
  };
  const tubes = [armTube(ctx.armL), armTube(ctx.armR)];
  const torsoBand = (id, centerY, full, zero, near, far) => {
    const factor = P[id];
    step(() => (q) => {
      if (factor === 1) return q;
      const [x, y, z] = q;
      const w = band(y, centerY, full, zero)
        * (1 - ramp(hypot3(x, 0, z), near, far))
        * (1 - Math.max(tubes[0](q), tubes[1](q)));
      const f = clampF(1 + (factor - 1) * w);
      return [x * f, y, z * f];
    });
  };
  torsoBand('chest', ctx.chestY, C.CHEST_FULL, C.CHEST_ZERO, C.CHEST_NEAR, C.CHEST_FAR);
  torsoBand('waist', ctx.waistY, C.WAIST_FULL, C.WAIST_ZERO, C.WAIST_NEAR, C.WAIST_FAR);
  torsoBand('hip', ctx.pelvisY, C.HIP_FULL, C.HIP_ZERO, C.HIP_NEAR, C.HIP_FAR);

  /* ②c 胸部（女性乳房）：紧支撑椭球核的**球形隆起** —— 雕塑里的"堆乳球"。
     与「胸围」的分工必须分清：胸围 = 整圈胸腔（前 + 两侧 + 后一起粗），胸部 = 只往前凸的乳房。

     核中心落在乳房 apex：胸骨中点两侧 BUST_DX、胸腔带中点偏下 BUST_DY、皮肤里侧 BUST_INSET
     （走 prefix → 胸围 / 肩宽的滑杆把胸腔改了，乳球跟着落到新表面上）。
     权重 w = (1 − q²)²（q = 到中心的椭球归一距离）：核外**精确为 0** → 腰围 / 胸围不被带走、
     背面与脊柱天然不动（躯干深度大于核的 z 半径）；边界处值与导数同为 0（C¹）→ 下缘不留折痕。
     位移 = 沿胸腔轴外法线凸出 + 越往下越大的下垂分量（大胸坠成泪滴形、下皱襞自然出现）
     + 随尺寸挺起的乳头顶点。左右按 x 符号分侧（胸骨 BUST_MID 内平滑过渡 → 中间是乳沟斜坡不是缝）。
     手臂照旧被臂管遮罩排除。位移是加值 → bust = 1 逐位精确恒等。 */
  step(({ prefix }) => {
    const axisZ = frontZ - 0.13;                    /* 胸腔截面中心 z（法线由它起算） */
    const amp = (P.bust - 1) * C.BUST_AMP;
    const cy = ctx.chestY + C.BUST_DY - (P.bust - 1) * C.BUST_PTOSIS;
    const cz = frontZ - C.BUST_INSET;
    const rx2 = C.BUST_RX * C.BUST_RX, rz2 = C.BUST_RZ * C.BUST_RZ;
    const ryUp2 = C.BUST_RY_UP * C.BUST_RY_UP, ryDown2 = C.BUST_RY_DOWN * C.BUST_RY_DOWN;
    const nr2 = C.NIPPLE_R * C.NIPPLE_R;
    const nipAmp = C.NIPPLE_AMP * Math.max(0, P.bust - 0.85);
    const apexes = [prefix([-C.BUST_DX, cy, cz]), prefix([C.BUST_DX, cy, cz])];
    const tips = [prefix([-C.BUST_DX, cy + C.NIPPLE_DY, cz + C.NIPPLE_RZ]),
      prefix([C.BUST_DX, cy + C.NIPPLE_DY, cz + C.NIPPLE_RZ])];
    const sides = [-1, 1];
    return (q) => {
      if (P.bust === 1) return q;
      if (Math.max(tubes[0](q), tubes[1](q)) > 1e-6) return q;   /* 腋下手臂不连带 */
      const wL = sideWeight(q[0], C.BUST_MID);
      /* 法线：从胸腔轴往外（XZ 平面内），随体侧自然转 */
      const dz0 = q[2] - axisZ;
      const rl = Math.hypot(q[0], dz0);
      const ux = rl < 1e-4 ? 0 : q[0] / rl, uz = rl < 1e-4 ? 1 : dz0 / rl;
      /* 下垂权重：中心以下越深坠越多 */
      const droop = C.BUST_DROOP * Math.max(0, Math.min(1, (cy - q[1]) / C.BUST_RY_DOWN));
      let wsum = 0, wtip = 0;
      for (let i = 0; i < 2; i++) {
        const ap = apexes[i];
        const dx = q[0] - ap[0], dy = q[1] - ap[1], dz = q[2] - ap[2];
        const q2 = (dx * dx) / rx2 + (dy * dy) / (dy >= 0 ? ryUp2 : ryDown2) + (dz * dz) / rz2;
        if (q2 < 1) {
          const sw = (1 - q2) * (1 - q2) * (sides[i] > 0 ? wL : 1 - wL);
          if (sw > wsum) wsum = sw;
        }
        const tp = tips[i];
        const ex = q[0] - tp[0], ey = q[1] - tp[1], ez = q[2] - tp[2];
        const e2 = (ex * ex + ey * ey + ez * ez) / nr2;
        if (e2 < 1) {
          const sw = (1 - e2) * (1 - e2) * (sides[i] > 0 ? wL : 1 - wL);
          if (sw > wtip) wtip = sw;
        }
      }
      if (wsum <= 1e-9 && wtip <= 1e-9) return q;
      const d = amp * wsum + nipAmp * wtip;
      return [q[0] + ux * d, q[1] - droop * wsum * amp, q[2] + uz * d];
    };
  });

  /* ③ 腿长：髋关节以下沿 Y 加长。加的是**位移量**（u·(k−1)·t），不是坐标乘子 →
     k=1 时严格为 0，恒等不会被浮点误差污染；t 走 smoothstep → 胯部不剪开 */
  step(({ segOf }) => {
    const hipY = [segOf(ctx.legR).root[1], segOf(ctx.legL).root[1]];
    return (q) => {
      if (P.legLen === 1) return q;
      const wL = sideWeight(q[0], C.SIDE_W);
      const dy = hipY.map((ry) => {
        const u = q[1] - ry;
        return u >= 0 ? 0 : u * (P.legLen - 1) * smoothstep01(-u / C.LEG_TRANS);
      });
      return [q[0], q[1] + dy[0] * (1 - wL) + dy[1] * wL, q[2]];
    };
  });



  /* ④ 腿粗：绕「形变后的腿轴」做径向缩放。髋以上权重衰减为 0（躯干不会被腿粗带走），
     踝以下到脚不增粗；左右按 sideWeight 平滑分侧 → 两腿之间不裂缝 */
  step(({ segOf }) => {
    const segs = [segOf(ctx.legR), segOf(ctx.legL)];
    const sides = [-1, 1];
    return (q) => {
      if (P.legThick === 1) return q;
      const wL = sideWeight(q[0], C.SIDE_W);
      let r = q;
      for (let i = 0; i < 2; i++) {
        const seg = segs[i];
        const d = sub(r, seg.root);
        const u = dot(d, seg.dir);
        const perp = sub(d, scale(seg.dir, u));
        const dist = hypot3(perp[0], perp[1], perp[2]);
        const axial = (1 - ramp(r[1], seg.root[1] - C.LEG_THICK_HI, seg.root[1] - C.LEG_THICK_HI + C.LEG_THICK_RAMP))
          * (1 - ramp(seg.end[1] - C.LEG_THICK_FOOT - r[1], 0, C.LEG_THICK_RAMP));
        const w = axial * (1 - ramp(dist, C.LEG_NEAR, C.LEG_FAR)) * (sides[i] > 0 ? wL : 1 - wL);
        const f = clampF(1 + (P.legThick - 1) * w);
        r = add3(add3(seg.root, scale(seg.dir, u)), scale(perp, f));
      }
      return r;
    };
  });

  /* ⑤ 臂长：沿「形变后的臂轴」加长。肩袖区（u < ARM_START）权重 0 → 三角肌不撕开；
     离轴远的躯干顶点由径向遮罩挡掉。加的是位移量 → 恒等精确 */
  step(({ segOf }) => {
    const segs = [segOf(ctx.armR), segOf(ctx.armL)];
    const sides = [-1, 1];
    return (q) => {
      if (P.armLen === 1) return q;
      const wL = sideWeight(q[0], C.SIDE_W);
      const out = [0, 0, 0];
      for (let i = 0; i < 2; i++) {
        const seg = segs[i];
        const d = sub(q, seg.root);
        const u = dot(d, seg.dir);
        const perp = sub(d, scale(seg.dir, u));
        const dist = hypot3(perp[0], perp[1], perp[2]);
        const t = ramp(u, C.ARM_START, C.ARM_FULL) * (1 - ramp(dist, C.ARM_NEAR, C.ARM_FAR));
        const p = add3(add3(seg.root, scale(seg.dir, u + u * (P.armLen - 1) * t)), perp);
        const sw = sides[i] > 0 ? wL : 1 - wL;
        out[0] += p[0] * sw; out[1] += p[1] * sw; out[2] += p[2] * sw;
      }
      return out;
    };
  });

  /* ⑥ 臂粗：绕形变后的臂轴径向缩放（腕以下手不跟着粗） */
  step(({ segOf }) => {
    const segs = [segOf(ctx.armR), segOf(ctx.armL)];
    const sides = [-1, 1];
    return (q) => {
      if (P.armThick === 1) return q;
      const wL = sideWeight(q[0], C.SIDE_W);
      let r = q;
      for (let i = 0; i < 2; i++) {
        const seg = segs[i];
        const d = sub(r, seg.root);
        const u = dot(d, seg.dir);
        const perp = sub(d, scale(seg.dir, u));
        const dist = hypot3(perp[0], perp[1], perp[2]);
        const axial = ramp(u, C.ARM_START, C.ARM_START + 0.12)
          * (1 - ramp(u - (seg.len - 0.05), 0, 0.12));
        const w = axial * (1 - ramp(dist, C.ARM_NEAR, C.ARM_FAR)) * (sides[i] > 0 ? wL : 1 - wL);
        const f = clampF(1 + (P.armThick - 1) * w);
        r = add3(add3(seg.root, scale(seg.dir, u)), scale(perp, f));
      }
      return r;
    };
  });

  /* ⑦ 头：绕「形变后的头中心」整体缩放，颈根以下衰减为 0（头大了脖子不跟着粗） */
  step(({ prefix }) => {
    const hc = prefix(ctx.headCenter);
    const nk = prefix([0, ctx.neckY, 0])[1];
    return (q) => {
      if (P.head === 1) return q;
      const d = sub(q, hc);
      const dist = hypot3(d[0], d[1], d[2]);
      const w = ramp(q[1], nk - C.HEAD_DOWN_ZERO, nk + C.HEAD_UP_FULL)
        * (1 - ramp(dist, C.HEAD_NEAR, C.HEAD_FAR));
      return add3(hc, scale(d, clampF(1 + (P.head - 1) * w)));
    };
  });

  /* ⑧ 身高：最后一步，绕地面（y=0）整体 Y 缩放。放在最后 → 前面所有锚点仍在自己的
     形变空间里，不会出现「身高改了，髋的位置跟着跑，腿长权重跟着错位」 */
  step(() => (q) => (P.height === 1 ? q : [q[0], q[1] * P.height, q[2]]));

  return (p, stats = null) => {
    let q = p;
    for (const s of steps) q = s(q);
    /* 位移护栏：单点位移超 MAX_DISPLACEMENT_M 沿原方向截断，并计数（权重串味的信号） */
    let dx = q[0] - p[0], dy = q[1] - p[1], dz = q[2] - p[2];
    let disp = hypot3(dx, dy, dz);
    if (!Number.isFinite(disp)) return [p[0], p[1], p[2]];
    if (disp > MAX_DISPLACEMENT_M) {
      const k = MAX_DISPLACEMENT_M / disp;
      dx *= k; dy *= k; dz *= k;
      q = [p[0] + dx, p[1] + dy, p[2] + dz];
      disp = MAX_DISPLACEMENT_M;
      if (stats) stats.clamped = (stats.clamped ?? 0) + 1;
    }
    if (stats) stats.maxDispM = Math.max(stats.maxDispM ?? 0, disp);
    return q;
  };
}

/** 单点便捷入口（锚点缓存不共享；批量顶点请用 createMorphMapper + morphPositions） */
export function morphPoint(ctx, morphIn, p, stats = null) {
  return createMorphMapper(ctx, morphIn)(p, stats);
}


/**
 * 整份顶点缓冲 → 形变后的缓冲（几何空间单位进出，内部米制）。
 * @param {Float32Array|number[]} positions 绑定姿态顶点（几何空间单位）
 * @param {object} ctx createMorphContext().ctx
 * @param {object} morphIn 形变参数（先归一）
 * @param {object} [stats] 逐点统计（maxDispM / clamped）
 * @returns {Float32Array} 形变后的顶点（几何空间单位）
 */
export function morphPositions(positions, ctx, morphIn, stats = null) {
  const map = createMorphMapper(ctx, morphIn, estimateChestFrontZ(positions, ctx));
  const us = ctx.unitScale;
  const out = new Float32Array(positions.length);
  const p = [0, 0, 0];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    p[0] = positions[i] / us; p[1] = positions[i + 1] / us; p[2] = positions[i + 2] / us;
    const q = map(p, stats);
    out[i] = q[0] * us; out[i + 1] = q[1] * us; out[i + 2] = q[2] * us;
  }
  return out;
}

/**
 * 锚点走同一条映射 → 形变后的关节（米）。围度 / 腿长必须在它上面量，
 * 否则「滑杆说腿长了 6cm」与「网格真的长了 6cm」就是两套数字。
 * @returns {Record<string, number[]>}
 */
export function morphJoints(ctx, morphIn) {
  const map = createMorphMapper(ctx, morphIn);
  const out = {};
  for (const [name, p] of Object.entries(ctx.joints)) out[name] = map(p);
  return out;
}

/* ── 指标（cm）─────────────────────────────────────────────────────── */

/**
 * 躯干围度扫描：沿 Y 分桶，每桶一个横截面（X/Z 跨度 → 椭圆周长），再取 min（腰 =  torso 最窄处）
 * 或 max（胸 / 髋 = 最宽处）。写死一个薄板会把骨盆 flare 当成腰围 → 细腰滑杆看起来没生效。
 * 臂管里的点排除：T-pose 的手臂横在胸带上，不排除会把胸围量成「胸 + 两根胳膊」。
 */
function torsoScanM(pts, us, joints, y0, y1, mode, step = 0.018) {
  const roots = [joints.LeftArm, joints.RightArm];
  const segs = [axisFrom(joints.LeftArm, joints.LeftHand), axisFrom(joints.RightArm, joints.RightHand)];
  /* 躯干横向硬上限：T-pose 的手臂横在胸 / 髋带上，掌根（u 超出掌骨末端）也在同一高度。
     只靠臂管遮罩挡不住手掌（u > seg.len 直接跳过判定）→ 胸围会被量成「两只手掌之间的距离」。
     上限取肩峰横距的两倍（躯干最宽处 = 髋宽 < 肩宽 × 1.4），躯干本身永远够不到。 */
  const wideLim = Math.max(0.19, Math.abs(joints.LeftArm[0]) * 2.0);
  const nb = Math.max(1, Math.ceil((y1 - y0) / step));
  if (nb > 200) return 0;
  const minX = new Float64Array(nb).fill(Infinity), maxX = new Float64Array(nb).fill(-Infinity);
  const minZ = new Float64Array(nb).fill(Infinity), maxZ = new Float64Array(nb).fill(-Infinity);
  const cnt = new Int32Array(nb);
  for (let i = 0; i + 2 < pts.length; i += 3) {
    const x = pts[i] / us, y = pts[i + 1] / us, z = pts[i + 2] / us;
    const k = Math.floor((y - y0) / step);
    if (k < 0 || k >= nb) continue;
    if (Math.abs(x) > wideLim) continue;
    let inArm = false;
    for (let s = 0; s < 2; s++) {
      const seg = segs[s], root = roots[s];
      const dx = x - root[0], dy = y - root[1], dz = z - root[2];
      const u = dx * seg.dir[0] + dy * seg.dir[1] + dz * seg.dir[2];
      if (u < 0.02 || u > seg.len + 0.18) continue;   /* 0.18 = 把手掌也算进这条臂管 */
      /* 半径 0.13：上臂 + 三角肌的粗细。0.22 会连**胸前**一起吞掉（胸前顶点到臂轴的垂距
         就有 0.15），乳球凸出去围度也不涨 —— 胸带上的手臂靠这个半径排除，不靠吞掉胸口 */
      if (hypot3(dx - u * seg.dir[0], dy - u * seg.dir[1], dz - u * seg.dir[2]) < 0.13) inArm = true;
    }
    if (inArm) continue;
    if (x < minX[k]) minX[k] = x; if (x > maxX[k]) maxX[k] = x;
    if (z < minZ[k]) minZ[k] = z; if (z > maxZ[k]) maxZ[k] = z;
    cnt[k]++;
  }
  let best = mode === 'min' ? Infinity : 0;
  for (let k = 0; k < nb; k++) {
    if (cnt[k] < 6) continue;
    const g = ellipsePerimeter(maxX[k] - minX[k], maxZ[k] - minZ[k]);
    if (mode === 'min' ? g < best : g > best) best = g;
  }
  return Number.isFinite(best) ? best : 0;
}

/**
 * 肢体围度扫描：沿骨轴分桶，每桶在垂直平面（e1/e2）内量宽 / 深 → 椭圆周长，取最宽的一桶。
 * tube = 离骨轴多远还算这条肢体（大腿 0.16 / 上臂 0.11）：太宽会把另一条腿 / 躯干算进来。
 */
function limbScanM(pts, us, root, ax, u0, u1, tube, step = 0.02) {
  const nb = Math.max(1, Math.ceil((u1 - u0) / step));
  if (nb > 200) return 0;
  const a0 = new Float64Array(nb).fill(Infinity), a1 = new Float64Array(nb).fill(-Infinity);
  const b0 = new Float64Array(nb).fill(Infinity), b1 = new Float64Array(nb).fill(-Infinity);
  const cnt = new Int32Array(nb);
  const { dir, e1, e2 } = ax;
  for (let i = 0; i + 2 < pts.length; i += 3) {
    const x = pts[i] / us - root[0], y = pts[i + 1] / us - root[1], z = pts[i + 2] / us - root[2];
    const u = x * dir[0] + y * dir[1] + z * dir[2];
    const k = Math.floor((u - u0) / step);
    if (k < 0 || k >= nb) continue;
    const px = x - u * dir[0], py = y - u * dir[1], pz = z - u * dir[2];
    if (hypot3(px, py, pz) > tube) continue;
    const a = x * e1[0] + y * e1[1] + z * e1[2];
    const b = x * e2[0] + y * e2[1] + z * e2[2];
    if (a < a0[k]) a0[k] = a; if (a > a1[k]) a1[k] = a;
    if (b < b0[k]) b0[k] = b; if (b > b1[k]) b1[k] = b;
    cnt[k]++;
  }
  let best = 0;
  for (let k = 0; k < nb; k++) {
    if (cnt[k] < 6) continue;
    const g = ellipsePerimeter(a1[k] - a0[k], b1[k] - b0[k]);
    if (g > best) best = g;
  }
  return best;
}

/** 由两个点造骨轴 + 正交基（指标要在形变后的关节上量，不能沿用绑定基） */
function axisFrom(a, b) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const dir = norm3(d);
  const ref = Math.abs(dir[1]) < 0.9 ? [0, 1, 0] : [1, 0, 0];
  const e1 = norm3(cross(ref, dir));
  return { dir, e1, e2: norm3(cross(dir, e1)), len: hypot3(d[0], d[1], d[2]) };
}

const cm = (m) => Math.round(m * 1000) / 10;
const dist = (a, b) => hypot3(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * 网格 + 形变 → 身体指标（cm），**在形变后的锚点上量**（见 morphJoints）：
 *  · heightCm 站立身高（包围盒 Y 跨度）      · shoulderCm 肩宽（左右肩峰关节横距）
 *  · chestCm / waistCm / hipCm 胸 / 腰 / 髋围度（沿 Y 分桶扫描：胸 / 髋取最宽桶，腰取最窄桶）
 *  · bustCm 胸部（乳房）围度：乳头水平（Spine2 下 5.5cm）±5cm 的最宽一圈 —— 前凸多少涨多少
 *  · legCm 下肢长（髋 → 膝 → 踝，两侧均值）  · armCm 上肢长（肩 → 腕）
 *  · legGirthCm / armGirthCm 大腿 / 上臂处最大截面围度（沿骨轴分桶取最宽）
 *  · headCm 头高（颈根以上包围盒）
 * @param {object} ctx createMorphContext().ctx
 * @param {Float32Array|number[]} positions 顶点（几何空间单位）
 * @param {object} morphIn 形变参数
 */
export function measureMetrics(ctx, positions, morphIn = {}) {
  const us = ctx.unitScale;
  const J = morphJoints(ctx, morphIn);

  let minY = Infinity, maxY = -Infinity, headMinY = Infinity, headMaxY = -Infinity;
  for (let i = 1; i < positions.length; i += 3) {
    const y = positions[i] / us;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (y > J.Neck[1]) {
      if (y < headMinY) headMinY = y;
      if (y > headMaxY) headMaxY = y;
    }
  }

  const legSide = (hip, knee, ankle) => {
    /* 扫描区间避开臀 flare 与膝眼：量的是肌肉腹的最大围度，不是骨端关节的围度 */
    const a = axisFrom(hip, knee);
    const thigh = limbScanM(positions, us, hip, a, dist(hip, knee) * 0.28, dist(hip, knee) * 0.85, 0.16);
    const b = axisFrom(knee, ankle);
    const calf = limbScanM(positions, us, knee, b, dist(knee, ankle) * 0.22, dist(knee, ankle) * 0.78, 0.13);
    return { len: dist(hip, knee) + dist(knee, ankle), girth: Math.max(thigh, calf) };
  };
  const armSide = (root, elbow, wrist) => {
    const a = axisFrom(root, elbow);
    const upper = limbScanM(positions, us, root, a, dist(root, elbow) * 0.30, dist(root, elbow) * 0.80, 0.11);
    const b = axisFrom(elbow, wrist);
    const fore = limbScanM(positions, us, elbow, b, dist(elbow, wrist) * 0.18, dist(elbow, wrist) * 0.72, 0.09);
    return { len: dist(root, wrist), girth: Math.max(upper, fore) };
  };

  const legL = legSide(J.LeftUpLeg, J.LeftLeg, J.LeftFoot);
  const legR = legSide(J.RightUpLeg, J.RightLeg, J.RightFoot);
  const armL = armSide(J.LeftArm, J.LeftForeArm, J.LeftHand);
  const armR = armSide(J.RightArm, J.RightForeArm, J.RightHand);

  return {
    heightCm: cm(maxY - minY),
    shoulderCm: cm(Math.abs(J.LeftArm[0] - J.RightArm[0])),
    chestCm: cm(torsoScanM(positions, us, J, J.Spine1[1], J.Spine2[1] + 0.06, 'max')),
    /* 胸部（乳房）：量乳头水平那一圈（±5cm）的围度 —— 球凸出去多少，这一圈就涨多少 */
    bustCm: cm(torsoScanM(positions, us, J,
      J.Spine2[1] + C.BUST_DY - 0.05, J.Spine2[1] + C.BUST_DY + 0.05, 'max')),
    /* 腰 = 腰锚点（髋 → 胸按解剖比例）±4.5cm 内最窄的一桶：范围放宽就会把肋上缘 / 骨盆 flare
       当成腰，细腰滑杆推到底也只动几厘米 */
    waistCm: cm(torsoScanM(positions, us, J,
      J.Hips[1] + (J.Spine2[1] - J.Hips[1]) * 0.3 - 0.045,
      J.Hips[1] + (J.Spine2[1] - J.Hips[1]) * 0.3 + 0.045, 'min')),
    hipCm: cm(torsoScanM(positions, us, J, J.Hips[1] - 0.11, J.Hips[1] + 0.03, 'max')),
    legCm: cm((legL.len + legR.len) / 2),
    armCm: cm((armL.len + armR.len) / 2),
    legGirthCm: cm(Math.max(legL.girth, legR.girth)),
    armGirthCm: cm(Math.max(armL.girth, armR.girth)),
    headCm: cm(Number.isFinite(headMinY) ? headMaxY - headMinY : 0),
  };
}

/** 指标差（after − before，cm，1 位小数）：面板的 Δ 行与烘焙报告共用 */
export function metricsDiff(before, after) {
  const out = {};
  for (const k of Object.keys(after)) {
    const b = Number(before?.[k]);
    out[k] = Number.isFinite(b) ? Math.round((after[k] - b) * 10) / 10 : null;
  }
  return out;
}

/** 指标 → 一行中文（面板 / CLI / meta 同一口径） */
export function formatMetrics(m) {
  const f = (k) => (Number.isFinite(m?.[k]) ? m[k].toFixed(1) : '—');
  return `身高 ${f('heightCm')} · 肩 ${f('shoulderCm')} · 胸 ${f('chestCm')} · 胸部 ${f('bustCm')} · 腰 ${f('waistCm')}`
    + ` · 髋 ${f('hipCm')} · 腿 ${f('legCm')} · 臂 ${f('armCm')} · 腿围 ${f('legGirthCm')}`
    + ` · 臂围 ${f('armGirthCm')} · 头高 ${f('headCm')}（cm）`;
}

