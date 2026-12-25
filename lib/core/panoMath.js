/**
 * panoMath —— 全景几何第三层：框选 ↔ 机位 ↔ 裁片 + 像素地平线拟合（纯函数，浏览器与 Node 共用）
 *
 * 为什么单独一层（路线见 docs/pano-calib-plan.md §5.1）：
 *  HDRI 出外观与光照，MoGe 出几何与尺度，**构图与相机**是缺的那一层 ——
 *  在全景上拖一个框要等于一个可训练的机位；反过来一个机位要能算出它吃哪块全景像素。
 *
 * 三条纪律（本文件的存在理由，违反任意一条就是「地面朝天花板」的复发点）：
 *  1. **本层不许出现轴换算**：进出方向一律走 panoramaKit / locationCalib（AXIS_PRESETS + transformPoint）。
 *     逆轴只从 AXIS_PRESETS 派生（axisPresetInverse），测试逐预设钉住它与 transformPoint 等价。
 *  2. **fov ↔ 内参只有 fovToIntrinsics 一份**：本层只调它，不自算 fx，闸门阈值也不复制（越界由它抛）。
 *  3. **不写第二份 equirect 映射**：球面映射一律 panoramaUvToDirection / panoramaDirectionToUv。
 *
 * 显示层 ↔ 全景：几何一律用**全景 uv（pano-u）**。画布是把底图**原样**画的（画布 x = 来源像素列号），
 *  而「列号 = 全景 u 的几分之几」随来源变 → 逐来源 u 起点 PANOMATH_U_ORIGIN（位图/产物 0，HDRI 显示轨 −0.5）。
 *  面板取框必须先过 displayUvToPanoUv —— 起点偏移与行序翻转只在这一对函数里发生一次。
 *
 * 地平线模型（闭式，测试逐点锁）：
 *  相机 pitch p（抬头为正）/ roll r，世界重力在全景系 = (sin r, -sin p·cos r, cos p·cos r)；
 *  地平线 = 与之垂直的方向集合，解出
 *      tan el(θ) = tan p · sin θ - [sin r / (cos p · cos r)] · cos θ
 *  （θ = (1-u)·2π，el = 90 - 180v；p=0 且 r=0 → 直线 v=0.5 ✓）
 *  反问题写成线性最小二乘 sin el = a·(cos el·sin θ) + b·(cos el·cos θ)
 *  → **p = atan(a)、r = atan(-b·cos p)**（闭式精确解，不是近似；残差在测试里钉 <1e-6）
 *
 * 数值由 tests/panoMath.node.test.mjs 锁死。
 */

import { PANORAMA_AXES, panoramaDirectionToUv, panoramaUvToDirection } from './panoramaKit.js';
import { AXIS_PRESETS, fovToIntrinsics, mat3ToQuat, mul3, quatToMat3, transformPoint } from './locationCalib.js';

const DEG = Math.PI / 180;
const TAU = Math.PI * 2;
const IDENTITY_PERM = [0, 1, 2];

/**
 * 底图列号（画布 x/W）与全景 u 的**起点偏移**，逐来源（旧口径「对所有来源一律 1−u 镜像」两条都不成立：
 * 写机位的 yaw 关于画布镜像，误差 0–180°，正是「框在左边、机位朝右 / 框到机位对不上」的源头）。
 *  · `pano`：MoGe 产物 image.jpg 与用户位的等距柱状位图 —— 列号就是全景 u（panoramaKit 与 MoGe 逐字同口径）
 *  · `hdri`：HDRI 显示轨像素 —— 背景球按 three 的 equirect（u = atan2(z,x)/2π+0.5）标定过 u 镜像
 *    （hdriBackground.ensureSky 的实测口径），于是同一世界方向下 raw u = 全景 u − 半圈
 */
export const PANOMATH_U_ORIGIN = { pano: 0, hdri: -0.5 };
/**
 * 全景 v 在显示层的翻转口径（默认不翻 —— 位图/canvas 源「顶行先」，第 0 行就是天顶）。
 * 为什么要有这一枚：像素轨的行序**随来源变**。HDRI 显示轨吃的是 three 解码出来的贴图数组
 * （`flipY=false`，EXR 扫描线由 loader 按 lineOrder 排），polyhaven 那类「顶行先写」的文件
 * 解码第 0 行 = 文件末行 = **天底**；背景球 `uv.y=1`（天顶）采贴图**末行** → 视口正好正
 * （hdriBackground.ensureSky 注释里的实测口径），而面板把第 0 行画在画布顶就翻了。
 * 所以「上下」不是能猜死的常量：面板按来源设 flipV（并允许用户改），几何只认这一对函数。
 */
export const PANOMATH_MIRROR_V = false;
/** 裁片帧的像素上下限（下限与 fovToIntrinsics 一致，上限是本层自定的内存闸门） */
export const PANOMATH_FRAME = { minPx: 8, maxPx: 4096 };
/** 地平线拟合闸门（阈值只在本层出现，别处引用它） */
export const PANOMATH_HORIZON_GATE = {
  minSamples: 2,
  /** 采样点方位跨度小于这个数 → roll 不可辨识（rollDeg 给 null，不猜） */
  minAzimuthSpreadDeg: 30,
  /** 贴天顶/天底的采样点退化（cos el → 0），剔除 */
  poleEps: 1e-9,
};
/** 35mm 等效传感器宽（SHARP 的 focal_length_mm 换算用，只在此处定义一次） */
export const PANOMATH_SENSOR_WIDTH_MM = 36;

