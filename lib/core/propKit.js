/**
 * 道具数据层（PropKit）：场景文件 v2 里 `kind:'prop'` 主体的**纯数据**部分。
 *
 * 规矩与 boneFilter.js / sceneFile.js 一致：本文件不 import three、不碰 DOM ——
 * 「浏览器里摆放的物体」与「脚本 / 单测里读到的物体定义」必须是同一份定义，
 * 否则会出现「页面里有的道具，脚本读不懂」。THREE 侧的几何构建在 core/props.js。
 *
 * 两类来源（propKey 前缀区分）：
 *   builtin:xxx  内置程序化道具（下面 BUILTIN_PROPS 表，零资源依赖，离线可用）
 *   glb:file.glb 本地 GLB 道具注册表（public/models/props/index.json，用户自己放模型）
 *
 * 每个内置道具用「零件清单」描述（box / sphere / cylinder / prism / arc），坐标都是**道具局部系**
 * （米，原点在道具底面中心）：baseY 记录最低点用于贴地，seatY 记录「可坐面」高度，
 * 供 UI 默认挂点与「坐到椅子上」这类对齐用。
 *
 * parts[].rotation 是零件相对道具局部系的欧拉角（度，XYZ 序）：弓弦被拉成 V 形靠它，
 * 包围盒按旋转后的角点量（见 partBoundsFor），否则贴地会按没转的盒子算 → 弦沉进地板。
 */

export const PROP_KEY_PREFIXES = ['builtin', 'glb'];
/** GLB 道具注册表（用户往 public/models/props/ 里放模型 + 这份清单） */
export const PROP_REGISTRY_URL = '/models/props/index.json';

/** 拉满弓时弦相对弓梢的位移（米）：draw ∈ 0..1 线性映射到这个量 */
export const BOW_DRAW_MAX = 0.26;
/** 弓的半弦长（握点到弓梢，米）：道具局部系的尺度基准 */
export const BOW_R = 0.6;
const BOW_TUBE = 0.025; // 弓臂管半径
const STRING_T = 0.006; // 弦的粗细

/**
 * 弓的零件清单 —— 弓臂（半圆弧）+ 弓弦两段。
 * 弓的局部系：握点在原点上、弓梢在 (R, ±R)、弓腹面朝 -X（挂上手后 -X 就是目标方向），
 * 所以拉弓时 nock 沿 +X 往弓背方向走。弦在 draw = 0 时两段并成一条直弦（与弓梢连线重合），
 * draw = 1 折成 V 形。弓臂不参与形变 —— 看得见的拉形变就是弦收拢，这也是把弦拆成两段的原因。
 *
 * BUILTIN_PROPS 在模块求值时就要调它拿静态 parts，所以这份得留在表上面 ——
 * 挪到表下面会让 BUILTIN_PROPS 读到还没初始化的 BOW_DRAW_MAX（TDZ）。
 */
export function bowParts({ draw = 0 } = {}) {
  const d = BOW_DRAW_MAX * Math.min(1, Math.max(0, Number(draw) || 0));
  const R = BOW_R;
  /* 弓臂：Torus 的弧在 XY 面、弓梢在 ±X、鼓面朝 +Y → 绕 Z 转 90° 把梢摆到 ±Y、鼓面朝 -X，
     再沿 +X 搬 R 让握点落在原点（挂在手里时掌心正好握住弓的中部）。 */
  const parts = [{ type: 'arc', R, r: BOW_TUBE, arc: 180, center: [R, 0, 0], rotation: [0, 0, 90] }];
  for (const y of [R, -R]) {
    /* 弦的一段：从弓梢 (R, ±R) 收到 nock (R + d, 0)。盒子长轴沿 X，绕 Z 转到弦方向 */
    parts.push({
      type: 'box',
      size: [Math.hypot(d, y), STRING_T, STRING_T],
      center: [R + d / 2, y / 2, 0],
      rotation: [0, 0, (Math.atan2(-y, d) * 180) / Math.PI],
    });
  }
  return parts;
}

/** 弦的 nock 点在弓局部系里的位置（拉满时箭尾就落在这儿） */
export function bowNockLocal({ draw = 0 } = {}) {
  const d = BOW_DRAW_MAX * Math.min(1, Math.max(0, Number(draw) || 0));
  return [BOW_R + d, 0, 0];
}

/**
 * 内置程序化道具表。
 * parts[].type：box（size=[w,h,d]）/ sphere（r）/ cylinder（r,h）/ prism（r,h，三角棱柱 = 斜坡）
 *              / arc（R 主半径、r 管半径、arc 度数，圆弧关于 +Y 对称 → 弓这类弧形物）
 * parts[].center：零件中心（局部系，米）
 */
