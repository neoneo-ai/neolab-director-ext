/**
 * 自身穿模检测（capsule self-intersection）—— 只检测、只报告，不自动解穿。
 *
 * 为什么是胶囊而不是网格求交：蒙皮网格逐帧求交在浏览器里根本跑不动；
 * 胶囊 = 「骨骼段 + 这层几何的真实粗细（rig.js 的 segThickness）」，
 * 段-段最近距离一次代数就能算完，40 根骨 ≈ 800 对，微秒级。
 * 代价是几何近似：胶囊比黏土身体略瘦，所以阈值取 2cm 时报出来的是
 * 「明确扎进去」的那些，浅穿漏报，不假报（宁漏不误，第一版只要可见化）。
 *
 * 纯数学 + 纯数组输入（不读 THREE 对象）—— 姿势控制器（浏览器）与动画导入脚本（Node）共用。
 * 跳过规则是这套检测的核心：相连骨在解剖上必然贴着（肘弯时上臂胶囊和 forearm 胶囊
 * 就是接触的），把它们当穿模等于每帧报警；只有**跨链**的接触才是穿模。
 */
import { bodyShape, segThickness } from '../core/rig.js';

/** 警告阈值（米）：第一版只看「明确扎进去 2cm」，浅穿不报 */
export const PENETRATION_WARN_M = 0.02;

/** 末端骨（没有子骨）的胶囊近似：沿父→本方向续一段，长度/粗细按部位实测（后缀匹配，骨名带左右前缀） */
const TERMINAL_SEG = [
  [/Head$/, { len: 0.12, r: 0.1 }],
  [/Hand$/, { len: 0.09, r: 0.045 }],
  [/(ToeBase|Toe)$/, { len: 0.07, r: 0.035 }],
  [/Neck$/, { len: 0.06, r: 0.035 }],
];
/** 叶子骨（指尖等）没有量到表面半径时的兜底粗细（米） */
const LEAF_R_M = 0.018;
const terminalFor = (short) => {
  for (const [re, seg] of TERMINAL_SEG) if (re.test(short)) return seg;
  return null; // 手指末端等不建胶囊：段太短，胶囊比手掌还粗，只会制造噪声
};


/** 皮肤外扩：胶囊半径 = rig.js 的骨骼段粗细 + 这层软组织余量（米）。
 *  12mm 会把「T-Pose 下肩颈相邻」报成穿模（实测多算 2.4cm），4mm 是既不假报又能盖住贴图的余量。 */
export const SKIN_PAD_M = 0.004;

/** 骨骼链归属：跨链接触才是穿模；同链相连骨是解剖上的正常贴合 */
const CHAIN_OF = (short) => {
  if (/^(Hips|Spine)/.test(short)) return 'torso';
  if (/^(Neck|Head)/.test(short)) return 'head';
  if (/^Left/.test(short)) return short.includes('Leg') || short.includes('Foot') || short.includes('Toe') ? 'leftLeg' : short.includes('Hand') || short.includes('Finger') || short.includes('Thumb') || short.includes('Index') || short.includes('Middle') || short.includes('Ring') || short.includes('Pinky') ? 'leftHand' : 'leftArm';
  if (/^Right/.test(short)) return short.includes('Leg') || short.includes('Foot') || short.includes('Toe') ? 'rightLeg' : short.includes('Hand') || short.includes('Finger') || short.includes('Thumb') || short.includes('Index') || short.includes('Middle') || short.includes('Ring') || short.includes('Pinky') ? 'rightHand' : 'rightArm';
  return 'other';
};