// ---------------------------------------------------------------- 向量小工具（本层私有，不引 three）
const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const dot3 = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross3 = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
function unit3(v) {
  const n = Math.hypot(v[0], v[1], v[2]);
  if (!(n > 0)) return null;
  return [v[0] / n, v[1] / n, v[2] / n];
}
function angleDeg3(a, b) {
  const na = Math.hypot(a[0], a[1], a[2]);
  const nb = Math.hypot(b[0], b[1], b[2]);
  if (!(na > 0) || !(nb > 0)) return NaN;
  return Math.acos(clamp(dot3(a, b) / (na * nb), -1, 1)) / DEG;
}
/** 绕 +Y 旋转矩阵（行主序）—— 只做 rotationY 的正/反，不是轴换算（轴权威在 AXIS_PRESETS） */
function rotY(rad) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}


// ---------------------------------------------------------------- 轴预设的逆（派生自 AXIS_PRESETS，不新增表）
/**
 * 轴预设的逆预设：forward 是 project[a] = src[perm[a]]·sign[a]，
 * 逆就是 permInv[perm[a]] = a、signInv[perm[a]] = sign[a]。
 * @param {string} axesKey AXIS_PRESETS 的键
 * @returns {{sign:number[], perm:number[]}}
 */
export function axisPresetInverse(axesKey) {
  const preset = AXIS_PRESETS[axesKey];
  if (!preset) throw new Error(`axisPresetInverse 未知轴预设 ${axesKey}（可用：${Object.keys(AXIS_PRESETS).join(' / ')}）`);
  const perm = preset.perm ?? IDENTITY_PERM;
  const invPerm = new Array(3);
  const invSign = new Array(3);
  for (let a = 0; a < 3; a++) {
    invPerm[perm[a]] = a;
    invSign[perm[a]] = preset.sign[a];
  }
  return { sign: invSign, perm: invPerm };
}

/** 按预设换向（正向必须与 locationCalib.transformPoint 逐预设等价 —— 测试钉住，防两处漂移） */
export function applyAxisPreset(point, preset) {
  const perm = preset.perm ?? IDENTITY_PERM;
  return perm.map((src, a) => point[src] * preset.sign[a]);
}

const INVERSE_AXES = Object.fromEntries(Object.keys(AXIS_PRESETS).map((k) => [k, axisPresetInverse(k)]));

/** 全景系方向 → 项目系方向（含场景朝向 rotationY） */
export function panoDirToProject(dirPano, o = {}) {
  return transformPoint(dirPano, { axes: PANORAMA_AXES, rotationY: o.rotationY ?? 0 });
}

/** 项目系方向 → 全景系方向（panoDirToProject 的逆） */
export function projectDirToPano(dirProject, o = {}) {
  const rotationY = Number(o.rotationY ?? 0);
  const back = rotationY !== 0 ? mul3(rotY(-rotationY), dirProject) : dirProject;
  return applyAxisPreset(back, INVERSE_AXES[PANORAMA_AXES]);
}

// ---------------------------------------------------------------- 画布 ↔ 全景（起点偏移与行序翻转只在这一对函数里发生一次）
/** u 起点口径取值（不传就是位图/产物口径；不许在调用方各写一份 1-u / +0.5） */
function uOriginOf(o = {}) {
  const raw = o.uOrigin ?? PANOMATH_U_ORIGIN.pano;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`u 起点口径需要有限数（PANOMATH_U_ORIGIN），收到 ${raw}`);
  return n;
}
/** 全景 u 折回 [0,1)（跨接缝由 normalizeCrop / uvCornersToCrop 管，本层只保证落在一圈内；不减 1 以免浮点噪声） */
const wrapU = (u) => {
  const x = u % 1;
  return x < 0 ? x + 1 : x;
};

/**
 * 以 anchor 为锚把 u 挪进 anchor ± 0.5 窗口 = 跨接缝解缠绕（拖框跨过接缝时角点从 0.99 跳到 0.01）。
 * uvCornersToCrop 与面板拖框共用这一份，别处不许再写第二遍 while。
 */
export function unwrapU(u, anchor) {
  const uu = Number(u);
  const aa = Number(anchor);
  if (!Number.isFinite(uu) || !Number.isFinite(aa)) throw new Error(`unwrapU 需要有限 u 与 anchor，收到 ${u} / ${anchor}`);
  let x = uu;
  while (x - aa > 0.5) x -= 1;
  while (x - aa < -0.5) x += 1;
  return x;
}

/**
 * 显示层 uv → 全景 uv（面板拖框取到的 u 是底图列号，进几何前必须过这里）。
 * flipV = 这条来源的像素是不是「底行先」（HDRI 显示轨 = true；位图/canvas 源 = false）；
 * uOrigin = 这条来源的列号与全景 u 的起点偏移（PANOMATH_U_ORIGIN）。默认位图口径。
 */
export function displayUvToPanoUv(u, v, o = {}) {
  const uu = Number(u);
  const vv = Number(v);
  if (!Number.isFinite(uu) || !Number.isFinite(vv)) throw new Error(`displayUvToPanoUv 需要有限 uv，收到 ${u} / ${v}`);
  const flipV = o.flipV ?? PANOMATH_MIRROR_V;
  return [wrapU(uu + uOriginOf(o)), flipV ? 1 - vv : vv];
}
/** 全景 uv → 显示层 uv（displayUvToPanoUv 的逆：起点偏移反号，行序翻转是对合） */
export function panoUvToDisplayUv(u, v, o = {}) {
  const uu = Number(u);
  const vv = Number(v);
  if (!Number.isFinite(uu) || !Number.isFinite(vv)) throw new Error(`panoUvToDisplayUv 需要有限 uv，收到 ${u} / ${v}`);
  const flipV = o.flipV ?? PANOMATH_MIRROR_V;
  return [wrapU(uu - uOriginOf(o)), flipV ? 1 - vv : vv];
}

// ---------------------------------------------------------------- 框选
/**
 * 归一化框选矩形：u 允许跨接缝（u1 < u0 时 u1 += 1），v 必须落在 [0,1]。
 * @param {object} crop { u0, v0, u1, v1 }（pano-u，u 任意起点，v=0 天顶）
 * @returns {{u0,v0,u1,v1,uSpan,vSpan}}
 */