export const BUILTIN_PROPS = {
  chair: {
    label: '椅子',
    seatY: 0.475,
    parts: [
      { type: 'box', size: [0.42, 0.05, 0.42], center: [0, 0.45, 0] },
      { type: 'box', size: [0.42, 0.5, 0.05], center: [0, 0.7, -0.185] },
      { type: 'box', size: [0.05, 0.45, 0.05], center: [0.185, 0.225, 0.185] },
      { type: 'box', size: [0.05, 0.45, 0.05], center: [-0.185, 0.225, 0.185] },
      { type: 'box', size: [0.05, 0.45, 0.05], center: [0.185, 0.225, -0.185] },
      { type: 'box', size: [0.05, 0.45, 0.05], center: [-0.185, 0.225, -0.185] },
    ],
  },
  stool: {
    label: '凳子',
    seatY: 0.55,
    parts: [
      { type: 'cylinder', r: 0.18, h: 0.05, center: [0, 0.55, 0] },
      { type: 'box', size: [0.04, 0.55, 0.04], center: [0.13, 0.275, 0.13] },
      { type: 'box', size: [0.04, 0.55, 0.04], center: [-0.13, 0.275, 0.13] },
      { type: 'box', size: [0.04, 0.55, 0.04], center: [0.13, 0.275, -0.13] },
      { type: 'box', size: [0.04, 0.55, 0.04], center: [-0.13, 0.275, -0.13] },
    ],
  },
  table: {
    label: '桌子',
    parts: [
      { type: 'box', size: [1.2, 0.06, 0.7], center: [0, 0.75, 0] },
      { type: 'box', size: [0.07, 0.72, 0.07], center: [0.53, 0.36, 0.3] },
      { type: 'box', size: [0.07, 0.72, 0.07], center: [-0.53, 0.36, 0.3] },
      { type: 'box', size: [0.07, 0.72, 0.07], center: [0.53, 0.36, -0.3] },
      { type: 'box', size: [0.07, 0.72, 0.07], center: [-0.53, 0.36, -0.3] },
    ],
  },
  box: { label: '木箱', parts: [{ type: 'box', size: [0.5, 0.5, 0.5], center: [0, 0.25, 0] }] },
  barrel: { label: '木桶', parts: [{ type: 'cylinder', r: 0.28, h: 0.6, center: [0, 0.3, 0] }] },
  sphere: { label: '大球', parts: [{ type: 'sphere', r: 0.25, center: [0, 0.25, 0] }] },
  ball: { label: '小球', parts: [{ type: 'sphere', r: 0.12, center: [0, 0.12, 0] }] },
  cylinder: { label: '圆柱', parts: [{ type: 'cylinder', r: 0.22, h: 0.5, center: [0, 0.25, 0] }] },
  /* 三角棱柱 = 斜坡：「上坡 / 跳上箱子」这类姿势需要有斜面可站 */
  ramp: { label: '斜坡', parts: [{ type: 'prism', r: 0.5, h: 0.8, center: [0, 0.35, 0] }] },
  rail: {
    label: '单杠',
    parts: [
      { type: 'box', size: [1.8, 0.06, 0.06], center: [0, 1.4, 0] },
      { type: 'box', size: [0.06, 1.4, 0.06], center: [-0.87, 0.7, 0] },
      { type: 'box', size: [0.06, 1.4, 0.06], center: [0.87, 0.7, 0] },
    ],
  },
  pedestal: { label: '台座', parts: [{ type: 'box', size: [0.6, 0.9, 0.6], center: [0, 0.45, 0] }] },
  mat: { label: '垫子', parts: [{ type: 'box', size: [1.4, 0.05, 0.9], center: [0, 0.025, 0] }] },
  /* ── 武器类：长轴一律沿 Y（「立着」定义）──
     道具运行时按包围盒 **Y 高度**归一化 GLB（props.js GLB_NORM_HEIGHT），内置道具按原尺寸摆放，
     两者约定一致：立着定义 → 挂到骨骼 hand_r 后 UI 缩放 1 就是常规武器长度，不用调朝向。 */
  sword: {
    label: '剑',
    parts: [
      { type: 'box', size: [0.09, 0.84, 0.02], center: [0, 0.63, 0] },
      { type: 'box', size: [0.22, 0.05, 0.06], center: [0, 0.185, 0] },
      { type: 'cylinder', r: 0.02, h: 0.16, center: [0, 0.08, 0] },
      { type: 'sphere', r: 0.025, center: [0, 0.025, 0] },
    ],
  },
  dagger: {
    label: '短剑',
    parts: [
      { type: 'box', size: [0.07, 0.36, 0.018], center: [0, 0.3, 0] },
      { type: 'box', size: [0.16, 0.04, 0.05], center: [0, 0.1, 0] },
      { type: 'cylinder', r: 0.018, h: 0.08, center: [0, 0.04, 0] },
    ],
  },
  spear: {
    label: '长矛',
    parts: [
      { type: 'cylinder', r: 0.022, h: 1.5, center: [0, 0.75, 0] },
      { type: 'box', size: [0.07, 0.2, 0.07], center: [0, 1.6, 0] },
    ],
  },
  bow: {
    label: '弓',
    /* 弓臂是半圆（深度 = 半径），1.2m 的半圆照真实拉弓姿势一定扫到胸口；
       出厂 0.5 = 弓梢间 0.6m、最大拉程 0.43m，正好落进「握弓手前伸、拉弓手收向脸侧」的拳距。 */
    scale: 0.5,
    /* 弓臂（半圆弧）+ 弓弦；拉弓量由 bowParts({draw}) 把弦折成 V 形，运行时 setBowDraw 重建这一份 */
    parts: bowParts({ draw: 0 }),
    dynamicParts: ({ draw }) => bowParts({ draw }),
  },
  /* 箭：长轴沿 Y（武器类统一「立着」），程序化近似 = 杆身 + 锥形头近似 + 尾羽
     （用户放了 arrow.glb 就用 GLB，这里保证离线也能射） */
  arrow: {
    label: '箭',
    parts: [
      { type: 'cylinder', r: 0.008, h: 0.72, center: [0, 0.36, 0] },
      { type: 'cylinder', r: 0.022, h: 0.09, center: [0, 0.77, 0] },
      { type: 'box', size: [0.09, 0.1, 0.02], center: [0, 0.06, 0] },
    ],
  },
  shield: {
    label: '盾',
    parts: [
      { type: 'box', size: [0.55, 0.7, 0.05], center: [0, 0.35, 0] },
      { type: 'sphere', r: 0.07, center: [0, 0.4, 0.05] },
    ],
  },
  /* 棍 / 长棍：批量入库时按目录映射挂到握棍手上（棍术与功夫姿势参考）。
     长轴沿 Y（武器类统一「立着」），打击端略粗 —— 与 GLB 版本由同一份零件清单生成。 */
  stick: {
    label: '棍',
    parts: [
      { type: 'cylinder', r: 0.022, h: 1.02, center: [0, 0.51, 0] },
      { type: 'cylinder', r: 0.03, h: 0.16, center: [0, 1.1, 0] },
    ],
  },
  staff: {
    label: '长棍',
    parts: [
      { type: 'cylinder', r: 0.02, h: 1.5, center: [0, 0.75, 0] },
      { type: 'cylinder', r: 0.026, h: 0.1, center: [0, 0.05, 0] },
      { type: 'cylinder', r: 0.026, h: 0.1, center: [0, 1.45, 0] },
    ],
  },
};

// ════════════════════════════════════════════════════════════
// propKey / 内置道具几何摘要 / GLB 注册表解析
// ════════════════════════════════════════════════════════════

/** propKey → { source, id }；不合法返回 null（调用方决定怎么报错） */
export function parsePropKey(propKey) {
  if (typeof propKey !== 'string') return null;
  const i = propKey.indexOf(':');
  if (i <= 0) return null;
  const source = propKey.slice(0, i);
  const id = propKey.slice(i + 1);
  if (!PROP_KEY_PREFIXES.includes(source) || !id) return null;
  return { source, id, propKey };
}

export const isBuiltinProp = (propKey) => parsePropKey(propKey)?.source === 'builtin';
export const isGlbProp = (propKey) => parsePropKey(propKey)?.source === 'glb';

/**
 * 零件相对 center 的包围盒偏移 [[minx,maxx],[miny,maxy],[minz,maxz]]。
 * 比 partHalf 多的两件事：
 *  · prism（三棱柱横放）= 绕 Z 转 90° → 轴长沿 X，三角截面在 Y/Z 上**不对称**
 *    （三点在 y = r、-r/2、-r/2）：按半边长算会把贴地点算低 0.25r，斜坡会陷进地里。
 *  · arc（圆弧）关于 +Y 对称，y 方向天然不对称（顶端 R + r，弓梢 R·cos(θ/2) − r）。
 */
function partBounds(p) {
  if (p?.type === 'box') {
    const [w, h, d] = p.size ?? [0, 0, 0];
    return [[-w / 2, w / 2], [-h / 2, h / 2], [-d / 2, d / 2]];
  }
  if (p?.type === 'sphere') return [[-p.r, p.r], [-p.r, p.r], [-p.r, p.r]];
  if (p?.type === 'cylinder') return [[-p.r, p.r], [-p.h / 2, p.h / 2], [-p.r, p.r]];
  if (p?.type === 'prism') return [[-p.h / 2, p.h / 2], [-p.r / 2, p.r], [-p.r, p.r]];
  if (p?.type === 'arc') {
    const th = ((p.arc ?? 180) * Math.PI) / 180;
    const xh = th > Math.PI ? p.R + p.r : p.R * Math.abs(Math.sin(th / 2)) + p.r;
    return [[-xh, xh], [p.R * Math.cos(th / 2) - p.r, p.R + p.r], [-p.r, p.r]];
  }
  return [[0, 0], [0, 0], [0, 0]];
}

