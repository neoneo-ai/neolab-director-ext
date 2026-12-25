/**
 * locationCalib —— 场地（splat）标定的**唯一坐标 / 内参 / 尺度入口**
 *
 * 为什么必须只有一份：splat 产物坐标系来自 COLMAP/OpenCV 约定
 * （X 右 / Y 下 / Z 前，米制尺度未知），本项目是 three 的 Y-up 系。
 * 换算一旦散落在面板、装填层、导出层三处，就会长出「地面朝天花板」这类
 * 肉眼可见、来源极难定位的事故。本层是纯函数（不 import three、不碰 DOM），
 * 装填层 / 面板 / CLI / 闸门一律调它，数值由 tests/locationKit.node.test.mjs 锁死。
 *
 * 三条口径写在这里，不在别处重复：
 *  1. 轴换算：project = [x, -y, -z] * scale + offset
 *     OpenCV X 右 → 项目 X 右；OpenCV Y 下 → 项目 -Y（下）；OpenCV Z 前 → 项目 -Z（three 相机看向 -Z）
 *  2. 相机位姿：position = F·C·scale + offset，quaternion = quat(F·Rᵀ·F)，F = diag(1,-1,-1)
 *     （R 是 COLMAP 的 world→camera；左右两个 F 把「OpenCV 的 Y 下 / Z 前」换回「three 的 Y 上 / Z 后」）
 *  3. 内参：fx = width / (2·tan(hfov/2))；广角（>100°）必须带畸变模型标记，训练器只认针孔
 *
 * 尺度锚定三档（无锚 = 闸门拒收，禁止 scale=1 静默落地）：
 *  cameraHeight  相机离地高度（米）÷ 场景里相机离地高度（场景单位）—— 全景自采最稳
 *  metricDepth   度量深度先验与重建深度的最小二乘比值（协议 B 默认）
 *  knownObject   已知真实尺寸物体的高度（门框 / 桌面）
 */

import { MAX_PLY_BYTES, MAX_SPLAT_COUNT } from './splatKit.js';

/**
 * 轴符号 / 置换表（唯一权威表；面板只许在预设档里选，不许自乘矩阵）。
 *
 * 换算式：project[i] = source[perm[i]] * sign[i]（perm 缺省 [0,1,2] = 纯符号换算）。
 *  · 透视产物（COLMAP / OpenCV / MoGe 透视推理）与项目系只差符号 → perm 缺省；
 *  · 全景产物（MoGe 全景推理，Z-up）与项目系差一次轴**置换** → 必须带 perm，
 *    用纯符号预设硬吃全景点云的结果就是「地平线竖起来」。
 * 每个预设都必须是**右手系到右手系**（det = +1，禁止镜像）：
 *  'mogePano->project' 的 perm 置换贡献 det=-1、sign 乘积 -1，合计 det=+1 ✓
 */
export const AXIS_PRESETS = {
  'opencv->project': { sign: [1, -1, -1], label: 'OpenCV（Y下 / Z前）→ 项目（Y-up）' },
  identity: { sign: [1, 1, 1], label: '同轴（已换算过的资产）' },
  'flip-y': { sign: [1, -1, 1], label: '仅翻 Y（Z-up 资产）' },
  'mogePano->project': { sign: [1, 1, -1], perm: [0, 2, 1], label: 'MoGe 全景（Z-up）→ 项目（Y-up）' },
};

/** 轴置换缺省（纯符号换算） */
const IDENTITY_PERM = [0, 1, 2];

/** 轴符号矩阵 F = diag(1,-1,-1)（相机位姿口径用，行主序） */
const F = [1, 0, 0, 0, -1, 0, 0, 0, -1];

const DEG = Math.PI / 180;

export const isVec3 = (v) =>
  Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n));

/** 行主序 3×3 乘向量 */
export function mul3(m, v) {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}

/** 行主序 3×3 转置 */
export function transpose3(m) {
  return [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]];
}