export function normalizeCrop(crop) {
  const u0 = Number(crop?.u0), v0 = Number(crop?.v0), u1 = Number(crop?.u1), v1 = Number(crop?.v1);
  if (![u0, v0, u1, v1].every(Number.isFinite)) {
    throw new Error(`normalizeCrop 需要有限的 u0/v0/u1/v1，收到 ${JSON.stringify(crop)}`);
  }
  if (v0 < 0 || v1 > 1) throw new Error(`normalizeCrop 要求 0<=v0<v1<=1（v=0 天顶、v=1 天底），收到 v0=${v0} v1=${v1}`);
  if (!(v1 > v0)) throw new Error(`normalizeCrop 要求 v1 > v0，收到 v0=${v0} v1=${v1}`);
  let a1 = u1;
  if (a1 < u0) a1 += 1; // 跨接缝
  if (a1 - u0 > 1) throw new Error(`normalizeCrop 的 u 跨度最大 1（整圈），收到 ${(a1 - u0).toFixed(6)}`);
  if (a1 - u0 <= 0) throw new Error(`normalizeCrop 要求 u 跨度 > 0，收到 ${a1 - u0}`);
  return { u0, v0, u1: a1, v1, uSpan: a1 - u0, vSpan: v1 - v0 };
}

/** 视线方向 → 相机位姿（在原点；three 约定：看向 -Z、上 +Y；基向量口径同 panoramaCameraPose） */
function lookPose(viewDir) {
  const z = [-viewDir[0], -viewDir[1], -viewDir[2]];
  // 正对天顶/天底时 up 退化，换一条稳定的参考上向量
  const up = Math.abs(dot3(z, [0, 1, 0])) > 1 - 1e-9 ? [0, 0, -1] : [0, 1, 0];
  const x = unit3(cross3(up, z));
  if (!x) throw new Error(`lookPose 视线退化，收到 ${JSON.stringify(viewDir)}`);
  const y = cross3(z, x);
  // 行主序，列 = 相机局部轴（与 locationCalib.quatToMat3 / panoramaCameraPose 同一口径）
  const basis = [x[0], y[0], z[0], x[1], y[1], z[1], x[2], y[2], z[2]];
  return { position: [0, 0, 0], quaternion: mat3ToQuat(basis) };
}

/**
 * 框选 → 机位（**面板拖框的唯一出口**）。
 * fov 由框的四条边中点方向夹出来（几何真值）；内参一律交 fovToIntrinsics，闸门由它抛。
 * @param {object} crop { u0,v0,u1,v1 }（pano-u）
 * @param {object} [o] { width=1024, height=512, rotationY=0 } —— width/height 是**裁片像素尺寸**
 * @returns {object} { crop, fovXDeg, fovYDeg, aspectRequired, intrinsics, wide, yawDeg, pitchDeg,
 *                      rollDeg, pose, viewDirection, vfovConsistencyDeg, focalMm, poles }
 */
export function cropToCamera(crop, o = {}) {
  const c = normalizeCrop(crop);
  const uMid = (c.u0 + c.u1) / 2;
  const vMid = (c.v0 + c.v1) / 2;
  // 边中点方向 = 该边弧线中点的视线：经线弧（左右边）取 v 中点，纬线弧（上下边）取 u 中点。
  // 两两夹角就是该方向的视场角（精确值）。不许用角点求和取中点 —— 纬线弧的向量平均会把仰角抬高。
  const left = panoramaUvToDirection(c.u0, vMid);
  const right = panoramaUvToDirection(c.u1, vMid);
  const top = panoramaUvToDirection(uMid, c.v0);
  const bottom = panoramaUvToDirection(uMid, c.v1);
  const center = panoramaUvToDirection(uMid, vMid);
  const fovXDeg = angleDeg3(left, right);
  const fovYDeg = angleDeg3(top, bottom);
  if (!Number.isFinite(fovXDeg) || !Number.isFinite(fovYDeg)) throw new Error('cropToCamera 算不出视场角（框退化）');
  if (!(fovYDeg > 0)) throw new Error(`cropToCamera 垂直视场角必须为正，收到 ${fovYDeg / DEG}`);


  const width = Number(o.width ?? 1024);
  const height = Number(o.height ?? 512);
  // 内参只有一份：fov 越界（1<fov<180）与像素下限在这里由 fovToIntrinsics 抛
  const intrinsics = fovToIntrinsics(fovXDeg, width, height);

  const viewDirection = panoDirToProject(center, { rotationY: o.rotationY ?? 0 });
  const yawDeg = Math.atan2(-viewDirection[0], -viewDirection[2]) / DEG;
  const pitchDeg = Math.asin(clamp(viewDirection[1], -1, 1)) / DEG;

  // 正方形像素（fy=fx）下垂直视场角由像素高决定：对不上就是「plate 越裁越糊」的源头
  const aspectRequired = Math.tan(fovXDeg * DEG / 2) / Math.tan(fovYDeg * DEG / 2);
  return {
    crop: c,
    width,
    height,
    fovXDeg,
    fovYDeg,
    aspectRequired,
    intrinsics,
    wide: intrinsics.wide,
    yawDeg,
    pitchDeg,
    rollDeg: 0,
    pose: lookPose(viewDirection),
    viewDirection,
    vfovConsistencyDeg: Math.abs(intrinsics.vfovDeg - fovYDeg),
    focalMm: focalMmFromFov(fovXDeg),
    poles: {
      zenith: c.v0 <= PANOMATH_HORIZON_GATE.poleEps,
      nadir: c.v1 >= 1 - PANOMATH_HORIZON_GATE.poleEps,
    },
  };
}