/**
 * 零件的包围盒偏移（相对 center）。带 rotation 时把 8 个角点转过去再量轴对齐盒：
 * 弓弦两段是细长盒子，转 20° 之后半边长变了，按没转的盒子贴地会让弦沉进地板。
 */
function partBoundsFor(p) {
  const b = partBounds(p);
  if (!p?.rotation) return b;
  const q = eulerDegToQuat(p.rotation);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const x of [b[0][0], b[0][1]]) {
    for (const y of [b[1][0], b[1][1]]) {
      for (const z of [b[2][0], b[2][1]]) {
        const v = quatRotate(q, [x, y, z]);
        for (let i = 0; i < 3; i++) {
          min[i] = Math.min(min[i], v[i]);
          max[i] = Math.max(max[i], v[i]);
        }
      }
    }
  }
  return [[min[0], max[0]], [min[1], max[1]], [min[2], max[2]]];
}

/**
 * 内置道具包围盒最低点（局部系 baseY）→ 贴地用。
 * 由零件算出来，不写死数字：道具表改了，贴地自动跟着变。
 */
export function builtinBaseY(spec) {
  let min = Infinity;
  let any = false;
  for (const p of spec?.parts ?? []) {
    const c = p.center ?? [0, 0, 0];
    min = Math.min(min, c[1] + partBoundsFor(p)[1][0]);
    any = true;
  }
  /* 真实最低点，不封顶在 0：零件整体悬在 0 上方时（斜坡截面 = 三点在 y = r / −r/2），
     返回 0 会让道具浮空 —— 贴地 = 把真实最低点搬到地面。 */
  return any ? min : 0;
}

/** 内置道具包围盒尺寸 [w, h, d]（UI 提示 / 默认摆放间距用） */
export function builtinSize(spec) {
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (const p of spec?.parts ?? []) {
    const c = p.center ?? [0, 0, 0];
    const b = partBoundsFor(p);
    for (let i = 0; i < 3; i++) {
      min[i] = Math.min(min[i], c[i] + b[i][0]);
      max[i] = Math.max(max[i], c[i] + b[i][1]);
    }
  }
  if (!Number.isFinite(min[0])) return [0, 0, 0];
  return max.map((v, i) => +(v - min[i]).toFixed(4));
}

/** 内置道具 propKey 列表（UI 下拉顺序 = 这里的定义顺序） */
export const builtinPropKeys = () => Object.keys(BUILTIN_PROPS).map((k) => `builtin:${k}`);

// ════════════════════════════════════════════════════════════
// 摆位：场上已占的矩形 → 新道具的空位
// ════════════════════════════════════════════════════════════

/**
 * 找一格空位（XZ 平面，米）：给一件 w×d 的道具找一个不与已占矩形相交的格子中心。
 *
 * occupied 是场上已占的矩形 `{ x, z, w, d }`（世界包围盒在 XZ 上的投影：素体、已摆的道具都算）；
 * 从 center 逐环外扩，同环内先左右、再身后、最后身前 —— 道具要贴着人摆，但不能压在人身上，
 * 也不能叠在已有道具上。同一份顺序让「连点添加」每次拿到不同的格子（上一格已被占）。
 * 环扫满是人堆满了的情况：落在全部占位的右侧之外，绝不返回一个重叠点。
 *
 * 纯数据（不碰 THREE）：core/props.js 量包围盒喂进来，单测直接喂矩形。
 */
export function freeSpotOf({
  w = 0.5,
  d = 0.5,
  occupied = [],
  center = [0, 0],
  step = 0.6,
  margin = 0.05,
  maxRings = 8,
} = {}) {
  const halfW = Math.max(0, w) / 2;
  const halfD = Math.max(0, d) / 2;
  const rects = (occupied || []).filter((r) => r && Number.isFinite(r.w) && Number.isFinite(r.d)).map((r) => ({
    minX: (Number(r.x) || 0) - Math.max(0, r.w) / 2,
    maxX: (Number(r.x) || 0) + Math.max(0, r.w) / 2,
    minZ: (Number(r.z) || 0) - Math.max(0, r.d) / 2,
    maxZ: (Number(r.z) || 0) + Math.max(0, r.d) / 2,
  }));
  const gap = (a, b) => a.minX - margin < b.maxX + margin && a.maxX + margin > b.minX - margin
    && a.minZ - margin < b.maxZ + margin && a.maxZ + margin > b.minZ - margin;
  const fits = (x, z) => {
    const self = { minX: x - halfW, maxX: x + halfW, minZ: z - halfD, maxZ: z + halfD };
    return !rects.some((r) => gap(self, r));
  };
  const r2 = (n) => Math.round(n * 100) / 100;
  // 同环内的顺序：|j| 小的行先扫（人在侧面看得见），同行内从右往左，最后才轮到身前那两格
  for (let ring = 0; ring <= maxRings; ring++) {
    const cells = [];
    for (let i = -ring; i <= ring; i++) {
      for (let j = -ring; j <= ring; j++) {
        if (Math.max(Math.abs(i), Math.abs(j)) === ring) cells.push([i, j]);
      }
    }
    cells.sort((a, b) => Math.abs(a[1]) - Math.abs(b[1]) || b[0] - a[0] || a[1] - b[1]);
    for (const [i, j] of cells) {
      const x = center[0] + i * step;
      const z = center[1] + j * step;
      if (fits(x, z)) return [r2(x), r2(z)];
    }
  }
  const right = rects.reduce((m, r) => Math.max(m, r.maxX), center[0]);
  return [r2(right + margin + halfW + step), r2(center[1])];
}

/**
 * 解析 GLB 道具注册表文本（`public/models/props/index.json`）。
 * 结构：{ props: [{ file, label?, scale? }] }；顶层直接给数组也收。
 * 注册表是用户手写的 → 不合法条目逐条给错误，绝不「整份静默失效」。
 * @returns {{ ok: boolean, props: Array<{ propKey, label, file, scale }>, errors: string[] }}
 */
