/**
 * 关键帧缓动（easing）—— 时间轴的「曲线」层，纯数据、零依赖。
 *
 * 语义对齐 ArtCraft 时间轴：
 *   · 曲线挂在**左侧关键帧**上，描述「从左键走到右键」这一段的速度曲线；
 *   · 曲线用 CSS cubic-bezier 的四数表示 `[x1, y1, x2, y2]`；
 *   · `progress` 先夹进 [0,1]、曲线输出也夹进 [0,1] —— 所以 CSS 里那种 y 出界的
 *     「回弹」曲线**不会让四元数过冲**（slerp 的 t 出界 = 旋转跑飞）。
 *
 * 曲线函数按曲线指纹缓存（`sampleTrack` 每帧每骨都要调用，不能每次都新建闭包）。
 */

/** 4 个预设（CSS cubic-bezier 控制点） */
export const EASING_PRESETS = [
  { key: 'linear', label: '线性', curve: [0, 0, 1, 1] },
  { key: 'easeIn', label: '缓入', curve: [0.42, 0, 1, 1] },
  { key: 'easeOut', label: '缓出', curve: [0, 0, 0.58, 1] },
  { key: 'easeInOut', label: '缓入缓出', curve: [0.42, 0, 0.58, 1] },
];

/** 文档默认曲线（ArtCraft 默认 easeOut：动画停下来时收尾柔和） */
export const DEFAULT_EASING_KEY = 'easeOut';

export const PRESET_KEYS = EASING_PRESETS.map((p) => p.key);

const BY_KEY = new Map(EASING_PRESETS.map((p) => [p.key, p]));

/** 自定义曲线的 y 允许出界（CSS 语义），x 必须在 [0,1]；范围外直接判非法 */
export const CURVE_X_RANGE = [0, 1];
export const CURVE_Y_RANGE = [-2, 2];

/** 兜底曲线：线性（easing 缺失时用，保证「没有曲线」= 匀速） */
export const linear = { key: 'linear', label: '线性', curve: [0, 0, 1, 1] };

const clampNum = (v, lo, hi) => {
  const n = Number(v);
  if (!Number.isFinite(n)) return lo;
  return n < lo ? lo : n > hi ? hi : n;
};

/**
 * 把各种形态的 easing 规整成 `{ key, label, curve }`。
 *
 * 接受：
 *   null / undefined / 'none'          → null（= 用文档默认；默认缺失时按线性）
 *   'easeOut'                          → 预设
 *   { key: 'easeIn' }                  → 预设
 *   { custom: true, curve: [...] }     → 自定义
 *   [x1, y1, x2, y2]                   → 自定义
 * 非法输入 → null（不抛错：播放路径要能安全退化）
 */
export function normalizeEasing(easing) {
  if (!easing) return null;
  if (typeof easing === 'string') {
    const p = BY_KEY.get(easing);
    return p ? { ...p, curve: [...p.curve] } : null;
  }
  if (Array.isArray(easing)) {
    if (easing.length !== 4 || !easing.every((n) => Number.isFinite(Number(n)))) return null;
    return { key: 'custom', label: '自定义', curve: easing.map(Number) };
  }
  if (typeof easing === 'object') {
    if (easing.custom === true) {
      const c = easing.curve;
      if (!Array.isArray(c) || c.length !== 4 || !c.every((n) => Number.isFinite(Number(n)))) return null;
      return { key: 'custom', label: String(easing.label ?? '自定义'), curve: c.map(Number) };
    }
    const p = BY_KEY.get(String(easing.key));
    if (p) return { ...p, curve: [...p.curve] };
    /* 带 key 但不是预设：若自带合法 curve，按自定义处理 */
    const c = easing.curve;
    if (Array.isArray(c) && c.length === 4 && c.every((n) => Number.isFinite(Number(n)))) {
      return { key: 'custom', label: String(easing.label ?? '自定义'), curve: c.map(Number) };
    }
  }
  return null;
}

/** 预设列表（UI 直接渲染 4 个按钮用） */
export function easingPresets() {
  return EASING_PRESETS.map((p) => ({ ...p, curve: [...p.curve] }));
}

/** 取曲线控制点（null → 线性） */
export function easingCurve(easing) {
  const e = normalizeEasing(easing);
  return e ? e.curve : [...linear.curve];
}

/* ── CSS cubic-bezier 求解（WebKit UnitBezier 思路：牛顿迭代 + 二分兜底）── */

const cx = (a1, a2) => 1 - 3 * a2 + 3 * a1;
const bx = (a1, a2) => 3 * a2 - 6 * a1;
const kx = (a1) => 3 * a1;
const calcBezier = (t, a1, a2) => ((cx(a1, a2) * t + bx(a1, a2)) * t + kx(a1)) * t;
const slope = (t, a1, a2) => 3 * cx(a1, a2) * t * t + 2 * bx(a1, a2) * t + kx(a1);

const EPS = 1e-7;
const NEWTON_ITERS = 8;
const BISECT_ITERS = 24;

function solveParam(x, x1, x2) {
  /* 牛顿迭代：收敛快，斜率过小时退出 */
  let t = x;
  for (let i = 0; i < NEWTON_ITERS; i++) {
    const s = slope(t, x1, x2);
    if (Math.abs(s) < 1e-7) break;
    const err = calcBezier(t, x1, x2) - x;
    if (Math.abs(err) < EPS) return t;
    t -= err / s;
  }
  /* 二分兜底：保证一定有解 */
  let lo = 0;
  let hi = 1;
  t = x;
  if (calcBezier(t, x1, x2) < x) lo = t;
  else hi = t;
  for (let i = 0; i < BISECT_ITERS; i++) {
    t = (lo + hi) / 2;
    const v = calcBezier(t, x1, x2);
    if (Math.abs(v - x) < EPS) break;
    if (v < x) lo = t;
    else hi = t;
  }
  return t;
}