/** 行主序 3×3 相乘 */
export function mul33(a, b) {
  const out = new Array(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      out[r * 3 + c] = a[r * 3] * b[c] + a[r * 3 + 1] * b[3 + c] + a[r * 3 + 2] * b[6 + c];
    }
  }
  return out;
}

/** 行主序 3×3 → 单位四元数 [x,y,z,w]（Shepperd 法，按对角线最大者分支，数值稳） */
export function mat3ToQuat(m) {
  const tr = m[0] + m[4] + m[8];
  let x = 0, y = 0, z = 0, w = 0;
  if (tr > 0) {
    const s = Math.sqrt(tr + 1) * 2;
    w = 0.25 * s;
    x = (m[7] - m[5]) / s;
    y = (m[2] - m[6]) / s;
    z = (m[3] - m[1]) / s;
  } else if (m[0] > m[4] && m[0] > m[8]) {
    const s = Math.sqrt(1 + m[0] - m[4] - m[8]) * 2;
    w = (m[7] - m[5]) / s;
    x = 0.25 * s;
    y = (m[1] + m[3]) / s;
    z = (m[2] + m[6]) / s;
  } else if (m[4] > m[8]) {
    const s = Math.sqrt(1 + m[4] - m[0] - m[8]) * 2;
    w = (m[2] - m[6]) / s;
    x = (m[1] + m[3]) / s;
    y = 0.25 * s;
    z = (m[5] + m[7]) / s;
  } else {
    const s = Math.sqrt(1 + m[8] - m[0] - m[4]) * 2;
    w = (m[3] - m[1]) / s;
    x = (m[2] + m[6]) / s;
    y = (m[5] + m[7]) / s;
    z = 0.25 * s;
  }
  const n = Math.hypot(x, y, z, w) || 1;
  return [x / n, y / n, z / n, w / n];
}

/** 单位四元数 [x,y,z,w] → 行主序 3×3 */
export function quatToMat3(q) {
  const [x, y, z, w] = q;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}


/** 绕 Y 旋转矩阵（行主序，右手系） */
function yawMat3(rad) {
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  return [c, 0, s, 0, 1, 0, -s, 0, c];
}

/**
 * 源系点 → 项目系点（轴预设见 AXIS_PRESETS：符号 + 可选置换）。
 * @param {number[]} point [x,y,z]（源系）
 * @param {object} [o] { axes='opencv->project', scale=1, rotationY=0, offset=[0,0,0] }
 * @returns {number[]} 项目系 [x,y,z]
 */
export function transformPoint(point, o = {}) {
  if (!isVec3(point)) throw new Error(`transformPoint 需要 [x,y,z]，收到 ${JSON.stringify(point)}`);
  const preset = AXIS_PRESETS[o.axes ?? 'opencv->project'];
  if (!preset) throw new Error(`未知轴预设 ${o.axes}（可用：${Object.keys(AXIS_PRESETS).join(' / ')}）`);
  const scale = Number.isFinite(o.scale) ? o.scale : 1;
  const perm = preset.perm ?? IDENTITY_PERM;
  let p = perm.map((src, a) => point[src] * preset.sign[a] * scale);
  if (Number.isFinite(o.rotationY) && o.rotationY !== 0) p = mul3(yawMat3(o.rotationY), p);
  const off = isVec3(o.offset) ? o.offset : [0, 0, 0];
  return [p[0] + off[0], p[1] + off[1], p[2] + off[2]];
}

/**
 * COLMAP/OpenCV 相机位姿 → 项目系相机位姿。
 *
 * demo 用的是 q = quat(Rᵀ·F)（少左边那个 F），等价于绕视线轴多一次 180° 翻滚，
 * 它靠渲染侧方位角 +90° 补偿回来（splatsToEquirect 的 flipX 注释）。
 * 本层是**带测试锁定的权威口径**（position = F·C·scale，quat = quat(F·Rᵀ·F)），
 * 场地资产一律由本层生成，不与 demo 混用两套姿态。
 * @param {object} o { R: number[9] world→camera 行主序, C: number[3] 相机光心（OpenCV 系） }
 * @param {object} [cal] { axes, scale, offset }
 * @returns {{position:number[], quaternion:number[], viewDir:number[], upDir:number[], rightDir:number[]}}
 */