/**
 * 机位 → 它吃哪块全景像素（**训练/导出的取景反查**）。
 * 逐像素走「针孔射线 → 项目系 → 全景 uv」：映射与轴都不写第二份。
 * @param {object} cam { pose:{quaternion}, intrinsics:{fx,fy,cx,cy}, rotationY? }
 * @param {object} [o] { width, height, step=1, uvOut? } —— 缺省用 cam.width/height
 * @returns {object} { n, uv, uRange, vRange, wrapCrossed, poles, fovXDeg, fovYDeg, width, height }
 */
export function cameraToCrop(cam, o = {}) {
  const intr = cam?.intrinsics;
  const fx = Number(intr?.fx), fy = Number(intr?.fy), cx = Number(intr?.cx), cy = Number(intr?.cy);
  if (!(fx > 0) || !(fy > 0) || !Number.isFinite(cx) || !Number.isFinite(cy)) {
    throw new Error(`cameraToCrop 需要有效内参 fx>0 / fy>0 / cx / cy，收到 ${JSON.stringify(intr)}`);
  }
  const q = cam?.pose?.quaternion;
  if (!Array.isArray(q) || q.length !== 4 || !q.every(Number.isFinite)) {
    throw new Error('cameraToCrop 需要 cam.pose.quaternion = [x,y,z,w]');
  }
  const width = Math.round(Number(o.width ?? cam.width));
  const height = Math.round(Number(o.height ?? cam.height));
  const step = Math.max(1, Math.round(Number(o.step ?? 1)));
  if (!(width >= PANOMATH_FRAME.minPx) || !(height >= PANOMATH_FRAME.minPx)) {
    throw new Error(`cameraToCrop 需要像素宽高 >= ${PANOMATH_FRAME.minPx}，收到 ${o.width ?? cam.width} / ${o.height ?? cam.height}`);
  }
  if (width > PANOMATH_FRAME.maxPx || height > PANOMATH_FRAME.maxPx) {
    throw new Error(`cameraToCrop 像素宽高上限 ${PANOMATH_FRAME.maxPx}，收到 ${width} / ${height}`);
  }
  const basis = quatToMat3(q);
  const rotationY = Number(cam.rotationY ?? 0);
  const uv = o.uvOut instanceof Float64Array ? o.uvOut : null;
  let uMin = Infinity, uMax = -Infinity, vMin = Infinity, vMax = -Infinity;
  let n = 0;
  for (let py = 0; py < height; py += step) {
    for (let px = 0; px < width; px += step) {
      // 像素射线（OpenCV 系：x 右 / y 下 / z 前）→ 项目系走权威预设，再乘相机基向量（列 = 局部轴）
      const rayOpenCv = [(px + 0.5 - cx) / fx, (py + 0.5 - cy) / fy, 1];
      const rayPano = projectDirToPano(mul3(basis, transformPoint(rayOpenCv, { axes: 'opencv->project' })), { rotationY });
      const [u, v] = panoramaDirectionToUv(rayPano);
      if (u < uMin) uMin = u;
      if (u > uMax) uMax = u;
      if (v < vMin) vMin = v;
      if (v > vMax) vMax = v;
      if (uv) {
        uv[2 * n] = u;
        uv[2 * n + 1] = v;
      }
      n++;
    }
  }
  if (!n) throw new Error(`cameraToCrop 一个像素都没采到（step=${step} 大于像素数？）`);
  // 天顶/天底按视锥覆盖判（视锥 = 以中心视线为轴、半角 = 角射线夹角的圆锥）：逐像素判会漏过极点
  const centerElDeg = Math.asin(clamp([-basis[2], -basis[5], -basis[8]][1], -1, 1)) / DEG;
  const halfDiagDeg = Math.atan(Math.hypot(width / (2 * fx), height / (2 * fy))) / DEG;
  // 中心视线（项目系方向 = 相机局部 -Z 轴）：yaw / pitch 口径与 cropToCamera 逐字同一套，
  // 反查机位不许在别处再算一遍。**没有**再过一次轴变换 —— 相机基向量本来就在项目系里。
  const viewDirection = [-basis[2], -basis[5], -basis[8]];
  return {
    n,
    uv,
    uRange: [uMin, uMax],
    vRange: [vMin, vMax],
    viewDirection,
    yawDeg: Math.atan2(-viewDirection[0], -viewDirection[2]) / DEG,
    pitchDeg: Math.asin(clamp(viewDirection[1], -1, 1)) / DEG,
    // u 是环度量：跨度超过半圈只能按「跨接缝」解释（框选语义）
    wrapCrossed: uMax - uMin > 0.5,
    poles: {
      zenith: centerElDeg + halfDiagDeg >= 90 - 1e-9,
      nadir: centerElDeg - halfDiagDeg <= -90 + 1e-9,
    },
    fovXDeg: (2 * Math.atan(width / (2 * fx))) / DEG,
    fovYDeg: (2 * Math.atan(height / (2 * fy))) / DEG,
    width,
    height,
  };
}


/**
 * 中心 uv + 水平视场角 + 像素宽高比 → 框选矩形（面板「按 fov 建框」用）。
 * cropFromFov 是 cropToCamera 的**精确逆**（同一套球面关系，二阶项都不留）：
 *   水平：两条经线在仰角 el 上的夹角 δ 满足 cos δ = cos²el·cos Δ + sin²el → Δ = acos((cos δ − sin²el)/cos²el)
 *   垂直：仰角对 v 线性 → v = vMid ∓ vfov/2（vfov 与 fovToIntrinsics 同式：2·atan(tan(fovX/2)/aspect)）
 * 视锥盖住天顶/天底时，外接框扩到极点那一行 + 整圈；这种框**不能交回 cropToCamera**
 * （整圈框的左右边界同一条经线 → fov 闸门抛）—— 极区机位只能用 cameraToCrop 反查。
 * @param {object} o { u, v, fovXDeg, aspect=1, rotationY=0 }
 * @returns {{u0,v0,u1,v1,uSpan,vSpan}}
 */