export function parsePropRegistry(text) {
  let obj = null;
  try {
    obj = JSON.parse(String(text));
  } catch (err) {
    return { ok: false, props: [], errors: [`道具注册表不是合法 JSON：${err.message}`] };
  }
  const list = Array.isArray(obj) ? obj : Array.isArray(obj?.props) ? obj.props : null;
  if (!list) return { ok: false, props: [], errors: ['道具注册表需要是数组，或 { props: [...] }'] };
  const props = [];
  const errors = [];
  const seen = new Set();
  list.forEach((item, i) => {
    const file = typeof item?.file === 'string' ? item.file.trim() : null;
    if (!file) { errors.push(`props[${i}]: 缺 file`); return; }
    if (!/\.glb$/i.test(file)) { errors.push(`props[${i}]: 只支持 .glb（${file}）`); return; }
    if (file.includes('/') || file.includes('\\') || file.includes('..')) {
      errors.push(`props[${i}]: file 必须是注册表同目录下的文件名（${file}）`);
      return;
    }
    const propKey = `glb:${file}`;
    if (seen.has(propKey)) { errors.push(`props[${i}]: 重复的 file（${file}）`); return; }
    seen.add(propKey);
    const scale = Number.isFinite(item.scale) && item.scale > 0 ? item.scale : 1;
    const entry = { propKey, label: item.label ?? file.replace(/\.glb$/i, ''), file, scale };
    /* 握点元数据（scripts/lib/propGripMeasure.mjs 量出来、由 npm run prop:bk 写进注册表）：
       grab = 拳头落在归一化高度上的占比（自底面 = 柄端算起），handleR = 柄半径的归一化占比。
       两者都是「归一化到 1m 高」这一份尺上的数，gripSpecOf 照 scale 还原成米。
       没有 grab 的道具一律吃 GRIP_DEFAULTS.grab = 0.2 —— 细身剑归一化后 0.2 落在剑身中后段，
       画面就是「手穿剑刃」。写进注册表才有「新 propKey 不用手填抓法」这条路。 */
    if (item.grab !== undefined && item.grab !== null) {
      const g = Number(item.grab);
      if (!Number.isFinite(g) || g < 0 || g > 1) {
        errors.push(`props[${i}]: grab 需要是 0..1 的归一化占比（自底面/柄端算起，收到 ${item.grab}）`);
        return;
      }
      entry.grab = g;
    }
    if (item.handleR !== undefined && item.handleR !== null) {
      const r = Number(item.handleR);
      if (!(r > 0) || r > 0.5) {
        errors.push(`props[${i}]: handleR 需要是 0..0.5 的归一化占比（1m 归一化道具的柄半径，收到 ${item.handleR}）`);
        return;
      }
      entry.handleR = r;
    }
    if (item.hidden === true) entry.hidden = true;
    if (item.standing === true) entry.standing = true;
    // replaces = 顶掉某件内置道具的面板项（注册表条目照旧可装）：glb 模型比程序化件
    // 真时的替换口径（骨弓替 builtin:bow）；被替的内置 propKey 老场景照读照装。
    if (typeof item.replaces === 'string' && item.replaces.trim()) entry.replaces = item.replaces.trim();
    /* 预览图（npm run prop:preview 渲染后写回注册表）：注册表同目录下的相对路径，
       面板照它出一张缩略图。路径写歪要说出来，静默丢一行等于把一件能摆的道具从面板上抹掉 */
    if (typeof item.preview === 'string' && item.preview.trim()) {
      const rel = item.preview.trim().replace(/\\/g, '/');
      if (rel.startsWith('/') || rel.includes('..') || !/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)*\.(png|webp)$/i.test(rel)) {
        errors.push(`props[${i}]: preview 需要是注册表同目录下的 .png/.webp 相对路径（收到 ${item.preview}）`);
        return;
      }
      entry.preview = rel;
    }
    props.push(entry);
  });
  return { ok: errors.length === 0, props, errors };
}

// ════════════════════════════════════════════════════════════
// 道具定义查询 / 校验
// ════════════════════════════════════════════════════════════

/** 道具定义（内置零件清单 / GLB 文件 + 注册表缩放）；找不到返回 null */
export function propSpec(propKey, registry = null) {
  const parsed = parsePropKey(propKey);
  if (!parsed) return null;
  if (parsed.source === 'builtin') {
    const spec = BUILTIN_PROPS[parsed.id];
    if (!spec) return null;
    return {
      kind: 'builtin',
      id: parsed.id,
      label: spec.label,
      parts: spec.parts,
      dynamicParts: spec.dynamicParts ?? null,
      scale: Number.isFinite(spec.scale) && spec.scale > 0 ? spec.scale : null,
      seatY: spec.seatY ?? null,
      baseY: builtinBaseY(spec),
      size: builtinSize(spec),
    };
  }
  const entry = (registry?.props ?? []).find((p) => p.propKey === propKey);
  if (!entry) return null;
  return {
    kind: 'glb', id: parsed.id, label: entry.label, file: entry.file, scale: entry.scale,
    grab: Number.isFinite(entry.grab) ? entry.grab : null,
    handleR: Number.isFinite(entry.handleR) ? entry.handleR : null,
    standing: entry.standing === true, hidden: entry.hidden === true,
    preview: typeof entry.preview === 'string' ? entry.preview : null,
  };
}

/** 道具显示名（找不到定义也不崩，回退成 propKey 本体） */
export function propLabel(propKey, registry = null) {
  return propSpec(propKey, registry)?.label ?? String(propKey ?? '物体');
}

/**
 * UI 可用的道具清单 = 内置道具 + 已注册 GLB 道具。
 * GLB 注册表拉取失败（项目刚建 / 没放模型）时只剩内置道具 —— 正常状态，不是错误。
 */
export function listPropOptions(registry = null) {
  // 被 registry 条目 replaces 顶掉的内置件不进面板（老场景文件里的 propKey 照旧装得起来）
  const replaced = new Set((registry?.props ?? []).map((p) => p.replaces).filter(Boolean));
  const options = builtinPropKeys().filter((k) => !replaced.has(k)).map((propKey) => ({
    propKey,
    label: BUILTIN_PROPS[propKey.slice('builtin:'.length)].label,
    source: 'builtin',
    preview: '',   // 内置道具没有注册表行：预览图按 preview/builtin-<id>.png 这条约定名由面板算
  }));
  // hidden = 面板不显示（注册表条目照旧可用：老场景文件里的 propKey 要读得懂、装得起来，
  // 例如被更合适的模型取代的旧道具，删条目会读不懂老场景，删显示项才不影响 UI）
  for (const p of registry?.props ?? []) {
    if (p.hidden === true) continue;
    options.push({ propKey: p.propKey, label: p.label, source: 'glb', preview: p.preview || '' });
  }
  return options;
}

const vec3Ok = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n));
const quatOk = (q) => Array.isArray(q) && q.length === 4 && q.every((n) => Number.isFinite(n));

/**
 * 校验一个 prop 主体（套用前判定「能不能摆」），并给出解析到的道具定义。
 * @param {object} subject 场景文件的 prop 主体
 * @param {object} o { registry, rigIds } rigIds = 本文件 rig 主体 id 集合（可省）
 * @returns {{ ok: boolean, errors: string[], warnings: string[], spec: object|null }}
 */
export function validatePropSubject(subject, { registry = null, rigIds = null } = {}) {
  const errors = [];
  const warnings = [];
  const spec = propSpec(subject?.propKey, registry);
  if (!spec) {
    errors.push(`道具定义不存在：${subject?.propKey ?? '(缺失)'}（内置道具表与 GLB 注册表里都没有）`);
  }
  if (!vec3Ok(subject?.transform?.position)) errors.push('transform.position 需要 3 个有限数值');
  if (!Number.isFinite(subject?.transform?.scale) || subject?.transform?.scale <= 0) errors.push('transform.scale 需要是正数');
  const a = subject?.attach;
  if (a !== null && a !== undefined) {
    if (!a || typeof a !== 'object') errors.push('attach 需要是对象或 null');
    else {
      if (typeof a.bone !== 'string' || !a.bone) errors.push('attach.bone 缺失');
      if (!vec3Ok(a.position)) errors.push('attach.position 需要 3 个有限数值');
      if (!quatOk(a.quaternion)) errors.push('attach.quaternion 需要 4 个有限数值');
      if (rigIds && !rigIds.has(a.subject)) errors.push(`attach.subject「${a.subject}」不是本文件里的 rig 主体`);
    }
  }
  if (spec?.kind === 'glb') warnings.push(`GLB 道具需加载模型：/models/props/${spec.file}`);
  return { ok: errors.length === 0, errors, warnings, spec };
}