export function cameraPoseFromOpenCV(o, cal = {}) {
  if (!Array.isArray(o?.R) || o.R.length !== 9 || !o.R.every((n) => Number.isFinite(n))) {
    throw new Error('cameraPoseFromOpenCV 需要 9 元 R（行主序 3×3）');
  }
  if (!isVec3(o.C)) throw new Error('cameraPoseFromOpenCV 需要 C=[x,y,z]');
  const preset = AXIS_PRESETS[cal.axes ?? 'opencv->project'];
  if (!preset) throw new Error(`未知轴预设 ${cal.axes}`);
  if (preset.perm) {
    throw new Error(`cameraPoseFromOpenCV 只吃纯符号预设（透视产物）；带置换的「${cal.axes}」是全景轴，全景相机位姿请用 panoramaCameraPose`);
  }
  const scale = Number.isFinite(cal.scale) ? cal.scale : 1;
  const off = isVec3(cal.offset) ? cal.offset : [0, 0, 0];
  const yaw = Number.isFinite(cal.rotationY) && cal.rotationY !== 0 ? yawMat3(cal.rotationY) : null;

  // 位置：轴符号 → 缩放 →（整体偏航）→ 偏移，与 transformPoint 同一套口径
  let position = o.C.map((v, a) => v * preset.sign[a] * scale);
  if (yaw) position = mul3(yaw, position);
  position = [position[0] + off[0], position[1] + off[1], position[2] + off[2]];

  // 姿态：M = (Yaw?)·F·Rᵀ·F，列 = 相机局部 X/Y/Z 轴在世界的朝向
  let m = mul33(mul33(F, transpose3(o.R)), F);
  if (yaw) m = mul33(yaw, m);
  const quaternion = mat3ToQuat(m);
  const basis = quatToMat3(quaternion);
  return {
    position,
    quaternion,
    rightDir: [basis[0], basis[3], basis[6]],
    upDir: [basis[1], basis[4], basis[7]],
    viewDir: [-basis[2], -basis[5], -basis[8]], // three 相机看向局部 -Z
  };
}

/**
 * 全景相机位姿 → 项目系位姿（单张全景的唯一合法位姿来源）。
 *
 * 为什么不走 cameraPoseFromOpenCV：单张全景**没有基线、没有三角化**，相机光心没有可解的
 * 平移量 —— 它就在原点。位姿里唯一自由量是「全景的 0° 方向摆到项目系的哪个方位」，
 * 即面板的 rotationY（与 buildCalibration.rotationY 同一口径）。
 * 姿态基准取项目系缺省：X 右 / Y 上 / 视线 -Z（three 相机看向局部 -Z）。
 * @param {object} [o] { rotationY=0, position=[0,0,0] }
 * @returns {{position:number[], quaternion:number[], viewDir:number[], upDir:number[], rightDir:number[]}}
 */
export function panoramaCameraPose(o = {}) {
  const yaw = Number.isFinite(o.rotationY) && o.rotationY !== 0 ? yawMat3(o.rotationY) : [1, 0, 0, 0, 1, 0, 0, 0, 1];
  const pos = isVec3(o.position) ? [...o.position] : [0, 0, 0];
  const quaternion = mat3ToQuat(yaw);
  const basis = quatToMat3(quaternion);
  return {
    position: pos,
    quaternion,
    rightDir: [basis[0], basis[3], basis[6]],
    upDir: [basis[1], basis[4], basis[7]],
    viewDir: [-basis[2], -basis[5], -basis[8]],
  };
}