export function cropFromFov(o) {
  const u = Number(o.u), v = Number(o.v), aspect = Number(o.aspect ?? 1);
  if (!Number.isFinite(u) || !Number.isFinite(v) || !(aspect > 0)) {
    throw new Error(`cropFromFov 需要有限 u/v 与 aspect>0，收到 u=${o.u} v=${o.v} aspect=${o.aspect}`);
  }
  const fovXDeg = Number(o.fovXDeg);
  if (!Number.isFinite(fovXDeg) || fovXDeg <= 1 || fovXDeg >= 180) {
    throw new Error(`cropFromFov 需要 1<fovXDeg<180，收到 ${o.fovXDeg}`);
  }
  const elDeg = 90 - 180 * v; // 中心仰角（el 对 v 线性）
  const el = elDeg * DEG;
  const delta = fovXDeg * DEG; // 水平全角
  const vfovDeg = (2 * Math.atan(Math.tan(delta / 2) / aspect)) / DEG; // 与 fovToIntrinsics 的 vfovDeg 同式
  const cosEl = Math.cos(el);
  // 经度跨度：仰角越靠近极点，同样的水平夹角要吃掉越多经度（cos²el → 0 时整圈）
  const azSpan = cosEl * cosEl > 1e-12
    ? Math.acos(clamp((Math.cos(delta) - Math.sin(el) * Math.sin(el)) / (cosEl * cosEl), -1, 1))
    : Math.PI;
  const uHalf = azSpan / (2 * TAU); // azSpan 是全角经度跨度
  const vHalf = (vfovDeg / 2) / 180;
  const centerUv = ((u % 1) + 1) % 1;
  const coversZenith = elDeg + vfovDeg / 2 >= 90 - 1e-9;
  const coversNadir = elDeg - vfovDeg / 2 <= -90 + 1e-9;
  const coversPole = coversZenith || coversNadir;
  return normalizeCrop({
    u0: coversPole ? centerUv - 0.5 : centerUv - uHalf,
    v0: coversZenith ? 0 : v - vHalf,
    u1: coversPole ? centerUv + 0.5 : centerUv + uHalf,
    v1: coversNadir ? 1 : v + vHalf,
  });
}



// ---------------------------------------------------------------- 视口框选（在 three 全景画布里拖框）
/**
 * 视线方向（项目系 / OpenGL 轴 —— three 的 Raycaster 交出来的就是它）→ 全景 uv。
 * **这一条不镜像**：视口看到的就是全景本身（从球心往外看），面板画布才是镜像的那份。
 * 与 cropToCamera 的视线口径互为逆 —— 测试拿 cropToCamera 的方向逐方向对表钉住。
 * @param {number[]} dirProject 项目系方向（任意长度，内部归一）
 * @param {object} [o] { rotationY = 0 }
 * @returns {number[]} [u, v]（pano-u，v=0 天顶）
 */
export function viewRayToPanoUv(dirProject, o = {}) {
  const d = unit3(dirProject ?? []);
  if (!d) throw new Error(`viewRayToPanoUv 需要非零方向向量，收到 ${JSON.stringify(dirProject)}`);
  return panoramaDirectionToUv(projectDirToPano(d, { rotationY: o.rotationY ?? 0 }));
}

/** 视口框选的角点跨度闸门（只在此处定义一次） */
export const PANOMATH_VIEW_CROP_GATE = {
  /** u / v 跨度小于这个数 = 退化框（点了一下没拖） */
  minSpan: 1e-6,
};

/**
 * 视口拖框的角点（全景 uv，通常两角）→ 裁片框。
 * 两条如实处理：
 *  · 拖过接缝时角点 u 从 0.99 跳到 0.01 —— 以第一个角点为锚解缠绕（挪进锚 ±0.5 窗口），
 *    不许走 normalizeCrop 的「u1<u0 就 +1」分支（那会把跨接缝框读成反向的大框）。
 *    解完缠绕跨度天然 ≤ 1（锚两侧各半圈），整圈拖框就是跨度 1。
 *  · 拖出天顶/天底（fov 大、拖到画布边）时 v 越出 [0,1] —— 夹到极点并报 polesTouched/clampedV，
 *    交出去后 cropToCamera 会按极点撕开提醒。
 * @param {Array<[number,number]>} corners 全景 uv 角点（≥2）
 * @param {object} [o] 闸门覆盖 { minSpan }
 * @returns {{u0,v0,u1,v1,uSpan,vSpan,uSpanDeg,vSpanDeg,polesTouched:{zenith,nadir},clampedV:boolean}}
 *          u0 落在 [0,1)，u1 = u0+uSpan（跨接缝时 >1，与 normalizeCrop 同一口径）
 */
export function uvCornersToCrop(corners, o = {}) {
  const pts = (corners ?? []).map((c) => [Number(c?.[0]), Number(c?.[1])]);
  if (pts.length < 2 || !pts.every(([u, v]) => Number.isFinite(u) && Number.isFinite(v))) {
    throw new Error(`uvCornersToCrop 需要 ≥2 个有限角点 [u,v]，收到 ${JSON.stringify(corners)}`);
  }
  const gate = { ...PANOMATH_VIEW_CROP_GATE, ...o };
  const anchor = pts[0][0];
  const us = pts.map(([u]) => unwrapU(u, anchor));
  const vs = pts.map(([, v]) => v);
  const uSpan = Math.max(...us) - Math.min(...us);
  const vRawLo = Math.min(...vs);
  const vRawHi = Math.max(...vs);
  const polesTouched = { zenith: vRawLo < 0, nadir: vRawHi > 1 };
  const vLo = clamp(vRawLo, 0, 1);
  const vHi = clamp(vRawHi, 0, 1);
  const vSpan = vHi - vLo;
  if (!(uSpan > gate.minSpan)) throw new Error(`uvCornersToCrop 的 u 跨度退化（${uSpan}）—— 视口里要拖出个框，不是点一下`);
  if (!(vSpan > gate.minSpan)) throw new Error(`uvCornersToCrop 的 v 跨度退化（${vRawHi - vRawLo}，夹极点后 ${vSpan}）—— 框要有点高度`);
  const u0 = ((Math.min(...us) % 1) + 1) % 1;
  return {
    u0,
    v0: vLo,
    u1: u0 + uSpan,
    v1: vHi,
    uSpan,
    vSpan,
    uSpanDeg: uSpan * 360,
    vSpanDeg: vSpan * 180,
    polesTouched,
    clampedV: polesTouched.zenith || polesTouched.nadir,
  };
}