// ════════════════════════════════════════════════════════════
// 挂点换算（纯四元数数学）：世界变换 ↔ 骨骼局部系
//
// 挂到骨骼上的物体存的是**局部**偏移 —— 素体摆任何姿势物体都跟着骨骼走，
// 且「导出挂点 → 套用」往返必须还原同一个世界位置（单测直接跑这条纯函数）。
// ════════════════════════════════════════════════════════════

export const quatIdentity = () => [0, 0, 0, 1];

export function quatMul(a, b) {
  const [ax, ay, az, aw] = a;
  const [bx, by, bz, bw] = b;
  return [
    aw * bx + ax * bw + ay * bz - az * by,
    aw * by - ax * bz + ay * bw + az * bx,
    aw * bz + ax * by - ay * bx + az * bw,
    aw * bw - ax * bx - ay * by - az * bz,
  ];
}

export function quatInv(q) {
  const [x, y, z, w] = q;
  const n = x * x + y * y + z * z + w * w;
  if (n < 1e-12) return quatIdentity();
  return [-x / n, -y / n, -z / n, w / n];
}

/** 用四元数旋转向量（v 为 [x,y,z]） */
export function quatRotate(q, v) {
  const [x, y, z, w] = q;
  const [vx, vy, vz] = v;
  /* t = 2 * (q.xyz × v)；v' = v + w*t + q.xyz × t（四元数旋转的标准展开式） */
  const tx = 2 * (y * vz - z * vy);
  const ty = 2 * (z * vx - x * vz);
  const tz = 2 * (x * vy - y * vx);
  return [
    vx + w * tx + (y * tz - z * ty),
    vy + w * ty + (z * tx - x * tz),
    vz + w * tz + (x * ty - y * tx),
  ];
}

/**
 * 世界变换 → 骨骼局部偏移（导出挂点时算）。
 * @param {object} o { bonePosition, boneQuaternion, position, quaternion }（都是数组，米）
 */
export function worldToBoneLocal({ bonePosition, boneQuaternion, position, quaternion } = {}) {
  const bq = quatOk(boneQuaternion) ? boneQuaternion : quatIdentity();
  const bp = vec3Ok(bonePosition) ? bonePosition : [0, 0, 0];
  const p = vec3Ok(position) ? position : [0, 0, 0];
  const q = quatOk(quaternion) ? quaternion : quatIdentity();
  const inv = quatInv(bq);
  return { position: quatRotate(inv, p.map((v, i) => v - bp[i])), quaternion: quatMul(inv, q) };
}

/** 骨骼局部偏移 → 世界变换（套用 / 预览时算，与 worldToBoneLocal 互逆） */
export function boneLocalToWorld({ bonePosition, boneQuaternion, position, quaternion } = {}) {
  const bq = quatOk(boneQuaternion) ? boneQuaternion : quatIdentity();
  const bp = vec3Ok(bonePosition) ? bonePosition : [0, 0, 0];
  const p = vec3Ok(position) ? position : [0, 0, 0];
  const q = quatOk(quaternion) ? quaternion : quatIdentity();
  return { position: bp.map((v, i) => v + quatRotate(bq, p)[i]), quaternion: quatMul(bq, q) };
}

// ════════════════════════════════════════════════════════════
// 手握道具：抓法表 + 世界变换换算
//
// 批量入库（scripts/batchPoseImages.mjs）与页面「添加道具」共用这一份口径：
// 道具局部 +Y 是长轴（武器类统一「立着」），所以「握住」= 把 +Y 对到
// 「前臂 → 手」的方向；弓是例外（弓梢在 ±Y、弓腹朝 -X，见 bowParts）。
// ════════════════════════════════════════════════════════════

/** 单位化向量；零长度返回 null（调用方报错，不产出 NaN 四元数） */
const vecUnit = (v) => {
  if (!vec3Ok(v)) return null;
  const n = Math.hypot(v[0], v[1], v[2]);
  return n > 1e-6 ? [v[0] / n, v[1] / n, v[2] / n] : null;
};

const vecCross = (a, b) => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

const qNorm = (q) => {
  const n = Math.hypot(q[0], q[1], q[2], q[3]);
  return n > 1e-9 ? q.map((v) => v / n) : quatIdentity();
};

/** a → b 的最短旋转（单位向量）。反向退化时绕任意垂直轴转 180°（w=0 会被当零四元数） */
export function quatFromUnitVectors(a, b) {
  const v = vecUnit(a);
  const w = vecUnit(b);
  if (!v || !w) return quatIdentity();
  const d = v[0] * w[0] + v[1] * w[1] + v[2] * w[2];
  if (d <= -0.999999) {
    const axis = vecUnit(vecCross(v, Math.abs(v[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0]));
    return axis ? [axis[0], axis[1], axis[2], 0] : quatIdentity();
  }
  const c = vecCross(v, w);
  return qNorm([c[0], c[1], c[2], 1 + d]);
}

/**
 * 正交基（列向量 x / y / z）→ 四元数。
 * 弓的朝向要同时定住两条轴（弓身竖直 + 弓腹朝目标），单轴旋转不够。
 */
export function quatFromBasis(x, y, z) {
  const m00 = x[0], m01 = y[0], m02 = z[0];
  const m10 = x[1], m11 = y[1], m12 = z[1];
  const m20 = x[2], m21 = y[2], m22 = z[2];
  const tr = m00 + m11 + m22;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    return qNorm([(m21 - m12) / s, (m02 - m20) / s, (m10 - m01) / s, s / 4]);
  }
  if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1 + m00 - m11 - m22) * 2;
    return qNorm([s / 4, (m01 + m10) / s, (m02 + m20) / s, (m21 - m12) / s]);
  }
  if (m11 > m22) {
    const s = Math.sqrt(1 + m11 - m00 - m22) * 2;
    return qNorm([(m01 + m10) / s, s / 4, (m12 + m21) / s, (m02 - m20) / s]);
  }
  const s = Math.sqrt(1 + m22 - m00 - m11) * 2;
  return qNorm([(m02 + m20) / s, (m12 + m21) / s, s / 4, (m10 - m01) / s]);
}

/**
 * 握持轴：Hand 骨的局部 **+Z**（拇指侧）。
 *
 * 量测口径（ybot 骨架实测，左右同号）：四指沿局部 ±X 伸出、掌心法线是局部 ∓Y、
 * 拇指到小指的指节连线（knuckle line）落在局部 **+Z**。
 * 手里的柄是手指围着它卷起来的 → 柄轴 = 手指弯曲平面的法线 = 这条指节连线，
 * **不是**「前臂 → 手」那条方向（那条是手指指向；柄顺它摆 = 棍子顺着胳膊长，
 * 必穿前臂，手指也根本围不上去 —— 用户看到的「棍穿小臂、手没握住」就是这个错轴）。
 */
export const GRIP_AXIS_LOCAL = [0, 0, 1];