/** 曲线函数缓存：指纹 → fn（每帧每骨调用，不能重复建闭包） */
const FN_CACHE = new Map();

/**
 * 构造 CSS cubic-bezier 的 `x → y` 函数。
 * x 夹进 [0,1]（时间不能倒流/超程），y 允许出界（回弹曲线），是否夹由调用方决定。
 */
export function cubicBezierEasing(x1, y1, x2, y2) {
  const a = clampNum(x1, CURVE_X_RANGE[0], CURVE_X_RANGE[1]);
  const b = clampNum(y1, CURVE_Y_RANGE[0], CURVE_Y_RANGE[1]);
  const c = clampNum(x2, CURVE_X_RANGE[0], CURVE_X_RANGE[1]);
  const d = clampNum(y2, CURVE_Y_RANGE[0], CURVE_Y_RANGE[1]);
  const sig = `${a},${b},${c},${d}`;
  const hit = FN_CACHE.get(sig);
  if (hit) return hit;
  let fn;
  if (a === 0 && b === 0 && c === 1 && d === 1) {
    fn = (x) => x; /* 线性：不绕求解器 */
  } else if (a === b && c === d) {
    fn = () => a; /* 控制点落在对角线上 → 恒值 */
  } else {
    fn = (x) => {
      const p = x < 0 ? 0 : x > 1 ? 1 : x;
      if (p <= 0) return 0;
      if (p >= 1) return 1;
      return calcBezier(solveParam(p, a, c), b, d);
    };
  }
  FN_CACHE.set(sig, fn);
  return fn;
}

/** 取 easing 对应的曲线函数（null → 线性） */
export function easingFunction(easing) {
  const [x1, y1, x2, y2] = easingCurve(easing);
  return cubicBezierEasing(x1, y1, x2, y2);
}

/**
 * 将段内进度换算成缓动后的进度，**输出夹在 [0,1]**。
 *
 * @param {object|string|null} easing
 * @param {number} t 段内原始进度（越界会被夹）
 * @returns {number} 0..1
 */
export function easeProgress(easing, t) {
  const raw = Number(t);
  const p = Number.isFinite(raw) ? (raw < 0 ? 0 : raw > 1 ? 1 : raw) : 0;
  const fn = easingFunction(easing);
  const v = fn(p);
  return Number.isFinite(v) ? (v < 0 ? 0 : v > 1 ? 1 : v) : p;
}

/** 曲线是否等于线性（UI 上「默认曲线」不画徽章用） */
export function isLinearEasing(easing) {
  const e = normalizeEasing(easing);
  if (!e) return true;
  return e.key === 'linear';
}

/** 徽章 / chip 文案 */
export function formatEasing(easing) {
  const e = normalizeEasing(easing);
  if (!e) return '默认';
  if (e.key === 'custom') return `自定义 ${e.curve.map((n) => +n.toFixed(2)).join(', ')}`;
  return e.label;
}

/**
 * 解析用户输入的曲线串："0.68, -0.55, 0.27, 1.55"
 *
 * @returns {{ ok: boolean, curve: number[]|null, error: string }}
 */
export function parseEasingCurve(input) {
  const text = String(input ?? '').trim();
  if (!text) return { ok: false, curve: null, error: '请输入 4 个数：x1, y1, x2, y2' };
  const parts = text.split(/[,\s]+/).filter(Boolean);
  if (parts.length !== 4) return { ok: false, curve: null, error: `需要 4 个数，得到 ${parts.length} 个` };
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isFinite(n))) return { ok: false, curve: null, error: '含非数字项' };
  const [x1, y1, x2, y2] = nums;
  if (x1 < CURVE_X_RANGE[0] || x1 > CURVE_X_RANGE[1] || x2 < CURVE_X_RANGE[0] || x2 > CURVE_X_RANGE[1]) {
    return { ok: false, curve: null, error: 'x1 / x2 必须在 0~1 之间（CSS cubic-bezier 规矩）' };
  }
  if (y1 < CURVE_Y_RANGE[0] || y1 > CURVE_Y_RANGE[1] || y2 < CURVE_Y_RANGE[0] || y2 > CURVE_Y_RANGE[1]) {
    return { ok: false, curve: null, error: `y1 / y2 必须在 ${CURVE_Y_RANGE[0]}~${CURVE_Y_RANGE[1]} 之间` };
  }
  return { ok: true, curve: [x1, y1, x2, y2], error: '' };
}

/**
 * 曲线预览的 SVG path（左上 = 输出 1，右下 = 输出 0）。
 * 采样 32 段折线，够贴住曲线又不堆路径点。
 *
 * @param {object|string|null} easing
 * @param {number} w 视口宽
 * @param {number} h 视口高
 * @returns {string} 形如 "M0,100L3.13,97.2..."
 */
export function easingPath(easing, w = 100, h = 100) {
  const fn = easingFunction(easing);
  const STEPS = 32;
  let d = '';
  for (let i = 0; i <= STEPS; i++) {
    const x = i / STEPS;
    const y = clampNum(fn(x), 0, 1);
    d += `${i === 0 ? 'M' : 'L'}${+(x * w).toFixed(2)},${+((1 - y) * h).toFixed(2)}`;
  }
  return d;
}