// ---------------------------------------------------------------- 像素地平线
/**
 * 地平线正演：给定机位姿态，某一经线上地平线的仰角（度）。
 * 式子见文件头；pitch=0 且 roll=0 → 恒为 0（全景正中一条水平线）。
 * @param {number} u 全景 u（pano-u）
 * @param {object} o { pitchDeg, rollDeg }
 */
export function horizonElevationDeg(u, { pitchDeg = 0, rollDeg = 0 } = {}) {
  const p = Number(pitchDeg) * DEG;
  const r = Number(rollDeg) * DEG;
  const theta = (1 - Number(u)) * TAU;
  const tanEl = Math.tan(p) * Math.sin(theta) - (Math.sin(r) / (Math.cos(p) * Math.cos(r))) * Math.cos(theta);
  return Math.atan(tanEl) / DEG;
}

/** 地平线正演 → 每一列的地平线行号 v（画标定 overlay / 造合成靶子全景都用它） */
export function horizonRowsFromPose({ width, pitchDeg = 0, rollDeg = 0 }) {
  const w = Math.round(Number(width));
  if (!(w >= PANOMATH_FRAME.minPx)) throw new Error(`horizonRowsFromPose 需要 width >= ${PANOMATH_FRAME.minPx}，收到 ${width}`);
  const rows = new Float64Array(w);
  for (let col = 0; col < w; col++) {
    rows[col] = (90 - horizonElevationDeg((col + 0.5) / w, { pitchDeg, rollDeg })) / 180;
  }
  return rows;
}

/**
 * 像素地平线 → 机位姿态（闭式最小二乘，非近似）。
 * 输入是用户在图上描的采样点（pano-u），内部转成 θ / el 后解
 *   sin el = a·(cos el·sin θ) + b·(cos el·cos θ)   →  pitch = atan a、roll = atan(-b·cos p)
 * @param {Array<{u:number,v:number}>} samples
 * @param {object} [o] { minSamples, minAzimuthSpreadDeg }
 * @returns {object} { ok, pitchDeg, rollDeg, residualDeg, n, azimuthSpreadDeg, reason }
 */
export function horizonToPitchRoll(samples, o = {}) {
  const minSamples = Number(o.minSamples ?? PANOMATH_HORIZON_GATE.minSamples);
  const minSpread = Number(o.minAzimuthSpreadDeg ?? PANOMATH_HORIZON_GATE.minAzimuthSpreadDeg);
  const rows = (Array.isArray(samples) ? samples : []).filter((s) => Number.isFinite(s?.u) && Number.isFinite(s?.v) && s.v >= 0 && s.v <= 1);
  if (rows.length < minSamples) {
    return { ok: false, pitchDeg: null, rollDeg: null, residualDeg: null, n: rows.length, azimuthSpreadDeg: 0, reason: `地平线采样点不足（${rows.length} < ${minSamples}）` };
  }
  const pts = [];
  for (const s of rows) {
    const sinEl = Math.cos(s.v * Math.PI); // el = 90 - 180v → sin el = cos(vπ)
    const cosEl = Math.sin(s.v * Math.PI); // v∈[0,1] → cos el >= 0
    if (cosEl < PANOMATH_HORIZON_GATE.poleEps) continue; // 贴天顶/天底，退化
    pts.push({ theta: (1 - s.u) * TAU, sinEl, cosEl, elDeg: 90 - 180 * s.v });
  }
  if (pts.length < minSamples) {
    return { ok: false, pitchDeg: null, rollDeg: null, residualDeg: null, n: pts.length, azimuthSpreadDeg: 0, reason: `有效采样点不足（贴天顶/天底剔除后剩 ${pts.length}）` };
  }
  // 方位跨度（环上最大两两点角距）：跨度不足时 pitch 与 roll 混在一起不可分
  let spread = 0;
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      let d = Math.abs(pts[i].theta - pts[j].theta) % TAU;
      if (d > Math.PI) d = TAU - d;
      spread = Math.max(spread, d);
    }
  }
  const spreadDeg = spread / DEG;
  let s11 = 0, s12 = 0, s22 = 0, t1 = 0, t2 = 0;
  for (const p of pts) {
    const x = p.cosEl * Math.sin(p.theta);
    const y = p.cosEl * Math.cos(p.theta);
    s11 += x * x; s12 += x * y; s22 += y * y;
    t1 += x * p.sinEl; t2 += y * p.sinEl;
  }
  const det = s11 * s22 - s12 * s12;
  if (!(Math.abs(det) > 1e-12)) {
    return { ok: false, pitchDeg: null, rollDeg: null, residualDeg: null, n: pts.length, azimuthSpreadDeg: spreadDeg, reason: '法方程奇异（采样点全退化在同一方位）' };
  }
  const a = (t1 * s22 - t2 * s12) / det;
  const b = (s11 * t2 - s12 * t1) / det;
  const pitchDeg = Math.atan(a) / DEG;
  let residualDeg = 0;
  for (const p of pts) {
    const elPred = Math.atan(a * Math.sin(p.theta) + b * Math.cos(p.theta)) / DEG;
    residualDeg = Math.max(residualDeg, Math.abs(elPred - p.elDeg));
  }
  if (spreadDeg < minSpread) {
    return { ok: true, pitchDeg, rollDeg: null, residualDeg, n: pts.length, azimuthSpreadDeg: spreadDeg, reason: `方位跨度 ${spreadDeg.toFixed(1)}° < ${minSpread}°，roll 不可辨识（不给猜值）` };
  }
  return {
    ok: true,
    pitchDeg,
    rollDeg: Math.atan(-b * Math.cos(pitchDeg * DEG)) / DEG,
    residualDeg,
    n: pts.length,
    azimuthSpreadDeg: spreadDeg,
    reason: 'ok',
  };
}