/** 掌心法线（Hand 局部）：绑定期左手朝 −Y、右手朝 +Y（与上面同一份量测） */
export function palmNormalLocal(side = 'Right') {
  return [0, side === 'Left' ? -1 : 1, 0];
}

/**
 * 握持轴的世界方向（= 拇指侧）。手指弯向掌心，柄穿在指节连线上，两边各出一截。
 * @param {number[]} handQuaternion 手骨世界四元数 [x,y,z,w]
 * @returns {number[]|null} 单位向量；四元数不合法 → null（调用方降级）
 */
export function gripAxisOf(handQuaternion) {
  if (!quatOk(handQuaternion)) return null;
  return vecUnit(quatRotate(handQuaternion, GRIP_AXIS_LOCAL));
}

/**
 * 抓法表：mode=grip 柄沿握持轴（刀剑棍矛），mode=bow 弓把沿握持轴、弓面照「握弓手 ↔ 拉弓手」。
 * grab 是**握点**在道具 +Y 上的位置（米，0 = 原点就是握点）：
 * 剑握在护手下方 8cm、棍握在中段 42cm、长矛握在 55cm —— 柄要真的从这只拳头里穿过去。
 */
export const PROP_GRIP = {
  sword: { mode: 'grip', grab: 0.08, handleR: 0.022, gesture: 'fist' },
  dagger: { mode: 'grip', grab: 0.05, handleR: 0.02, gesture: 'fist' },
  spear: { mode: 'grip', grab: 0.55, handleR: 0.025, gesture: 'fist' },
  stick: { mode: 'grip', grab: 0.42, handleR: 0.026, gesture: 'fist' },
  staff: { mode: 'grip', grab: 0.6, handleR: 0.03, gesture: 'fist' },
  bow: { mode: 'bow', grab: 0, handleR: 0.018, gesture: 'halfFist' },
};


/** 认不出的道具（没有握点语义的椅子这类）走这套默认抓法：握在离底面 20cm 处 */
export const GRIP_DEFAULTS = { mode: 'grip', grab: 0.2, handleR: 0.022, gesture: 'fist' };

/**
 * 抓法表条目 + 缩放到当前尺寸的柄半径与握深度。
 *
 * 三级取值：GRIP_DEFAULTS → PROP_GRIP（只有程序化道具那几个名字）→ 注册表量测值。
 * 注册表里的 grab / handleR 是 scripts/lib/propGripMeasure.mjs 在「归一化到 1m 高」那份尺上
 * 量出来的占比（npm run prop:bk 写进去），照 scale 还原成米。真实模型的名字（jian / sword_thin /
 * staff_thin）在 PROP_GRIP 里根本没有，不读注册表就只能吃默认 grab = 0.2m —— 细身剑归一化后
 * 0.2 落在剑身中后段，画面就是「手穿剑刃」。所以注册表命中时它必须压过内置表。
 * @param {string} propKey 'glb:stick.glb' / 'builtin:bow'
 * @param {object} o { scale, registry } 道具的世界缩放 + GLB 注册表（量测抓法的来源）
 * @returns {{ mode, grab, handleR, gesture, scale, handleRMeasured }}
 *   grab / handleR 已换算成米；handleRMeasured = true 表示柄半径是量出来的**柄身半径**
 *   （false = 没有量测，调用方只能拿包围盒最小横截面当柄半径，那常常是刀头 / 棍头）
 */
export function gripSpecOf(propKey, { scale = 1, registry = null } = {}) {
  const name = String(propKey ?? '').replace(/^(builtin|glb):/, '').replace(/\.glb$/i, '');
  const spec = { ...GRIP_DEFAULTS, ...(PROP_GRIP[name] ?? {}) };
  const reg = propSpec(propKey, registry);
  const measured = reg?.kind === 'glb' && Number.isFinite(reg.handleR);
  if (Number.isFinite(reg?.grab)) spec.grab = reg.grab;
  if (measured) spec.handleR = reg.handleR;
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return { ...spec, scale: s, handleR: spec.handleR * s, grab: spec.grab * s, handleRMeasured: measured };
}

/** 握拳刚好能围住的柱子半径（米）：再粗手指合不拢，只能半握 —— 量测口径见 handCalibrate */
export const FIST_CLOSURE_R_M = 0.055;

/** 拳心相对指节骨往掌面里挪多少（米）：柄躺在指节连线与掌面之间，约半个掌厚 */
export const GRIP_PALM_INSET_M = 0.008;

/** 握姿的屈/展区间：柄越粗屈得越浅（把手指完全合上 = 指尖插进柄里 = 穿模） */
export const GRIP_CURL_MIN = 0.55;
export const GRIP_CURL_MAX = 1;
export const GRIP_SPREAD_BASE = 0.06;
export const GRIP_SPREAD_MAX = 0.4;

/**
 * 握姿的手部参数（handBoneEulers 直接吃这一份）。
 * palm 一律留 null —— 掌向是用户在摆的，握姿不越权抹平别人的掌向。
 * @param {string} propKey 道具 key
 * @param {object} o { radiusM（量到的柄半径，米）, scale, registry }
 * @returns {{ gesture: string, curl: number, spread: number, palm: null }}
 */
export function handGripParams(propKey, { radiusM = null, scale = 1, registry = null } = {}) {
  const spec = gripSpecOf(propKey, { scale, registry });
  const r = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : spec.handleR;
  /* 屈的量测口径：2.6cm 的棍、3cm 的矛柄都是「满握」（拳心围住柄），
     手柄粗到 5cm 才开始松、8cm 只剩半握。旧的 1 − r/0.055 把握 2.6cm 的棍压到 0.53
     （= 手指基本没合上，画面就是「摊着手托着棍」），那是把「柄粗」当成了「握不住」。 */
  const curl = Math.min(GRIP_CURL_MAX, Math.max(GRIP_CURL_MIN, 1.1 - r / 0.18));
  const spread = Math.min(GRIP_SPREAD_MAX, Math.max(GRIP_SPREAD_BASE, 0.05 + r * 0.6));
  return { gesture: spec.gesture, curl, spread, palm: null };
}

/**
 * 拳心（握持点，世界坐标，米）：四指近节中点的均值，再往**掌心**侧挪 inset
 * （柄躺在指节连线与掌面之间，不是贴在指节骨上；inset 取 0.8cm ≈ 半个掌厚）。
 * knuckles 由调用方从骨位算好喂进来（props.js 读骨骼世界矩阵，这层不认 THREE）。
 * 没指骨的纯数学骨架退回手骨原点 —— 握点至少落在手上，不会飘到肘。
 * @param {object} o { hand, knuckles, palmNormal, inset }
 */
export function fistCenterOf({ hand = null, knuckles = [], palmNormal = null, inset = 0 } = {}) {
  const pts = (knuckles ?? []).filter(vec3Ok);
  const n = pts.length;
  const base = n
    ? [
        pts.reduce((s, p) => s + p[0], 0) / n,
        pts.reduce((s, p) => s + p[1], 0) / n,
        pts.reduce((s, p) => s + p[2], 0) / n,
      ]
    : (vec3Ok(hand) ? [...hand] : null);
  if (!base) return null;
  const pn = vecUnit(palmNormal);
  /* 只有量到指节（= 真手）才往掌心挪；退回手骨原点的退化骨架不做这个偏置 */
  if (!pn || !n) return base;
  const d = Number.isFinite(inset) ? inset : 0;
  return [base[0] + pn[0] * d, base[1] + pn[1] * d, base[2] + pn[2] * d];
}