/** 骨骼段 → 胶囊：a = 本骨位置，b = 子骨位置（末端骨沿父→本方向续一段） */
function boneCapsule(s) {
  const S = bodyShape(s.shape ?? 'neutral');
  const key = s.key;
  const short = key.split('#')[0];
  const pad = s.skinPad ?? SKIN_PAD_M;
  /* 半径 = 网格真实表面半径 + 皮肤余量。表面半径由 src/pose/bodyRadii.js 从蒙皮网格量出：
     只取 segThickness（骨骼段粗细）时两头都是错的 —— Y Bot 骨盆网格 ~0.13m 而骨盆胶囊只有 0.07m
     （手指插进骨盆看不见），手指却按默认 0.035m 算成 7cm 粗（自然站姿的指尖碰大腿被误报）。
     没有网格样本（纯数学骨架 / 单测合成胶囊）时才退回骨骼段粗细。 */
  const surface = s.radii?.[short];
  const r = (surface > 0 ? surface : segThickness(short, S)) + pad;
  if (s.child) return { key, chain: CHAIN_OF(short), a: s.pos, b: s.child, r };
  const term = terminalFor(short);
  if (!s.dir) return null;
  /* 末端骨：有量到的表面半径（指尖 / 掌 / 头）就沿父→本续一段，长度 = 2×粗细；
     没量到（纯数学骨架）才用 TERMINAL_SEG 的实测兜底。指尖不建胶囊 = 指尖插进身体看不见。 */
  const len = term ? term.len : (surface > 0 ? Math.max(surface * 2, LEAF_R_M) : 0);
  if (!(len > 0)) return null;
  const d = [s.dir[0] * len, s.dir[1] * len, s.dir[2] * len];
  return { key, chain: CHAIN_OF(short), a: s.pos, b: [s.pos[0] + d[0], s.pos[1] + d[1], s.pos[2] + d[2]], r };
}


/**
 * 骨段样本 → 胶囊数组。
 * @param {Array} samples [{ key, shape, pos:[x,y,z], child:[x,y,z]|null, dir:[x,y,z]|null, radii }]
 *                        pos/child 为**米制**世界坐标（米）—— 与 segThickness 同一单位
 *                        radii 为可选的「骨短名 → 网格表面半径（米）」，见 bodyRadii.js
 * @returns {Array} [{ key, chain, a, b, r }]
 */
export function buildCapsules(samples = []) {
  return samples.map(boneCapsule).filter(Boolean);
}

/** 点到线段最近距离 */
export function pointSegDistance(p, a, b) {
  const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const l2 = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
  if (l2 <= 1e-12) return Math.hypot(p[0] - a[0], p[1] - a[1], p[2] - a[2]);
  const t = Math.min(1, Math.max(0, ((p[0] - a[0]) * d[0] + (p[1] - a[1]) * d[1] + (p[2] - a[2]) * d[2]) / l2));
  return Math.hypot(p[0] - (a[0] + t * d[0]), p[1] - (a[1] + t * d[1]), p[2] - (a[2] + t * d[2]));
}

/**
 * 两线段最近距离：Ericson 直线解 + 端点候选兜底。
 * 直线解在**平行/退化**（D≈0）时只能固定一个参数，会漏掉「端点对」这个最优解
 * （两段平行错开时最接近的其实是端点），所以再把 4 个端点到对边的距离一起取最小。
 * @returns {{ dist, t, s }}
 */