// ---------------------------------------------------------------- 尺度 / 深度 / 焦距
/**
 * 解析地面深度（MoGe 深度空洞时的兜底口径）：俯角 φ<0 → 斜距 h/(-sinφ)、水平距 h/(-tanφ)。
 * @param {object} o { cameraHeightM, elevationDeg }（elevationDeg < 0 = 视线在地平线以下）
 * @returns {object} { ok, slantM, horizontalM, reason }
 */
export function groundDepthM({ cameraHeightM, elevationDeg }) {
  const h = Number(cameraHeightM);
  const el = Number(elevationDeg) * DEG;
  if (!Number.isFinite(h) || !(h > 0)) {
    return { ok: false, slantM: Infinity, horizontalM: Infinity, reason: `相机离地高度必须为正（米），收到 ${cameraHeightM}` };
  }
  if (!Number.isFinite(el)) {
    return { ok: false, slantM: Infinity, horizontalM: Infinity, reason: `俯角必须是有限度数，收到 ${elevationDeg}` };
  }
  if (el >= -1e-12) {
    return { ok: false, slantM: Infinity, horizontalM: Infinity, reason: `视线不在地平线以下（elevationDeg 必须 < 0），收到 ${elevationDeg}` };
  }
  return { ok: true, slantM: h / -Math.sin(el), horizontalM: h / -Math.tan(el), reason: 'ok' };
}

/** 水平视场角 → 35mm 等效焦距（毫米）：SHARP 的 focal_length_mm 就吃这个（与像素宽无关） */
export function focalMmFromFov(fovXDeg, sensorWidthMm = PANOMATH_SENSOR_WIDTH_MM) {
  const fov = Number(fovXDeg);
  const sensor = Number(sensorWidthMm);
  if (!Number.isFinite(fov) || fov <= 1 || fov >= 180) throw new Error(`focalMmFromFov 需要 1<fovXDeg<180，收到 ${fovXDeg}`);
  if (!(sensor > 0)) throw new Error(`focalMmFromFov 需要传感器宽 > 0，收到 ${sensorWidthMm}`);
  return sensor / (2 * Math.tan(fov * DEG / 2));
}

/** 35mm 等效焦距（毫米）→ 水平视场角（focalMmFromFov 的逆，往返闭合） */
export function fovFromFocalMm(focalMm, sensorWidthMm = PANOMATH_SENSOR_WIDTH_MM) {
  const f = Number(focalMm);
  const sensor = Number(sensorWidthMm);
  if (!(f > 0) || !(sensor > 0)) throw new Error(`fovFromFocalMm 需要焦距与传感器宽 > 0，收到 ${focalMm} / ${sensorWidthMm}`);
  return (2 * Math.atan(sensor / (2 * f))) / DEG;
}

/**
 * 垂直视场角 → 水平视场角（fovToIntrinsics 里 vfovDeg 那条式的**逆**）。
 * 为什么需要：three 相机的 `fov` 是**垂直**视场角，全景框选出来的是水平视场角，
 * 反查「现机位吃哪块全景」必须先换回水平再交 fovToIntrinsics —— 换算只在这一处。
 */
export function vfovToHfovDeg(vfovDeg, aspect = 1) {
  const vfov = Number(vfovDeg);
  const ar = Number(aspect);
  if (!Number.isFinite(vfov) || vfov <= 1 || vfov >= 180) {
    throw new Error(`vfovToHfovDeg 需要 1<vfovDeg<180，收到 ${vfovDeg}`);
  }
  if (!(ar > 0)) throw new Error(`vfovToHfovDeg 需要 aspect>0，收到 ${aspect}`);
  return (2 * Math.atan(Math.tan((vfov * DEG) / 2) * ar)) / DEG;
}

/**
 * 视线方向 → 相机位姿（cropToCamera 里那个 lookPose 的对外口，口径完全同一个）。
 * UI 反查现机位要用它，不许在 UI 里再写一份「看向 -Z / 上 +Y」的基向量构造。
 */
export function poseFromView(viewDir) {
  return lookPose(viewDir);
}

/**
 * 偏航/俯仰（度）→ 视线方向（cropToCamera 里 yawDeg / pitchDeg 那两行的**逆**）。
 * 口径：yawDeg = atan2(-dx, -dz)、pitchDeg = asin(dy) —— 面板「按地平线定机位」要把
 * 拟合出的 pitch 写回视线方向，换算只许在这一处。
 * roll 不在这里出现：全景框选出来的机位 roll 恒为 0（cropToCamera 的口径）。
 */
export function viewDirFromYawPitch(yawDeg, pitchDeg = 0) {
  const yaw = Number(yawDeg) * DEG;
  const pitch = Number(pitchDeg) * DEG;
  if (!Number.isFinite(yaw) || !Number.isFinite(pitch)) {
    throw new Error(`viewDirFromYawPitch 需要有限的度数，收到 ${yawDeg} / ${pitchDeg}`);
  }
  const cp = Math.cos(pitch);
  return [-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp];
}