/** 视线方向 → 目标点（面板「对准某处」与 e2e 取景断言共用） */
export function lookTarget(position, viewDir, distance = 3) {
  if (!isVec3(position) || !isVec3(viewDir)) throw new Error('lookTarget 需要 position 与 viewDir');
  const len = Math.hypot(viewDir[0], viewDir[1], viewDir[2]) || 1;
  return [
    position[0] + (viewDir[0] / len) * distance,
    position[1] + (viewDir[1] / len) * distance,
    position[2] + (viewDir[2] / len) * distance,
  ];
}

/**
 * 视场角 → 针孔内参（项目只有 fov 一个数，训练 / SfM 要 fx/fy/cx/cy —— 唯一换算处）。
 * @param {number} fovDeg 水平视场角（度）
 * @param {number} width 像素宽
 * @param {number} [height] 像素高（默认 = width）
 * @param {object} [o] { model='pinhole'|'fisheye' }
 * @returns {object} { model, fx, fy, cx, cy, hfovDeg, vfovDeg, aspect, wide }
 */
export function fovToIntrinsics(fovDeg, width, height = null, o = {}) {
  const fov = Number(fovDeg);
  if (!Number.isFinite(fov) || fov <= 1 || fov >= 180) {
    throw new Error(`fovToIntrinsics 需要 1<fovDeg<180 的度数，收到 ${fovDeg}`);
  }
  const w = Number(width);
  if (!Number.isFinite(w) || w < 8) throw new Error(`fovToIntrinsics 需要像素宽 >= 8，收到 ${width}`);
  const h = Number.isFinite(height) ? Number(height) : w;
  if (h < 8) throw new Error(`fovToIntrinsics 需要像素高 >= 8，收到 ${height}`);
  const model = o.model === 'fisheye' ? 'fisheye' : (o.model === 'pinhole' || !o.model) ? 'pinhole' : null;
  if (!model) throw new Error(`fovToIntrinsics 畸变模型只认 pinhole / fisheye，收到 ${o.model}`);

  const half = (fov / 2) * DEG;
  // 针孔走 tan 投影、鱼眼走等距 θ 投影 —— 同一个 fov 数值差出 1.1 倍焦距，不能混
  const fx = model === 'pinhole' ? w / (2 * Math.tan(half)) : w / (2 * half);
  return {
    model,
    fx,
    fy: fx, // 正方形像素（全景切片与相机面板口径一致）
    cx: w / 2,
    cy: h / 2,
    hfovDeg: fov,
    vfovDeg: (2 * Math.atan((h / 2) / fx)) / DEG,
    aspect: w / h,
    wide: fov > 100, // >100° 无畸变元数据 = 训练器按针孔硬吃，几何会弯
  };
}

/** 焦距 → 水平视场角（fovToIntrinsics 的逆，面板回填用；鱼眼是等距投影，hfov = w/fx） */
export function focalToHfov(fx, width, model = 'pinhole') {
  const f = Number(fx);
  const w = Number(width);
  if (!(f > 0) || !(w > 0)) throw new Error(`focalToHfov 需要 fx>0 与 width>0，收到 ${fx} / ${width}`);
  return model === 'fisheye' ? (w / f) / DEG : (2 * Math.atan(w / (2 * f))) / DEG;
}

/**
 * 相邻视角重叠率（协议 B 排布依据）：
 *  两相机相距 baseline、看深度 depth 的平面，单帧覆盖 = 2·depth·tan(hfov/2)，重叠 = (覆盖 - baseline)/覆盖
 * @returns {number} 0..1
 */
export function overlapFor(baselineM, fovDeg, depthM) {
  const b = Number(baselineM);
  const depth = Number(depthM);
  const fov = Number(fovDeg);
  if (!(b >= 0) || !(depth > 0) || !Number.isFinite(fov) || fov <= 1 || fov >= 180) {
    throw new Error(`overlapFor 参数非法：baseline=${baselineM} fov=${fovDeg} depth=${depthM}`);
  }
  const cover = 2 * depth * Math.tan((fov / 2) * DEG);
  return Math.max(0, Math.min(1, (cover - b) / cover));
}