/**
 * 握进手里的世界变换，附带柄轴（净空检查的胶囊就是这条线段）。
 *
 * 唯一的「握住」口径：柄轴 = 手掌的握持轴（gripAxisOf），握点 = 拳心。
 * 原点（道具底面中心）沿柄轴往握点后方退 `grab` 米，于是柄穿过拳头、手指围住它。
 * flip = 换一头（拇指侧 ↔ 小指侧）：净空检查用它挑穿模更轻的那头。
 * @param {object} o { gripPoint, handQuaternion, scale, length, radiusM, flip, registry }
 *   length = 道具沿局部 +Y 的世界长度（米，已含缩放），省略 = 1（GLB 归一化到 1m 高）
 *   registry = GLB 注册表（读量测 grab / handleR，见 gripSpecOf）
 * @returns {{ position, quaternion, axis, shaft: {a,b,r}, gripPoint, flip }|null}
 */
export function propGripWorld(propKey, { gripPoint = null, handQuaternion = null, scale = 1, length = null, radiusM = null, flip = false, registry = null } = {}) {
  const spec = gripSpecOf(propKey, { scale, registry });
  const r = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : spec.handleR;
  /* 位置不能过 vecUnit —— 那是方向归一，会把握点压成单位向量（位置就废了） */
  if (!vec3Ok(gripPoint)) return null;
  const thumbSide = gripAxisOf(handQuaternion);
  if (!thumbSide) return null;
  const dir = flip ? [-thumbSide[0], -thumbSide[1], -thumbSide[2]] : thumbSide;
  const g = Number.isFinite(spec.grab) ? spec.grab : 0;
  const position = [gripPoint[0] - dir[0] * g, gripPoint[1] - dir[1] * g, gripPoint[2] - dir[2] * g];
  const quaternion = quatFromUnitVectors([0, 1, 0], dir);
  const L = Number.isFinite(length) && length > 0 ? length : 1;
  const shaft = {
    a: position,
    b: [position[0] + dir[0] * L, position[1] + dir[1] * L, position[2] + dir[2] * L],
    r,
  };
  return { position, quaternion, axis: dir, shaft, gripPoint: [...gripPoint], flip: !!flip };
}

/** 弓的净空胶囊（弓局部系，米）：弓臂沿弧采 12 段 + 弦两段。
    弓是 1.2m 的半圆，不是一根细柄 —— 拿握点那条轴当胶囊，会把「弓臂扫过胸口」整条漏掉。
    part 标出「弓臂 / 弦」：弦擦过握弓手的前臂是真实射箭的样子（护臂就是干这个的），
    弓臂擦过去可不行 —— 净空检查按这两类分开定豁免。 */
export function bowShaftsLocal({ draw = 0, tube = BOW_TUBE, stringR = STRING_T } = {}) {
  const d = BOW_DRAW_MAX * Math.min(1, Math.max(0, Number(draw) || 0));
  const R = BOW_R;
  const pt = (deg) => [R + R * Math.cos((deg * Math.PI) / 180), R * Math.sin((deg * Math.PI) / 180), 0];
  const segs = [];
  const step = 15; // 15° 一段 = 12 段，贴合弧度
  for (let deg = 90; deg < 270; deg += step) segs.push({ a: pt(deg), b: pt(deg + step), r: tube, part: 'limb' });
  const nock = [R + d, 0, 0];
  for (const y of [R, -R]) segs.push({ a: [R, y, 0], b: nock, r: stringR, part: 'string' });
  return segs;
}

/**
 * 弓握进手里的世界变换。
 *
 * 两条约束同时成立才算「握着弓」：
 *  1. **弓把沿握持轴**（弓局部 Y = 拇指→小指那条指节连线）—— 弓把真的穿过拳头，手指围得住；
 *     与刀剑同一套口径，不再出现「弓悬在手边、手是空的」。
 *  2. 弓面（弓臂 + 弦）落在「握点 ↔ 拉弓手」这条线上：局部 X（nock 侧）指向拉弓手的拳头，
 *     于是弦往拉弓手那侧收，弓腹朝目标方向。
 * 弓梢朝上的一端当上弓梢（Y 取握持轴里与世界 up 同侧的那头），弓不会头下脚上。
 * 拉弓量照两拳距离算：`拉弓量 = (拳距 - 半弦长) / 满弓位移`，封顶满弓。
 * @param {object} o { gripPoint, handQuaternion, drawFist（拉弓手拳头中心；缺 → 退回前臂轴）, forward, up, scale, draw }
 * @returns {{position, quaternion, shafts, draw, nock, handGap}|null} shafts = 世界系胶囊，净空检查直接吃
 */
export function bowGripWorld({ gripPoint = null, handQuaternion = null, drawFist = null, forward = null, up = [0, 1, 0], scale = 1, draw = null } = {}) {
  const s = Number.isFinite(scale) && scale > 0 ? scale : 1;
  if (!vec3Ok(gripPoint)) return null;
  const position = [gripPoint[0], gripPoint[1], gripPoint[2]];
  const u = vecUnit(up) ?? [0, 1, 0];
  const thumbSide = gripAxisOf(handQuaternion);
  const base = thumbSide ?? u;
  /* 弓梢照对世界 up：握持轴朝上那头 = 上弓梢（没有手骨时退化成「竖直摆」） */
  const sgn = base[0] * u[0] + base[1] * u[1] + base[2] * u[2] >= 0 ? 1 : -1;
  const y = vecUnit([base[0] * sgn, base[1] * sgn, base[2] * sgn]);
  if (!y) return null;
  const toDraw = vec3Ok(drawFist) ? [drawFist[0] - position[0], drawFist[1] - position[1], drawFist[2] - position[2]] : null;
  /* X（nock 侧）只能落在垂直于弓把的平面里：拉弓手方向先投影到该平面 */
  const project = (v) => {
    const d = v[0] * y[0] + v[1] * y[1] + v[2] * y[2];
    return [v[0] - y[0] * d, v[1] - y[1] * d, v[2] - y[2] * d];
  };
  let x = toDraw ? vecUnit(project(toDraw)) : null;
  /* 单手持弓（没有拉弓手，或拉弓手正好在弓把轴线上）：nock 侧朝人物前方 */
  if (!x && vec3Ok(forward)) x = vecUnit(project([-forward[0], -forward[1], -forward[2]]));
  if (!x) return null;
  const z = vecUnit(vecCross(x, y));
  if (!z) return null;
  const q = quatFromBasis(x, y, z);
  const handGap = toDraw ? Math.hypot(toDraw[0], toDraw[1], toDraw[2]) : null;
  const d = Number.isFinite(draw)
    ? Math.min(1, Math.max(0, Number(draw)))
    : Math.min(1, Math.max(0, (handGap - BOW_R * s) / (BOW_DRAW_MAX * s)));
  const worldOf = (p) => {
    const r = quatRotate(q, [p[0] * s, p[1] * s, p[2] * s]);
    return [position[0] + r[0], position[1] + r[1], position[2] + r[2]];
  };
  const shafts = bowShaftsLocal({ draw: d }).map((seg) => ({ a: worldOf(seg.a), b: worldOf(seg.b), r: seg.r * s, part: seg.part }));
  return { position, quaternion: q, shafts, draw: d, nock: worldOf(bowNockLocal({ draw: d })), handGap };
}