/** 地面法线与项目 +Y 的夹角（度）—— MoGe 地面法线 ↔ 像素地平线 pitch 的跨链路对表用 */
export function groundNormalTiltDeg(normal) {
  const n = unit3(normal);
  if (!n) throw new Error(`groundNormalTiltDeg 需要非零 [x,y,z]，收到 ${JSON.stringify(normal)}`);
  return Math.acos(clamp(dot3(n, [0, 1, 0]), -1, 1)) / DEG;
}

// ---------------------------------------------------------------- 底图像素判上下（flipV 该不该置位）
/** panoSuggestFlipV 的判据（阈值只在此处定义一次） */
export const PANOMATH_FLIP_SUGGEST = {
  /** 上 / 下各取这么多行高来比（取边缘带：天空与地面各占一端，中间带是主体，会稀释判据） */
  stripRatio: 0.25,
  /** 行数太少不判（缩略图级别没有统计意义） */
  minRows: 8,
  /** 列采样上限（4K 图不逐列扫，判据是统计量，512 列足够稳） */
  maxCols: 512,
  /** 三条分合成后 |score| 小于这个数 → 判不出，返回 null（不猜，交用户勾） */
  minMargin: 0.15,
  /** 三条分各自的量级归一（字节单位）：蓝-红 40 字节、亮度 60 字节、竖向纹理能量 25 字节 */
  blueScale: 40,
  lumaScale: 60,
  energyScale: 25,
};

/**
 * 底图像素判「这条来源的第 0 行是天顶还是天底」→ 面板的 flipV 该不该置位。
 *
 * 判据（三条，都是「天空侧更蓝、更亮、更平」这一条物理事实的三面）：
 *  · 蓝-红：天空（含云）偏蓝，地面/水面通常偏暖；
 *  · 亮度：天空是画面里最亮的一大片；
 *  · 竖向纹理能量：天空平滑，地面碎（植被/纹理/边缘多）。
 * score = (上−下)蓝-红/blueScale + (上−下)亮度/lumaScale + (下−上)纹理能量/energyScale；
 * score>0 = 上面是天空 → 顶行先 → flipV=false；score<0 → flipV=true；|score| 不足 → null（判不出）。
 * 这不是精确判据，是**带出处的读数**：返回体把三条分都交出来，面板如实写进报告，判不出就明说。
 *
 * @param {object} o { data, width, height, channels=4, ...阈值覆盖 }
 *                   data = 8bit 像素数组（Uint8Array / Uint8ClampedArray，行主序，channels=3/4）
 * @returns {{flipV:boolean|null, score:number, blue:number, bright:number, smooth:number,
 *            top:{br,lum,energy}, bottom:{br,lum,energy}, reason:string}}
 */
export function panoSuggestFlipV(o = {}) {
  const data = o.data;
  const w = Number(o.width);
  const h = Number(o.height);
  if (!(w > 0) || !(h > 0) || !(data?.length >= w * h * 3)) {
    throw new Error(`panoSuggestFlipV 需要 {data,width,height}（8bit 行主序像素，data 长度 ≥ width*height*3），收到 ${w}×${h}`);
  }
  if (!(data instanceof Uint8Array) && !(data instanceof Uint8ClampedArray)) {
    throw new Error(`panoSuggestFlipV 只吃 8bit 像素数组（Uint8Array / Uint8ClampedArray），收到 ${data?.constructor?.name ?? data}`);
  }
  const cfg = { ...PANOMATH_FLIP_SUGGEST, ...o };
  if (h < cfg.minRows) {
    return { flipV: null, score: 0, blue: 0, bright: 0, smooth: 0, top: null, bottom: null, reason: `行数 ${h} < ${cfg.minRows}，样本太少判不出` };
  }
  const ch = Number(o.channels ?? 4) === 3 ? 3 : 4;
  const stride = Math.max(1, Math.round(w / cfg.maxCols));
  const stat = (y0, y1) => {
    let br = 0;
    let lum = 0;
    let energy = 0;
    let n = 0;
    for (let y = y0; y < y1; y++) {
      let prev = null;
      for (let x = 0; x < w; x += stride) {
        const off = (y * w + x) * ch;
        const l = 0.2126 * data[off] + 0.7152 * data[off + 1] + 0.0722 * data[off + 2];
        br += data[off + 2] - data[off];
        lum += l;
        if (prev !== null) energy += Math.abs(l - prev);
        prev = l;
        n++;
      }
    }
    return { br: br / n, lum: lum / n, energy: energy / n };
  };
  const rows = Math.max(1, Math.floor(h * cfg.stripRatio));
  const top = stat(0, rows);
  const bottom = stat(h - rows, h);
  const blue = (top.br - bottom.br) / cfg.blueScale;
  const bright = (top.lum - bottom.lum) / cfg.lumaScale;
  const smooth = (bottom.energy - top.energy) / cfg.energyScale;
  const score = blue + bright + smooth;
  const base = { score, blue, bright, smooth, top, bottom };
  if (Math.abs(score) < cfg.minMargin) {
    return { ...base, flipV: null, reason: `上下两侧色调/亮度/平滑度接近（合成分 ${score.toFixed(3)}），判不出上下 —— 需要时手动勾「上下翻转」` };
  }
  const sky = score < 0 ? bottom : top;
  const ground = score < 0 ? top : bottom;
  return {
    ...base,
    flipV: score < 0,
    reason:
      `${score < 0 ? '下' : '上'}面更像天空（蓝-红 ${sky.br.toFixed(1)} vs ${ground.br.toFixed(1)}、` +
      `亮度 ${sky.lum.toFixed(1)} vs ${ground.lum.toFixed(1)}、纹理能量 ${sky.energy.toFixed(1)} vs ${ground.energy.toFixed(1)}）` +
      `→ 第 0 行是${score < 0 ? '天底（要翻）' : '天顶（不翻）'}`,
  };
}