/**
 * 三角化深度噪声（毫米）：δz = z² · δp / (fx · B)
 *  —— 基线短 1 倍噪声翻 1 倍；深度远 1 倍噪声翻 4 倍（协议 B 定基线的物理依据）
 * @param {object} o { fovDeg, width, baselineM, depthM, pixelErrorPx=0.5, model }
 * @returns {number} 毫米
 */
export function depthNoiseMm(o) {
  const intr = fovToIntrinsics(o.fovDeg, o.width, o.width, { model: o.model });
  const B = Number(o.baselineM);
  const z = Number(o.depthM);
  const dp = Number.isFinite(o.pixelErrorPx) ? o.pixelErrorPx : 0.5;
  if (!(B > 0) || !(z > 0)) {
    throw new Error(`depthNoiseMm 需要 baselineM>0 与 depthM>0，收到 ${o.baselineM} / ${o.depthM}`);
  }
  return ((z * z * dp) / (intr.fx * B)) * 1000;
}


/** 相机阵列留下的**未观测体积**（阵列轴线段中点 + 半长；主体压进去就是穿帮） */
export function arrayCavity(o) {
  const start = o.start;
  const end = o.end;
  if (!isVec3(start) || !isVec3(end)) throw new Error('arrayCavity 需要 start / end 为 [x,y,z]');
  return {
    center: [(start[0] + end[0]) / 2, (start[1] + end[1]) / 2, (start[2] + end[2]) / 2],
    radius: Math.hypot(end[0] - start[0], end[2] - start[2]) / 2,
  };
}

/** 点到阵列轴线段（XZ 平面）的距离 */
function distanceToSegmentXZ(p, start, end) {
  const vx = end[0] - start[0];
  const vz = end[2] - start[2];
  const len2 = vx * vx + vz * vz;
  let t = 0;
  if (len2 > 1e-12) {
    t = ((p[0] - start[0]) * vx + (p[2] - start[2]) * vz) / len2;
    t = Math.max(0, Math.min(1, t));
  }
  return Math.hypot(p[0] - (start[0] + t * vx), p[2] - (start[2] + t * vz));
}

/**
 * 主体必须在**未观测体积**之外（协议 B 硬约束）：
 *  阵列正上方是「相机自己站过的地方」，那里没有任何观测，主体放进去必然穿帮。
 * @param {object} o { position, start, end, margin=0.15 米 }
 * @returns {object} { ok, distance, required, reason }
 */
export function subjectOutsideCavity(o) {
  const { position, start, end } = o;
  if (!isVec3(position) || !isVec3(start) || !isVec3(end)) {
    throw new Error('subjectOutsideCavity 需要 position / start / end 为 [x,y,z]');
  }
  const cavity = arrayCavity({ start, end });
  const distance = distanceToSegmentXZ(position, start, end);
  const margin = Number.isFinite(o.margin) ? o.margin : 0.15;
  const required = cavity.radius + margin;
  return {
    ok: distance >= required,
    distance,
    required,
    reason: distance >= required
      ? 'ok'
      : `主体距阵列轴线 ${distance.toFixed(2)}m < 空洞半径 ${cavity.radius.toFixed(2)}m + 余量 ${margin}m（相机走过的体积里没有观测）`,
  };
}

/** 由阵列长度导出的推轨上限（dolly 与阵列长度绑定，方案 A5 口径） */
export function dollyMaxM(o) {
  const start = o.start;
  const end = o.end;
  if (!isVec3(start) || !isVec3(end)) throw new Error('dollyMaxM 需要 start / end 为 [x,y,z]');
  const ratio = Number.isFinite(o.ratio) ? o.ratio : 0.5;
  return Math.hypot(end[0] - start[0], end[2] - start[2]) * ratio;
}