/** 拉弓手的钩弦手势：手指钩住弦、拇指放松 —— 拉弓手不是握弓手，指头不能合死 */
export const BOW_DRAW_GESTURE = {
  gesture: 'drawHook',
  curl: { Thumb: 0.55, Index: 0.35, Middle: 0.45, Ring: 0.5, Pinky: 0.45 },
  spread: 0.12,
};

/**
 * 握进手里的**骨骼局部**偏移（挂点存的就是这个，素体换姿势道具才跟着走）。
 * 世界算完换算成局部 —— 与「导出挂点 → 套用」同一套口径（worldToBoneLocal 互逆）。
 */
export function propGripLocal(propKey, { bonePosition = null, boneQuaternion = null, gripPoint = null, handQuaternion = null, scale = 1, length = null, radiusM = null, flip = false } = {}) {
  const w = propGripWorld(propKey, { gripPoint, handQuaternion, scale, length, radiusM, flip });
  if (!w) return null;
  return worldToBoneLocal({ bonePosition, boneQuaternion, position: w.position, quaternion: w.quaternion });
}

/**
 * 哪只手是「武器手」：离躯干中心更远的那只（举剑 / 挥棍的一侧）。
 * 两只都够不到（缺关节）时回 Right —— 与抓法表的默认手一致，绝不产出 undefined。
 */
export function weaponHandFor({ leftHand = null, rightHand = null, torso = null } = {}) {
  if (!vec3Ok(torso)) return 'Right';
  const d = (p) => (vec3Ok(p) ? Math.hypot(p[0] - torso[0], p[1] - torso[1], p[2] - torso[2]) : -1);
  return d(rightHand) >= d(leftHand) ? 'Right' : 'Left';
}

/**
 * 新挂点的默认局部偏移：别把物体埋进身体里。
 * 手/脚给「握在手里」的偏移，头给头顶，其它骨骼挂在原点外侧。
 */
export function defaultAttachLocal(boneName = '') {
  const name = String(boneName);
  if (/hand|wrist/i.test(name)) return { position: [0, 0.08, 0.14], quaternion: quatIdentity() };
  if (/foot|toe|ankle/i.test(name)) return { position: [0, -0.02, 0.1], quaternion: quatIdentity() };
  if (/head/i.test(name)) return { position: [0, 0.12, 0], quaternion: quatIdentity() };
  return { position: [0, 0.12, 0.12], quaternion: quatIdentity() };
}

/**
 * 射箭道具没写挂点时的分工：弓归握弓手、箭归勾弦手。
 * 漏了这一步，两者会被当成「自由摆放」立在地板上穿过身体 —— 看着就像道具没被拿起来。
 * 没有握点语义的道具（椅子这类）照旧留空 = 摆在地上。
 * @param {object} item 道具通道的一条（{draw, release, flight}）
 * @param {string[]} boneNames 这副架子上可挂的骨骼短名
 */
export function archeryBoneFor(item, boneNames = []) {
  if (!item) return '';
  const drawn = item.draw !== null && item.draw !== undefined;
  if (!drawn && !item.release && !item.flight) return '';
  const side = item.release || item.flight ? 'right' : 'left';
  const names = boneNames.map((n) => String(n));
  const pick = (re) => names.find((n) => re.test(n)) ?? '';
  return pick(new RegExp(`${side}.*hand|hand.*${side}`, 'i')) || pick(/hand/i);
}

// ════════════════════════════════════════════════════════════
// 射箭通道（纯几何）：LLM 只写枚举，向量由两只手的世界位置算
//
// 不拿 Hips 的局部轴当「角色朝向」：不同素体的 Hips 局部轴未必对齐世界轴，
// 而握弓手 / 拉弓手在任何素体上都有明确的骨骼名 —— 瞄准轴按两手位置算，
// 换素体、转身后都同一条口径。
// ════════════════════════════════════════════════════════════

/** 飞行方向枚举（脚本层与宿主面板只认这份）：aim = 沿瞄准轴（拉弓手 → 握弓手） */
export const FLIGHT_AXES = ['aim', 'back', 'left', 'right', 'up', 'down'];
/** 射程档位 → 飞行距离（米）：模型不写坐标，只写档位 */
export const FLIGHT_DISTANCES = { close: 2, mid: 6, far: 16 };

const cross3 = (u, v) => [
  u[1] * v[2] - u[2] * v[1],
  u[2] * v[0] - u[0] * v[2],
  u[0] * v[1] - u[1] * v[0],
];

function unit(v) {
  const n = Math.hypot(v[0], v[1], v[2]);
  return n > 1e-6 ? v.map((x) => x / n) : null;
}

/**
 * 瞄准基：forward = 握弓手位置 - 拉弓手位置（箭沿这条轴飞），right / up 由它与世界 Y 张出来。
 * 两手重合（还没摆拉弓姿态）→ 退回世界 +Z：宁可飞错方向也不产出 NaN。
 * @param {object} o { bowHand, nockHand } 两个骨骼的世界位置（米）
 */
export function aimBasis({ bowHand = null, nockHand = null } = {}) {
  const a = vec3Ok(bowHand) ? bowHand : null;
  const b = vec3Ok(nockHand) ? nockHand : null;
  const forward = a && b ? unit(a.map((v, i) => v - b[i])) : null;
  if (!forward) return { forward: [0, 0, 1], right: [-1, 0, 0], up: [0, 1, 0] };
  const right = unit(cross3(forward, [0, 1, 0])) ?? [-1, 0, 0];
  return { forward, right, up: unit(cross3(right, forward)) ?? [0, 1, 0] };
}

/** 枚举 → 单位向量：认不出的枚举落到 aim（与脚本层同一口径：丢掉不猜） */
export function flightVector(basis, axis = 'aim') {
  const name = FLIGHT_AXES.includes(axis) ? axis : 'aim';
  const b = basis ?? aimBasis({});
  const flip = (v) => v.map((x) => -x);
  switch (name) {
    case 'back': return flip(b.forward);
    case 'left': return flip(b.right);
    case 'right': return b.right;
    case 'up': return b.up;
    case 'down': return flip(b.up);
    default: return b.forward;
  }
}

/** 绕轴转角度（度）→ 四元数 */
function qFromAxisDeg(axis, deg) {
  const n = Math.hypot(axis[0], axis[1], axis[2]) || 1;
  const half = ((Number(deg) || 0) * Math.PI) / 360; // 半角：deg → 弧度再除以 2
  const s = Math.sin(half);
  return [(axis[0] / n) * s, (axis[1] / n) * s, (axis[2] / n) * s, Math.cos(half)];
}

/** 欧拉角（度，XYZ 序）→ 四元数：零件 rotation 与预设写骨同一条口径 */
export function eulerDegToQuat(rotation = [0, 0, 0]) {
  const [x, y, z] = rotation;
  return quatMul(
    quatMul(qFromAxisDeg([1, 0, 0], x), qFromAxisDeg([0, 1, 0], y)),
    qFromAxisDeg([0, 0, 1], z),
  );
}