export function segSegDistance(p1, q1, p2, q2) {
  const d1 = [q1[0] - p1[0], q1[1] - p1[1], q1[2] - p1[2]];
  const d2 = [q2[0] - p2[0], q2[1] - p2[1], q2[2] - p2[2]];
  const w0 = [p1[0] - p2[0], p1[1] - p2[1], p1[2] - p2[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const clamp01 = (v) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);
  const a = dot(d1, d1);
  const e = dot(d2, d2);
  const f = dot(d2, w0);
  let t = 0; // 段 2 参数
  let s = 0; // 段 1 参数
  const EPS = 1e-12;
  if (a <= EPS && e <= EPS) {
    t = 0;
    s = 0;
  } else if (a <= EPS) {
    t = clamp01(f / e);
    s = 0;
  } else {
    const c = dot(d1, w0);
    if (e <= EPS) {
      s = clamp01(-c / a);
      t = 0;
    } else {
      const b = dot(d1, d2);
      const D = a * e - b * b;
      if (D > EPS) {
        s = clamp01((b * f - c * e) / D);
        t = clamp01((a * f - b * c) / D);
      } else {
        s = 0;
        t = clamp01((b * s + f) / e);
      }
    }
  }
  const c1 = [p1[0] + s * d1[0], p1[1] + s * d1[1], p1[2] + s * d1[2]];
  const c2 = [p2[0] + t * d2[0], p2[1] + t * d2[1], p2[2] + t * d2[2]];
  const linear = Math.hypot(c1[0] - c2[0], c1[1] - c2[1], c1[2] - c2[2]);
  const dist = Math.min(
    linear,
    pointSegDistance(p1, p2, q2),
    pointSegDistance(q1, p2, q2),
    pointSegDistance(p2, p1, q1),
    pointSegDistance(q2, p1, q1),
  );
  return { dist, t, s, c1, c2 };
}

/**
 * 候选对：跨链 + 非父子/祖孙。
 * 相连骨（父子、祖孙）在解剖上必然接触 —— 不跳过的话摆个肘就报警。
 * @param {Array} capsules buildCapsules 的产物
 * @param {Map|Object} parentOf key → 父 key（跳直接相连骨用）
 */
export function candidatePairs(capsules, parentOf = {}) {
  const pairs = [];
  const anc = (key, n) => {
    let k = key;
    for (let i = 0; i < n; i++) {
      k = parentOf[k] ?? null;
      if (k === null || k === undefined) return null;
    }
    return k;
  };
  for (let i = 0; i < capsules.length; i++) {
    for (let j = i + 1; j < capsules.length; j++) {
      const a = capsules[i];
      const b = capsules[j];
      if (a.chain === b.chain) continue; // 同链（含手指）相邻是正常贴合
      const ka = a.key;
      const kb = b.key;
      if (ka === kb) continue;
      if (parentOf[ka] === kb || parentOf[kb] === ka) continue;      // 父子
      if (anc(ka, 2) === kb || anc(kb, 2) === ka) continue;          // 祖孙
      /* 同父兄弟（颈×双肩、左大腿×右大腿、五指互贴 …）：共用一个关节，胶囊在**那个关节附近**
         必然贴合 —— T-Pose 里 Neck×LeftShoulder 的 2.5cm 就是这种解剖贴合，报了就是给正常姿势报警。
         所以兄弟对不是整对跳过，而是「接触点落在两骨原点连线中点附近」才豁免：
         双腿在小腹处相碰 = 解剖贴合（豁免）；两条大腿在中段互相越过身体中线 = 真穿模（要报）。
         远端互穿（前臂×躯干、左小腿×右小腿）本来就不是兄弟对，不受影响。 */
      const sibling = !!parentOf[ka] && parentOf[ka] === parentOf[kb];
      pairs.push(sibling ? [a, b, 'sibling'] : [a, b]);
    }
  }
  return pairs;
}

/**
 * 同父兄弟的「解剖贴合」半径（米）：接触点落在两骨原点（共用关节）这么近以内，
 * 认定是必然贴合（颈贴肩、双腿在小腹处相碰），不报警。
 * 大腿中段的互穿离这个中点 20cm 以上，仍会报。
 */
export const SIBLING_JOINT_M = 0.12;

/**
 * 链根「嵌入区」半径（米）：手臂根（肩）扎进胸腔、大腿根扎进骨盆、颈根扎进躯干 ——
 * 这些部位的外层表面本来就包在对方里面（换成真实体表半径后 T-Pose 的肩×胸腔必然重叠 4cm），
 * 属于解剖贴合。只有接触点落在链根关节附近这一段才算，前臂压进胸腔、手插进骨盆照旧要报。
 */
export const ATTACH_EMBED_M = 0.2;

/** 胶囊 → 骨短名 */
const shortOfKey = (key) => String(key).split('#')[0];

/**
 * 链根锚点表：链 → { 链根骨 key, 链根关节坐标, 父链, 「贴根一小段」的骨集合 }。
 * 遍历顺序是自上而下的，所以每根链第一次出现的胶囊就是链根。
 * @param {Array} capsules buildCapsules 产物
 * @param {object} parentOf key → 父 key
 */
export function chainAnchors(capsules, parentOf = {}) {
  const chainOfKey = {};
  const rootKey = {};
  for (const c of capsules) {
    chainOfKey[c.key] = c.chain;
    if (rootKey[c.chain] === undefined) rootKey[c.chain] = c.key;
  }
  const anchors = {};
  for (const c of capsules) {
    const ch = c.chain;
    if (rootKey[ch] !== c.key) continue;
    const pk = parentOf[c.key];
    const pch = pk ? chainOfKey[pk] : null;
    if (!pch || pch === ch) continue;
    anchors[ch] = { key: c.key, joint: c.a, parentChain: pch, near: new Set([c.key]) };
  }
  for (const c of capsules) {
    const p = parentOf[c.key];
    const a = p ? anchors[chainOfKey[p]] : null;
    if (a && a.key === p) a.near.add(c.key);
  }
  return anchors;
}

/**
 * 检测穿模对。
 * @param {Array} capsules buildCapsules 产物
 * @param {object} o { parentOf, threshold } threshold 单位米
 * @returns {{ pairs: [{a,b,overlapCm,distCm}], maxOverlapCm, count, thresholdCm }}
 */
export function checkSelfIntersection(capsules, { parentOf = {}, threshold = PENETRATION_WARN_M, siblingJointM = SIBLING_JOINT_M, attachEmbedM = ATTACH_EMBED_M } = {}) {
  const anchors = chainAnchors(capsules, parentOf);
  const out = [];
  for (const [a, b, kind] of candidatePairs(capsules, parentOf)) {
    const { dist, c1, c2 } = segSegDistance(a.a, a.b, b.a, b.b);
    const overlap = a.r + b.r - dist;
    if (overlap <= threshold) continue;
    if (kind === 'sibling') {
      /* 兄弟对：接触点越靠近两骨原点（共用关节）越像解剖贴合 */
      const jm = [(a.a[0] + b.a[0]) / 2, (a.a[1] + b.a[1]) / 2, (a.a[2] + b.a[2]) / 2];
      const near = Math.min(Math.hypot(c1[0] - jm[0], c1[1] - jm[1], c1[2] - jm[2]), Math.hypot(c2[0] - jm[0], c2[1] - jm[1], c2[2] - jm[2]));
      if (near <= siblingJointM) continue;
    }
    const aa = anchors[a.chain];
    const ba = anchors[b.chain];
    /* ① 链根嵌入区：手臂根贴胸腔 / 大腿根贴骨盆 / 颈根贴躯干 —— 表面本来就互相包住 */
    const embed =
      (aa && aa.parentChain === b.chain && Math.hypot(c1[0] - aa.joint[0], c1[1] - aa.joint[1], c1[2] - aa.joint[2]) <= attachEmbedM) ||
      (ba && ba.parentChain === a.chain && Math.hypot(c2[0] - ba.joint[0], c2[1] - ba.joint[1], c2[2] - ba.joint[2]) <= attachEmbedM);
    if (embed) continue;
    /* ② 两条链「贴根那一小段」互贴（颈 × 肩）：接触点落在两个链根连线的中点附近 */
    if (aa && ba && aa.near.has(a.key) && ba.near.has(b.key)) {
      const jm = [(aa.joint[0] + ba.joint[0]) / 2, (aa.joint[1] + ba.joint[1]) / 2, (aa.joint[2] + ba.joint[2]) / 2];
      const near = Math.min(Math.hypot(c1[0] - jm[0], c1[1] - jm[1], c1[2] - jm[2]), Math.hypot(c2[0] - jm[0], c2[1] - jm[1], c2[2] - jm[2]));
      if (near <= siblingJointM) continue;
    }
    out.push({ a: a.key, b: b.key, overlapCm: +(overlap * 100).toFixed(1), distCm: +(dist * 100).toFixed(1) });
  }

  out.sort((x, y) => y.overlapCm - x.overlapCm);
  return {
    pairs: out,
    count: out.length,
    maxOverlapCm: out.length ? out[0].overlapCm : 0,
    thresholdCm: +(threshold * 100).toFixed(1),
  };
}

/** 穿模结果 → 一行警告文案（toast / 导入报告 / 脚本 console 共用） */
export function summarizePenetration(res, { max = 3 } = {}) {
  if (!res?.count) return '';
  const top = res.pairs.slice(0, max).map((p) => `${p.a}×${p.b} ${p.overlapCm}cm`).join(' · ');
  return `自身穿模：${res.count} 处，最深 ${res.maxOverlapCm}cm（阈值 ${res.thresholdCm}cm）— ${top}`;
}

/**
 * 解穿推出余量（米）：把末端推到体表外 15mm，留出皮下组织与阈值的空间。
 * 导出给 poseController.resolvePenetration / 动画逐帧解穿共用 —— 阈值与余量必须同源，
 * 否则「推到不报」这件事没有保证。
 */
export const PUSH_MARGIN_M = 0.015;

/** 解穿最多迭代几轮：手插进躯干/骨盆这种，一轮只挪 15mm，深插的要三四轮才出得来 */
export const PUSH_MAX_ROUNDS = 8;

/**
 * 穿模严重度（cm）：所有穿模对的重叠深度之和。
 * 解穿每轮的「有没有进步」用它判 —— 只看对数的话，深度从 12cm 削到 3cm 这种
 * 真正在往外走的一步会因为对数没变而被当成失败回滚。
 */
export const penetrationSeverity = (res) => (res?.pairs ?? []).reduce((s, p) => s + (Number(p.overlapCm) || 0), 0);

/**
 * 骨短名 → **有自由末端**的肢体侧：'Left' | 'Right' | null。
 * 只有手臂链（Arm / ForeArm / Hand / 手指）能靠末端效应器推出去；
 * 腿、躯干、头返回 null —— 推大腿等于偷改站姿，那种穿模只报不改。
 */
export function limbSideOf(key) {
  const short = String(key).split('#')[0];
  if (/^Left(ForeArm|Arm|Hand)/.test(short)) return 'Left';
  if (/^Right(ForeArm|Arm|Hand)/.test(short)) return 'Right';
  return null;
}

/**
 * 穿模对 → 「该把手往哪儿推多远」的计划（纯几何，不碰 THREE）。
 *
 * 规则：**只有带自由末端的手臂链可推**（limbSideOf）。每对穿模里，
 * 「手臂侧」被推离「对方侧」，方向 = 两胶囊最近接触点连线（对方 → 手臂），
 * 深度 = 该侧所有穿透里最深那对的重叠量 + 余量。
 * - 手臂 × 躯干/骨盆/大腿/头 → 只有手臂那侧有计划（腿与躯干不动 = 站姿不被偷改）；
 * - 双手互穿 → 两侧都有末端，对称地互相推开；
 * - 双腿互穿 / 腿 × 躯干 → 两侧都没有可推末端，计划为空，只报不改。
 * @param {Array} capsules buildCapsules 产物
 * @param {object} res checkSelfIntersection 产物
 * @param {object} o { margin（米）}
 * @returns {{ Left: null | { dir:[x,y,z], depth }, Right: null | {…} }} depth 为米
 */
export function planPenetrationPush(capsules, res, { margin = PUSH_MARGIN_M, attachEmbedM = ATTACH_EMBED_M, parentOf = {} } = {}) {
  const capOf = new Map((capsules ?? []).map((c) => [c.key, c]));
  const anchors = chainAnchors(capsules, parentOf);
  const near = (p, q) => Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
  const acc = { Left: null, Right: null };
  for (const p of res?.pairs ?? []) {
    const sa = limbSideOf(p.a);
    const sb = limbSideOf(p.b);
    if (!sa && !sb) continue; // 双腿互穿 / 腿 × 躯干：没有可推末端，只报不改
    const A = capOf.get(p.a);
    const B = capOf.get(p.b);
    if (!A || !B) continue;
    const { c1, c2 } = segSegDistance(A.a, A.b, B.a, B.b);
    const nx = c1[0] - c2[0]; // 由 B 指向 A
    const ny = c1[1] - c2[1];
    const nz = c1[2] - c2[2];
    const len = Math.hypot(nx, ny, nz);
    if (len < 1e-6) continue;
    const depth = (Number(p.overlapCm) || 0) / 100;
    /* 手臂侧被推离对方；两侧都是手臂时对称地各推各的 */
    const movers = sa && sb ? [[sa, 1, A, c1, B, c2], [sb, -1, B, c2, A, c1]] : sa ? [[sa, 1, A, c1, B, c2]] : [[sb, -1, B, c2, A, c1]];
    for (const [side, sign, mover, contact, target, targetContact] of movers) {
      /* 解剖贴合的接触不推 —— 末端 CCD 搬不动关节，硬推的解是「整条手臂/肩膀平移」，
         姿态变形比原穿模更难看（T-Pose 实测：把两肩往外推 5cm 换来 1 对消解，人形走样）。
         两条判据：① 接触点同时落在两条链的根关节（肩/髋/颈根）嵌入区里
         —— 两条肢体挂在同一副躯干上的那一团，画面上本来就不穿；
         ② 接触点落在自己这条链的根关节嵌入区、对方正是它的父链（手臂根贴胸腔、腿根贴骨盆）。
         手扎进躯干/大腿的接触在肢体远端、离两条链的根都远 → 照推。 */
      const aa = anchors[mover.chain];
      const ta = anchors[target.chain];
      const mx = (contact[0] + targetContact[0]) / 2;
      const my = (contact[1] + targetContact[1]) / 2;
      const mz = (contact[2] + targetContact[2]) / 2;
      const attach =
        (aa && ta && near([mx, my, mz], aa.joint) <= attachEmbedM && near([mx, my, mz], ta.joint) <= attachEmbedM) ||
        (aa && near(contact, aa.joint) <= attachEmbedM && (target.chain === aa.parentChain || target.key === aa.parentChain));
      if (attach) continue;
      const a = (acc[side] ??= { x: 0, y: 0, z: 0, depth: 0 });
      a.x += (sign * nx) / len;
      a.y += (sign * ny) / len;
      a.z += (sign * nz) / len;
      a.depth = Math.max(a.depth, depth);
    }
  }


  const out = { Left: null, Right: null };
  for (const side of ['Left', 'Right']) {
    const a = acc[side];
    if (!a || a.depth <= 0) continue;
    const l = Math.hypot(a.x, a.y, a.z);
    if (l < 1e-6) continue;
    out[side] = { dir: [a.x / l, a.y / l, a.z / l], depth: a.depth + margin };
  }
  return out;
}



/**
 * 骨架（任意 THREE 骨骼树）→ 胶囊 + 父子表。
 * 鸭子类型，**不 import three**：只读 node.isBone / node.name / node.matrixWorld.elements
 * （平移在 12/13/14），调用方先 hips.updateMatrixWorld(true)。
 *
 * 单位口径：世界坐标本来就是米（GLB 根缩放 0.01 之后），故 unitScale 默认 1；
 * 别把 unitComp 乘进来 —— 那是关节球半径换算用的（rig 局部单位 → 米），乘了胶囊会粗 100 倍。
 * @param {object} hips 骨骼根
 * @param {object} o { unitScale, shape, skinPad, threshold, limitChain, radii }
 *                    radii 省略时读 hips.userData.bodyRadii（角色加载时量好的网格表面半径）
 * @returns {{ capsules, parentOf, res }} res = checkSelfIntersection 的结果
 */
export function detectSelfIntersection(hips, { unitScale = 1, shape = null, skinPad, threshold = PENETRATION_WARN_M, shortOf = null, radii } = {}) {
  const shapeOf = shape ?? hips?.userData?.shape ?? 'neutral';
  const radiiOf = radii ?? hips?.userData?.bodyRadii ?? null;
  const samples = [];
  const parentOf = {};
  const seen = new Map();
  const keyOf = (name) => {
    const short = shortOf ? shortOf(name) : String(name).replace(/^mixamorig\d*[:._\-]*/i, '');
    const n = seen.get(short) ?? 0;
    seen.set(short, n + 1);
    return n === 0 ? short : `${short}#${n}`;
  };
  const posOf = (node) => {
    const e = node.matrixWorld?.elements;
    if (!e) return null;
    return [e[12] * unitScale, e[13] * unitScale, e[14] * unitScale];
  };
  const walk = (node, parentKey, parentPos) => {
    const boneChildren = (node.children ?? []).filter((c) => c.isBone);
    let key = parentKey;
    let pos = parentPos;
    if (node.isBone) {
      key = keyOf(node.name);
      pos = posOf(node);
      parentOf[key] = parentKey;
      const childBone = boneChildren[0];
      const childPos = childBone ? posOf(childBone) : null;
      let dir = null;
      if (pos) {
        if (childPos && parentPos) dir = sub(childPos, pos);
        else if (parentPos) dir = sub(pos, parentPos);
      }
      if (pos) samples.push({ key, shape: shapeOf, pos, child: childPos, dir, skinPad, radii: radiiOf });

    }
    boneChildren.forEach((c) => walk(c, key, pos));
  };
  walk(hips, null, null);
  const capsules = buildCapsules(samples);
  const res = checkSelfIntersection(capsules, { parentOf, threshold });
  return { capsules, parentOf, res };
}

const sub = (a, b) => {
  const v = [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const l = Math.hypot(v[0], v[1], v[2]) || 1;
  return [v[0] / l, v[1] / l, v[2] / l];
};


// ════════════════════════════════════════════════════════════
// 道具 vs 身体（握点净空）
//
// 骨骼胶囊那套距离算法（segSegDistance）在这里复用：道具柄轴当一条胶囊。
// 「手指围住柄」是握持的本体 —— 那只手的整条链在 excludeKeys 里豁免；
// 前臂 / 躯干 / 大腿 / 头照旧要查：柄从掌心穿进前臂 = 用户看到的「道具穿模」。
// ════════════════════════════════════════════════════════════

/** 道具柄轴 → 与骨骼胶囊同形状（共用距离算法）。key = 道具 id，报穿模时说得清是谁 */
export function propCapsule(shaft, key = 'prop') {
  if (!shaft || !shaft.a || !shaft.b) return null;
  return { key, chain: 'prop', a: shaft.a, b: shaft.b, r: shaft.r };
}

/**
 * 道具柄轴 vs 身体胶囊的穿模对。
 * @param {Array} shafts [{ key, a, b, r }]（propKit 的 propGripWorld 给的 shaft，套上 key）
 * @param {Array} capsules 骨骼胶囊（detectSelfIntersection 的产物）
 * @param {object} o { excludeKeys（握它那只手的链）, threshold, skinPad }
 * @returns {{ pairs, worstCm }} pairs = [{ prop, bone, dist, need, overlapCm, c1, c2 }]，c1 在道具轴上、c2 在身体上
 */
export function checkPropPenetration(shafts = [], capsules = [], { excludeKeys = [], threshold = PENETRATION_WARN_M, skinPad = SKIN_PAD_M } = {}) {
  const excl = new Set(excludeKeys ?? []);
  const pairs = [];
  for (const shaft of shafts) {
    const cap = propCapsule(shaft, shaft?.key ?? 'prop');
    if (!cap) continue;
    for (const c of capsules ?? []) {
      if (excl.has(c.key)) continue;
      const { dist, c1, c2 } = segSegDistance(cap.a, cap.b, c.a, c.b);
      const need = cap.r + c.r + skinPad;
      if (need - dist < threshold) continue;
      pairs.push({ prop: cap.key, bone: c.key, dist, need, overlapCm: Math.round((need - dist) * 100), c1, c2 });
    }
  }
  return { pairs, worstCm: pairs.reduce((m, p) => Math.max(m, p.overlapCm), 0) };
}

/**
 * 把道具推离身体的世界平移（米）：每对穿模沿「身体接触点 → 道具接触点」的法线推
 * 重叠深度 + 余量，多对取向量和。**只动道具，不动骨骼** ——
 * 解穿模不能靠偷改用户的姿势（与 planPenetrationPush 同一原则）。
 * @param {Array} pairs checkPropPenetration 的 pairs
 * @param {object} o { margin }
 * @returns {number[]|null} 平移向量；没有穿模 → null
 */
export function propPenetrationShift(pairs = [], { margin = PUSH_MARGIN_M } = {}) {
  const acc = [0, 0, 0];
  for (const p of pairs) {
    const nx = p.c1[0] - p.c2[0];
    const ny = p.c1[1] - p.c2[1];
    const nz = p.c1[2] - p.c2[2];
    const l = Math.hypot(nx, ny, nz);
    if (!(l > 1e-6)) continue;
    const depth = (Number(p.overlapCm) || 0) / 100 + margin;
    acc[0] += (nx / l) * depth;
    acc[1] += (ny / l) * depth;
    acc[2] += (nz / l) * depth;
  }
  const len = Math.hypot(acc[0], acc[1], acc[2]);
  if (!(len > 1e-6)) return null;
  return acc;
}