/** 尺度锚闸门阈值（写死，闸门与面板共用同一份） */
export const CALIB_GATE = {
  residualReject: 0.02, // 地面残差 / 场景对角线 >2% 拒收
  residualWarn: 0.01,
  groundMinInlierRatio: 0.05,
  sanitizeRejectRatio: 0.2, // 净化丢弃 >20% = 训练产物本身坏了
  wideFovDeg: 100, // 超过就得有畸变模型
  scaleWarnPct: 5, // 锚定后复核偏差提示（人体身高法）
};

/**
 * 标定记录（写进场景文件 location.calibration 的形状，字段口径在此收口）。
 * @param {object} o { axes, scale, anchor, view:{position,quaternion,viewDir,target}, ground, capture, source }
 * @returns {object} calibration 记录（纯数据，可 JSON 序列化）
 */
export function buildCalibration(o = {}) {
  const view = o.view && isVec3(o.view.position) ? o.view : null;
  return {
    axes: AXIS_PRESETS[o.axes] ? o.axes : 'opencv->project',
    scale: Number.isFinite(o.scale) ? o.scale : 1,
    anchor: o.anchor ?? null, // cameraHeight | metricDepth | knownObject | null
    anchorDetail: o.anchorDetail ?? null,
    rotationY: Number.isFinite(o.rotationY) ? o.rotationY : 0,
    offset: isVec3(o.offset) ? o.offset : [0, 0, 0],
    ground: o.ground
      ? { y: o.ground.y, normal: o.ground.normal, residualRatio: o.ground.residualRatio, inlierRatio: o.ground.inlierRatio }
      : null,
    view: view
      ? { position: view.position, quaternion: view.quaternion, viewDir: view.viewDir, target: isVec3(view.target) ? view.target : null }
      : null,
    capture: o.capture ?? null, // { panos, baselineM, fovs:[{fovDeg, model}], start, end, dollyMaxM }
    source: o.source ?? null, // { file, bytes, splats, sanitizeRatio, origin }
  };
}

/**
 * 标定闸门（返回硬伤 / 提醒两组，闸门与面板都读这个结果，不在别处复制阈值）。
 * @param {object} cal buildCalibration 的产物
 * @returns {{ok:boolean, hard:string[], warn:string[]}}
 */
export function validateCalibration(cal) {
  const hard = [];
  const warn = [];
  const c = cal || {};


  if (!AXIS_PRESETS[c.axes]) hard.push(`轴预设未知：${c.axes}`);
  if (c.axes === 'identity') warn.push('轴预设为 identity（同轴）：若资产来自 COLMAP/OpenCV，地面会朝天花板');
  if (!Number.isFinite(c.scale) || c.scale <= 0) hard.push(`scale 非法：${c.scale}（禁止 1:1 静默落地）`);
  if (!c.anchor) hard.push('缺尺度锚（cameraHeight / metricDepth / knownObject 三选一）');

  const g = c.ground;
  if (!g) hard.push('缺地面拟合');
  else {
    if (!(g.inlierRatio >= CALIB_GATE.groundMinInlierRatio)) hard.push(`地面内点率 ${(g.inlierRatio * 100).toFixed(2)}% 过低`);
    if (Number.isFinite(g.residualRatio) && g.residualRatio > CALIB_GATE.residualReject) {
      hard.push(`地面残差 ${(g.residualRatio * 100).toFixed(2)}% > ${(CALIB_GATE.residualReject * 100).toFixed(0)}%（重建与地面不自洽）`);
    } else if (Number.isFinite(g.residualRatio) && g.residualRatio > CALIB_GATE.residualWarn) {
      warn.push(`地面残差 ${(g.residualRatio * 100).toFixed(2)}% 偏高（建议重采或加大基线）`);
    }
  }

  const src = c.source || {};
  if (Number.isFinite(src.bytes) && src.bytes > MAX_PLY_BYTES) hard.push(`PLY ${(src.bytes / 1048576).toFixed(1)}MB 超上限`);
  if (Number.isFinite(src.splats) && src.splats > MAX_SPLAT_COUNT) hard.push(`高斯数 ${src.splats} 超上限`);
  if (Number.isFinite(src.sanitizeRatio) && src.sanitizeRatio > CALIB_GATE.sanitizeRejectRatio) {
    hard.push(`净化丢弃 ${(src.sanitizeRatio * 100).toFixed(1)}% > ${(CALIB_GATE.sanitizeRejectRatio * 100).toFixed(0)}%`);
  }
  if (!src.file) warn.push('source.file 缺失：场地资产只存引用，没有引用就加载不到');

  const cap = c.capture;
  if (cap && Array.isArray(cap.fovs)) {
    for (const f of cap.fovs) {
      const fovDeg = Number(f?.fovDeg);
      if (Number.isFinite(fovDeg) && fovDeg > CALIB_GATE.wideFovDeg && f.model !== 'fisheye') {
        hard.push(`${fovDeg}° 广角缺畸变模型（训练器按针孔硬吃，几何会弯）`);
      }
    }
  } else {
    warn.push('缺采集元数据（capture.fovs）：广角畸变口径无法校验');
  }
  if (cap && isVec3(cap.start) && isVec3(cap.end) && Array.isArray(cap.subject)) {
    const cav = subjectOutsideCavity({ position: cap.subject, start: cap.start, end: cap.end });
    if (!cav.ok) hard.push(cav.reason);
  }

  return { ok: hard.length === 0, hard, warn };
}
/** 协议 B 默认排布（3 台全景直线阵列，R1 训练侧用）：常量写死，面板与 CLI 同一份 */
export const PROTOCOL_B = {
  name: '协议B · 三机全景直线阵列',
  panos: 3,
  baselineMinM: 0.5,
  baselineMaxM: 0.75,
  heightToleranceM: 0.03,
  trainFovDeg: 90, // 切片主力（针孔、畸变可忽略）
  sfmFovDeg: [45, 60], // 三角化精度档
  coverageFovDeg: 110, // 覆盖档，必须带畸变模型
  pixelErrorPx: 0.5,
  overlapTarget: 0.8,
};

/**
 * 拍摄计划表（R1 采集页直接渲染这张表，不许各自算）。
 *  每个 fov 两档基线：噪声达标要 baseline >= minBaseline；重叠达标要 baseline <= maxBaseline；
 *  两端不交 = 该 fov 在此深度采不出精度，feasible:false（110° 靠大基线救回来就是这个数）
 * @param {object} o { depthM, width, targetNoiseMm, overlapTarget=0.8, pixelErrorPx=0.5, fovDegs=[45,60,90,110] }
 * @returns {object[]} [{ fovDeg, fx, minBaselineM, maxBaselineM, baselineM, feasible, noiseMm, overlap, framesFor360, wide }]
 */
export function capturePlan(o) {
  const depth = Number(o.depthM);
  const width = Number(o.width);
  const target = Number(o.targetNoiseMm);
  if (!(depth > 0)) throw new Error(`capturePlan 需要 depthM>0，收到 ${o.depthM}`);
  if (!(width >= 8)) throw new Error(`capturePlan 需要 width>=8，收到 ${o.width}`);
  if (!(target > 0)) throw new Error(`capturePlan 需要 targetNoiseMm>0，收到 ${o.targetNoiseMm}`);
  const overlapTarget = Number.isFinite(o.overlapTarget) ? o.overlapTarget : PROTOCOL_B.overlapTarget;
  const pixelErrorPx = Number.isFinite(o.pixelErrorPx) ? o.pixelErrorPx : PROTOCOL_B.pixelErrorPx;
  const fovDegs = Array.isArray(o.fovDegs) && o.fovDegs.length ? o.fovDegs : [45, 60, 90, 110];

  return fovDegs.map((fovDeg) => {
    const intr = fovToIntrinsics(fovDeg, width);
    const cover = 2 * depth * Math.tan((fovDeg / 2) * DEG);
    const minBaselineM = (depth * depth * pixelErrorPx * 1000) / (intr.fx * target); // 噪声达标下限
    const maxBaselineM = (1 - overlapTarget) * cover; // 重叠达标上限
    const feasible = minBaselineM <= maxBaselineM;
    const baselineM = feasible ? Math.min(minBaselineM * 1.25, maxBaselineM * 0.9) : maxBaselineM;
    return {
      fovDeg,
      fx: intr.fx,
      minBaselineM,
      maxBaselineM,
      baselineM,
      feasible,
      noiseMm: depthNoiseMm({ fovDeg, width, baselineM, depthM: depth, pixelErrorPx }),
      overlap: overlapFor(baselineM, fovDeg, depth),
      framesFor360: Math.ceil(360 / (fovDeg * overlapTarget)),
      wide: intr.wide,
    };
  });
}

/**
 * 尺度锚 1：相机离地高度（米）÷ 场景里相机离地高度（场景单位）。
 * 单张全景最稳的一条 —— 相机高度是卷尺量出来的，不依赖任何模型，也不需要第二个视点。
 * @param {object} o { cameraYUnits, cameraHeightMeters }
 * @returns {object} { ok, scale, anchor, reason }
 */
export function scaleFromCameraHeight(o) {
  const units = Number(o.cameraYUnits);
  const meters = Number(o.cameraHeightMeters);
  if (!(units > 0)) return { ok: false, scale: 1, reason: `相机离地高度（场景单位）必须为正，收到 ${o.cameraYUnits}` };
  if (!(meters > 0)) return { ok: false, scale: 1, reason: `相机离地高度（米）必须为正，收到 ${o.cameraHeightMeters}` };
  return { ok: true, scale: meters / units, anchor: 'cameraHeight', reason: 'ok' };
}

/**
 * 尺度锚 2：度量深度先验与重建深度的最小二乘比值（过原点）。
 * scale = Σ(metric·recon) / Σ(recon²)；residualRatio = 最大相对残差。
 * @param {object[]} pairs [{ recon, metric }]
 * @returns {object} { ok, scale, residualRatio, n, anchor, reason }
 */
export function fitScaleByMetricDepth(pairs) {
  const rows = (Array.isArray(pairs) ? pairs : [])
    .map((p) => ({ recon: Number(p?.recon), metric: Number(p?.metric) }))
    .filter((p) => p.recon > 0 && p.metric > 0);
  if (rows.length < 3) {
    return { ok: false, scale: 1, residualRatio: 1, n: rows.length, reason: `配对样本不足（${rows.length} < 3）` };
  }
  let num = 0;
  let den = 0;
  for (const p of rows) {
    num += p.metric * p.recon;
    den += p.recon * p.recon;
  }
  const scale = num / den;
  let worst = 0;
  for (const p of rows) worst = Math.max(worst, Math.abs(p.metric - scale * p.recon) / p.metric);
  return { ok: true, scale, residualRatio: worst, n: rows.length, anchor: 'metricDepth', reason: 'ok' };
}

/** 尺度锚 3：已知真实尺寸物体（门框 / 桌面）在场景里的高度 */
export function scaleFromKnownHeight(o) {
  const units = Number(o.heightUnits);
  const meters = Number(o.realMeters);
  if (!(units > 0)) return { ok: false, scale: 1, reason: `物体场景高度必须为正，收到 ${o.heightUnits}` };
  if (!(meters > 0)) return { ok: false, scale: 1, reason: `物体真实高度（米）必须为正，收到 ${o.realMeters}` };
  return { ok: true, scale: meters / units, anchor: 'knownObject', reason: 'ok' };
}

