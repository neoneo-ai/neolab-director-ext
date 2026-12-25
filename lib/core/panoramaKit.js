/**
 * panoramaKit —— 单张等距柱状全景的产物消费层（MoGe → 点云 → splat-ready，纯 JS：浏览器与 Node 共用）
 *
 * 为什么单独一层：全景产物由外部 Python（scripts/mogePanorama.py）生成，**口径写死在 meta.json**
 * （轴换算、米制锚点、天底锥剔除、合并参数）。JS 侧只许**读**这些口径，不许自己换算第二遍 ——
 * 换算散进面板就是「地面朝天花板」的复发点（同 locationCalib.js 的动机，数值由
 * tests/panoramaKit.node.test.mjs 锁死）。
 *
 * 与 splatKit.js 的分工：
 *  · splatKit 认 3DGS 高斯（62 float/点），本层认**普通彩色点云 PLY**（x y z red green blue，
 *    MoGe 的 save_ply 走 trimesh 导出，颜色是 uchar）。分家的不是「头解不解得出」（splatKit 的
 *    正则会把 `property list uchar int vertex_indices` 整行跳过，头层能过），而是**按类型解码**：
 *    splatKit 的 readProp 只有 float 读法，uchar 颜色按 getFloat32 解 —— 亮色像素
 *    （rgba 高位是 0xFF）解成 NaN，净化层「任一 property 非有限即丢」会把整份点云判废；
 *  · 阈值不另立一份：字节上限 / 坐标上限 / 点数上限 / 净化丢弃率全部引用 splatKit 与 CALIB_GATE。
 *
 * 轴口径（权威在 locationCalib.js AXIS_PRESETS['mogePano->project']）：
 *  MoGe 全景 point map 是 **Z-up**（spherical_uv_to_directions：θ=(1-u)·2π、φ=v·π、
 *  dir=[sinφ·cosθ, sinφ·sinθ, cosφ]，v=0 → [0,0,1]）；
 *  项目轴 = Y-up（X 右 / Y 上 / Z 后）→ [x,y,z]_pano → [x,z,-y]_project（det=+1，不镜像）。
 *  Python 侧已在写 PLY 前完成换算，meta.axisTransform 写明；**JS 侧不得再换算一次**（换两遍 = 上下颠倒）。
 *
 * 尺度口径：MoGe v2/v3 带米制头（直出米）；v1 无米制，必须锚点（--anchor-m）。
 *  无锚点由 Python 侧硬失败，本层再兜一道：meta 里 metric=false 且 anchor=null → 闸门拒收
 *  （同 CALIB_GATE「禁止 1:1 静默落地」）。
 */

import {
  COORD_LIMIT,
  MAX_PLY_BYTES,
  MAX_SAMPLE_POINTS,
  MAX_SPLAT_COUNT,
  PLY_TYPE_SIZE,
  analyzeCloud,
  fitGroundPlane,
} from './splatKit.js';
import { CALIB_GATE, buildCalibration, transformPoint, validateCalibration } from './locationCalib.js';

/** 产物契约标识（Python 侧 meta.schema 必须等于它，改了就是两份口径） */
export const PANORAMA_SCHEMA = 'panoramaKit/v1';
/** 轴换算标识（Python 侧 meta.axisTransform 必须等于它；权威实现见 AXIS_PRESETS['mogePano->project']） */
export const PANORAMA_AXES = 'mogePano->project';
export const PANORAMA_AXIS_TRANSFORM = 'mogePanorama->project: [x,y,z] -> [x,z,-y]';
/** 产物文件名（与 scripts/mogePanorama.py 的落盘清单一字不差） */
export const PANORAMA_FILES = {
  meta: 'meta.json',
  points: 'points.ply',
  depth: 'depth.exr',
  mask: 'mask.png',
  depthVis: 'depth_vis.png',
  image: 'image.jpg',
};

/** 全景闸门（引用既有阈值，不复制数值；本层只补全景特有的两条） */
export const PANORAMA_GATE = {
  minPoints: 1000, // 少于这个数连地面 RANSAC 都跑不动
  maxPoints: MAX_SPLAT_COUNT,
  maxBytes: MAX_PLY_BYTES,
  sanitizeRejectRatio: CALIB_GATE.sanitizeRejectRatio, // 净化丢弃 >20% = 产物本身坏了
  nadirConeWarnDeg: 5, // 天底锥小于这个数 = 脚架/相机本体大概率留在点云里
  aspectTolerance: 0.02, // 等距柱状必须 2:1（与 Python 侧同容差）
};

// ---------------------------------------------------------------- 球面 ↔ 方向（与 MoGe 逐字同口径）
/**
 * 等距柱状 uv → 全景系方向（Z-up）。逐字对齐 moge/utils/panorama.py::spherical_uv_to_directions：
 *   theta = (1-u)*2π，phi = v*π，dir = [sinφ·cosθ, sinφ·sinθ, cosφ]
 * @param {number} u 横向 [0,1)（0 = 起始经线）
 * @param {number} v 纵向 [0,1]（0 = 天顶，1 = 天底）
 * @returns {number[]} 全景系单位方向
 */
export function panoramaUvToDirection(u, v) {
  const uu = Number(u), vv = Number(v);
  if (!Number.isFinite(uu) || !Number.isFinite(vv)) throw new Error(`panoramaUvToDirection 需要有限 uv，收到 ${u} / ${v}`);
  const theta = (1 - uu) * (2 * Math.PI);
  const phi = vv * Math.PI;
  const s = Math.sin(phi);
  return [s * Math.cos(theta), s * Math.sin(theta), Math.cos(phi)];
}

/**
 * 全景系方向 → uv（spherical_uv_to_directions 的逆，用来把世界方向打回全景像素）。
 * @param {number[]} dir [x,y,z] 全景系
 * @returns {number[]} [u,v]，u∈[0,1)，v∈[0,1]
 */
export function panoramaDirectionToUv(dir) {
  if (!Array.isArray(dir) || dir.length !== 3 || !dir.every((n) => Number.isFinite(n))) {
    throw new Error(`panoramaDirectionToUv 需要 [x,y,z]，收到 ${JSON.stringify(dir)}`);
  }
  const len = Math.hypot(dir[0], dir[1], dir[2]) || 1;
  const [x, y, z] = [dir[0] / len, dir[1] / len, dir[2] / len];
  const u = (1 - Math.atan2(y, x) / (2 * Math.PI)) % 1;
  return [u < 0 ? u + 1 : u, Math.acos(Math.max(-1, Math.min(1, z))) / Math.PI];
}

/**
 * 全景 uv → 项目系方向（把全景像素指到世界方向，拾取 / 对准 / 打光都用它）。
 * @param {number} u @param {number} v
 * @param {object} [o] { rotationY=0, scale=1 } —— rotationY 与 panoramaCameraPose 同一口径
 * @returns {number[]} 项目系单位方向
 */
export function panoramaUvToProjectDirection(u, v, o = {}) {
  return transformPoint(panoramaUvToDirection(u, v), { axes: PANORAMA_AXES, scale: o.scale ?? 1, rotationY: o.rotationY ?? 0 });
}

// ---------------------------------------------------------------- 彩色点云 PLY（按 element 分段 + 按类型解码）
/**
 * 为什么本层自带 PLY 解析（不复用 splatKit.parsePlyHeader / readSplatPoints）：
 *  MoGe 的 save_ply 走 trimesh 导出，产物形态与 3DGS 高斯不是一类文件 ——
 *   · 颜色是 **uchar**（red/green/blue[/alpha]）：splatKit 的 readProp 只有 float 读法，
 *     亮色像素（rgba 字节里出现 0xFF）按 getFloat32 解成 NaN，净化层「任一 property 非有限即丢」
 *     会把整份点云判废（tests/panoramaKit.node.test.mjs 钉住这条数值）；
 *   · 头里带 `element face N` + `property list uchar int vertex_indices`：splatKit.parsePlyHeader
 *     把 property 表**全局**收集且不认 element 分段 —— face 段一旦出现标量属性就会被并进
 *     stride，点记录整体错位；本层按 element 分段，face 数据整段忽略。
 * 所以：高斯（62 float/点）归 splatKit，彩色点云归本层，两套解析各认各的口径。
 */

/** PLY 标量类型 → DataView getter（size 复用 splatKit 的 PLY_TYPE_SIZE，不另立一份表） */
const PLY_TYPE_GETTER = {
  char: 'getInt8', int8: 'getInt8',
  uchar: 'getUint8', uint8: 'getUint8',
  short: 'getInt16', int16: 'getInt16',
  ushort: 'getUint16', uint16: 'getUint16',
  int: 'getInt32', int32: 'getInt32',
  uint: 'getUint32', uint32: 'getUint32',
  float: 'getFloat32', float32: 'getFloat32',
  double: 'getFloat64', float64: 'getFloat64',
};

/** 颜色归一到 0..1：uchar 档是 0..255，ushort 档 0..65535，浮点档原样（MoGe 走 uchar） */
function normalizeColor(v, type) {
  if (type === 'uchar' || type === 'uint8' || type === 'char' || type === 'int8') return v / 255;
  if (type === 'ushort' || type === 'uint16' || type === 'short' || type === 'int16') return v / 65535;
  return v;
}

/**
 * 解析彩色点云 PLY 头（element 分段：只有 `element vertex` 段的 property 进点记录，
 *  face 段与 `property list ...` 记数但不进 stride —— 点记录在数据段最前，face 数据整段忽略）。
 * @param {Uint8Array} bytes
 * @returns {object} { ok, error?, format, vertexCount, faceCount, listProps, props, stride, dataStart, headerText }
 */
export function parsePointPlyHeader(bytes) {
  if (!bytes || bytes.length < 16) return { ok: false, error: '文件不足 16 字节，不是 PLY' };
  if (!(bytes[0] === 0x70 && bytes[1] === 0x6c && bytes[2] === 0x79)) {
    return { ok: false, error: '缺少 ply 魔数（前 3 字节不是 "ply"）' };
  }
  const cap = Math.min(bytes.length, 8192);
  let text = '';
  for (let i = 0; i < cap; i++) text += String.fromCharCode(bytes[i]);
  const endIdx = text.indexOf('end_header');
  if (endIdx < 0) return { ok: false, error: '头里没有 end_header（前 8192 字节内）' };
  const nl = text.indexOf('\n', endIdx);
  if (nl < 0) return { ok: false, error: 'end_header 后没有换行，数据段起点无法定位' };

  const lines = text.slice(0, endIdx).split(/\r?\n/);
  const formatLine = lines.find((l) => l.trim().startsWith('format'));
  const format = formatLine ? formatLine.trim().split(/\s+/)[1] : '';
  if (format !== 'binary_little_endian' && format !== 'binary_big_endian' && format !== 'ascii') {
    return { ok: false, error: `不支持的 PLY format：${format || '(缺失)'}` };
  }

  let element = null;
  const props = [];
  let stride = 0;
  let vertexCount = 0;
  let faceCount = 0;
  let listProps = 0;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith('comment') || line.startsWith('format') || line.startsWith('type')) continue;
    const tok = line.split(/\s+/);
    if (tok[0] === 'element') {
      element = tok[1];
      const count = Number(tok[2]);
      if (!Number.isInteger(count) || count < 0) return { ok: false, error: `element ${tok[1]} 数量非法：${tok[2]}` };
      if (element === 'vertex') vertexCount = count;
      else if (element === 'face') faceCount = count;
      continue;
    }
    if (tok[0] === 'property') {
      if (tok[1] === 'list') { listProps++; continue; } // 列表属性（face 的 vertex_indices）不进点记录，只记数
      if (element !== 'vertex') continue; // face / 其它元素的标量属性不进点记录
      if (tok.length !== 3) return { ok: false, error: `property 行残缺：${line}` };
      const [, type, name] = tok;
      const getter = PLY_TYPE_GETTER[type];
      const size = PLY_TYPE_SIZE[type];
      if (!getter || !size) return { ok: false, error: `未知 property 类型 ${type}（字段 ${name}）` };
      props.push({ name, type, size, getter, offset: stride });
      stride += size;
    }
  }
  if (!vertexCount) return { ok: false, error: '头里没有 element vertex（不是点云）' };
  if (!stride) return { ok: false, error: 'element vertex 段没有一条 property，无法定位数据' };
  if (!['x', 'y', 'z'].every((n) => props.some((p) => p.name === n))) {
    return { ok: false, error: 'property 表缺 x/y/z（无法做几何统计）' };
  }
  return {
    ok: true,
    format,
    vertexCount,
    faceCount,
    listProps,
    props,
    stride,
    dataStart: nl + 1, // 换行本身不属于数据段
    headerText: text.slice(0, endIdx + 'end_header'.length),
  };
}

/** 按 property 类型读一个标量（uchar 走 getUint8，double 走 getFloat64） */
function readPropTyped(view, base, prop, littleEndian) {
  return view[prop.getter](base + prop.offset, littleEndian);
}

/**
 * 读彩色点云 PLY → xyz（Float32Array）+ rgb（Float32Array，0..1，无颜色则 null）。
 * 只读 `element vertex` 记录（face 数据段整段忽略）；超出 max 的点数按整幅等步长抽稀
 * （同一输入必得同一份子集，与 Python 侧 --max-points 同一口径）。
 * @param {Uint8Array} bytes
 * @param {object} [opts] { max = MAX_SAMPLE_POINTS, strideStep = 1, rgb = true }
 * @returns {object} { ok, error?, xyz, rgb, n, total, declared, usable, truncated, sampled, faceCount, listProps, format, stride }
 */
export function readPointCloudPly(bytes, opts = {}) {
  const head = parsePointPlyHeader(bytes);
  const empty = {
    ok: false, error: head.error, xyz: new Float32Array(0), rgb: null, n: 0, total: 0,
    declared: 0, usable: 0, truncated: false, sampled: false, faceCount: 0, listProps: 0, format: '', stride: 0,
  };
  if (!head.ok) return empty;

  const max = Number.isFinite(opts.max) ? opts.max : MAX_SAMPLE_POINTS;
  const step = Math.max(1, Math.round(opts.strideStep ?? 1));
  if (head.format === 'ascii') return readAsciiCloud(bytes, head, { max, step, rgb: opts.rgb !== false });

  const littleEndian = head.format === 'binary_little_endian';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const px = head.props.find((p) => p.name === 'x');
  const py = head.props.find((p) => p.name === 'y');
  const pz = head.props.find((p) => p.name === 'z');
  const pc = ['red', 'green', 'blue'].map((n) => head.props.find((p) => p.name === n));
  const withRgb = opts.rgb !== false && pc.every(Boolean);

  const usable = Math.floor((bytes.byteLength - head.dataStart) / head.stride);
  const total = Math.min(head.vertexCount, usable);
  const take = Math.min(total, max * step);
  const xyz = new Float32Array(take * 3);
  const rgb = withRgb ? new Float32Array(take * 3) : null;
  let n = 0;
  for (let i = 0; i < take; i += step) {
    const base = head.dataStart + i * head.stride;
    if (base + head.stride > bytes.byteLength) break;
    xyz[n * 3] = readPropTyped(view, base, px, littleEndian);
    xyz[n * 3 + 1] = readPropTyped(view, base, py, littleEndian);
    xyz[n * 3 + 2] = readPropTyped(view, base, pz, littleEndian);
    if (rgb) {
      rgb[n * 3] = normalizeColor(readPropTyped(view, base, pc[0], littleEndian), pc[0].type);
      rgb[n * 3 + 1] = normalizeColor(readPropTyped(view, base, pc[1], littleEndian), pc[1].type);
      rgb[n * 3 + 2] = normalizeColor(readPropTyped(view, base, pc[2], littleEndian), pc[2].type);
    }
    n++;
  }
  return {
    ok: true,
    xyz: xyz.subarray(0, n * 3),
    rgb: rgb ? rgb.subarray(0, n * 3) : null,
    n,
    total,
    declared: head.vertexCount,
    usable,
    truncated: usable < head.vertexCount, // 声明数 > 可解数 = 文件被截断
    sampled: total > n,
    faceCount: head.faceCount,
    listProps: head.listProps,
    format: head.format,
    stride: head.stride,
    props: head.props,
  };
}

/** ascii 档彩色点云（同一口径：按 property 表取值，颜色归一 0..1，非有限行丢掉） */
function readAsciiCloud(bytes, head, o) {
  const text = new TextDecoder('utf-8').decode(bytes);
  const cut = text.indexOf('\n', text.indexOf('end_header')) + 1;
  const rows = text.slice(cut).split(/\r?\n/).filter((l) => l.trim() !== '');
  const idx = {};
  head.props.forEach((p, i) => { idx[p.name] = i; });
  const take = Math.min(rows.length, o.max * o.step);
  const xyz = new Float32Array(take * 3);
  const hasRgb = o.rgb !== false && ['red', 'green', 'blue'].every((n) => idx[n] !== undefined);
  const rgb = hasRgb ? new Float32Array(take * 3) : null;
  let n = 0;
  for (let i = 0; i < take; i += o.step) {
    const toks = rows[i].trim().split(/\s+/);
    const x = Number(toks[idx.x]);
    const y = Number(toks[idx.y]);
    const z = Number(toks[idx.z]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    xyz[n * 3] = x; xyz[n * 3 + 1] = y; xyz[n * 3 + 2] = z;
    if (rgb) {
      for (let a = 0; a < 3; a++) {
        const prop = head.props[idx[['red', 'green', 'blue'][a]]];
        rgb[n * 3 + a] = normalizeColor(Number(toks[idx[prop.name]]), prop.type);
      }
    }
    n++;
  }
  return {
    ok: true,
    xyz: xyz.subarray(0, n * 3),
    rgb: rgb ? rgb.subarray(0, n * 3) : null,
    n,
    total: rows.length,
    declared: head.vertexCount,
    usable: rows.length,
    truncated: rows.length < head.vertexCount,
    sampled: rows.length > n,
    faceCount: head.faceCount,
    listProps: head.listProps,
    format: 'ascii',
    stride: head.stride,
    props: head.props,
  };
}

/**
 * 点云垃圾扫描（本层不重写缓冲 —— Python 侧已按 mask / 有限值过滤，这里只做验收统计）：
 *  非有限坐标 + 绝对值超 COORD_LIMIT 的点计数，丢弃率交给闸门（同 CALIB_GATE.sanitizeRejectRatio）。
 * @param {Float32Array} xyz
 * @param {object} [opts] { coordLimit = COORD_LIMIT }
 * @returns {object} { n, kept, dropped, nonFinite, extreme, ratio }
 */
export function scanPointCloud(xyz, opts = {}) {
  const limit = Number.isFinite(opts.coordLimit) ? opts.coordLimit : COORD_LIMIT;
  const n = Math.floor(xyz.length / 3);
  let nonFinite = 0;
  let extreme = 0;
  for (let i = 0; i < n; i++) {
    let bad = 0;
    for (let a = 0; a < 3; a++) {
      const v = xyz[i * 3 + a];
      if (!Number.isFinite(v)) { bad = 1; break; }
      if (Math.abs(v) > limit) { bad = 2; break; }
    }
    if (bad === 1) nonFinite++;
    else if (bad === 2) extreme++;
  }
  const dropped = nonFinite + extreme;
  return { n, kept: n - dropped, dropped, nonFinite, extreme, ratio: n ? dropped / n : 0 };
}

/**
 * 一站式产物统计（闸门 / 面板 / CLI 共用同一份数字，对应 splatKit.statsSplatFile 的点云版）。
 * @param {Uint8Array} bytes
 * @param {object} [opts] 透传 readPointCloudPly / scanPointCloud
 * @returns {object} { ok, error?, report, xyz, rgb, scan }
 */
export function statsPointCloudPly(bytes, opts = {}) {
  const pts = readPointCloudPly(bytes, opts);
  if (!pts.ok) return { ok: false, error: pts.error, report: {}, xyz: pts.xyz, rgb: null, scan: null };
  const scan = scanPointCloud(pts.xyz, opts);
  return {
    ok: true,
    xyz: pts.xyz,
    rgb: pts.rgb,
    scan,
    report: {
      format: pts.format,
      stride: pts.stride,
      declared: pts.declared,
      usable: pts.usable,
      truncated: pts.truncated,
      faceCount: pts.faceCount,
      listProps: pts.listProps,
      sampled: pts.n,
      kept: scan.kept,
      dropped: scan.dropped,
      nonFinite: scan.nonFinite,
      extreme: scan.extreme,
      sanitizeRatio: scan.ratio,
      hasRgb: pts.rgb !== null,
    },
  };
}

// ---------------------------------------------------------------- meta.json 验收
/** meta 里的模型段（Python 侧写 meta.model.*，顶层也留了 scale/anchor 便捷字段，两处都认） */
function metaModel(meta) {
  return (meta && typeof meta.model === 'object' && meta.model) || {};
}

/**
 * 校验全景产物 meta.json（口径由 Python 侧写死，本层只验收，不补默认值）。
 *
 * 硬伤（拒收）：schema / 轴口径不符、非 2:1、点数越界、坐标超 COORD_LIMIT、
 *  非米制且无锚点（同 CALIB_GATE「禁止 1:1 静默落地」）、meta.points 与 PLY 声明数不一致。
 * 提醒（不拦）：天底锥过小（脚架大概率还在点云里）、face 数 >0（本层只吃点）、文件清单缺项。
 * @param {object} meta
 * @param {object} [opts] { plyVertexCount }
 * @returns {object} { ok, hard, warn, info }
 */
export function validatePanoramaMeta(meta, opts = {}) {
  const hard = [];
  const warn = [];
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    return { ok: false, hard: ['meta.json 不是对象'], warn: [], info: {} };
  }
  if (meta.schema !== PANORAMA_SCHEMA) hard.push(`meta.schema=${JSON.stringify(meta.schema)}，本层只认 ${PANORAMA_SCHEMA}`);
  if (meta.axisTransform !== PANORAMA_AXIS_TRANSFORM) {
    hard.push(`meta.axisTransform=${JSON.stringify(meta.axisTransform)}，权威口径是 ${PANORAMA_AXIS_TRANSFORM}（Python 侧已换算，JS 侧不得二次换算）`);
  }

  const size = Array.isArray(meta.inputSize) ? meta.inputSize : null;
  if (!size || size.length !== 2 || !size.every(Number.isFinite)) {
    hard.push('meta.inputSize 缺 [宽,高]');
  } else {
    const ratio = size[0] / size[1];
    if (Math.abs(ratio - 2) > PANORAMA_GATE.aspectTolerance) {
      hard.push(`等距柱状必须 2:1，收到 ${size[0]}×${size[1]}（宽高比 ${ratio.toFixed(3)}）`);
    }
  }

  const model = metaModel(meta);
  const metric = model.metric === true;
  const version = model.version ?? null;
  if (!['v1', 'v2', 'v3'].includes(version)) hard.push(`meta.model.version=${JSON.stringify(version)}（只认 v1 / v2 / v3）`);

  const scale = Number(meta.scale);
  const anchor = meta.anchor ?? null;
  if (!Number.isFinite(scale) || scale <= 0) hard.push(`meta.scale=${JSON.stringify(meta.scale)} 必须是正数（米制比例尺）`);
  if (!metric && (anchor === null || anchor === undefined)) {
    hard.push('非米制模型（v1 无米制头）且 meta.anchor 为空：尺度无锚点，禁止 1:1 静默落地');
  }

  const points = Number(meta.points);
  if (!Number.isInteger(points) || points < 0) hard.push(`meta.points=${JSON.stringify(meta.points)} 必须是非负整数`);
  else {
    if (points < PANORAMA_GATE.minPoints) hard.push(`点数 ${points} < 下限 ${PANORAMA_GATE.minPoints}（连地面 RANSAC 都跑不动）`);
    if (points > PANORAMA_GATE.maxPoints) hard.push(`点数 ${points} > 上限 ${PANORAMA_GATE.maxPoints}`);
  }
  if (Number.isInteger(points) && Number.isInteger(opts.plyVertexCount) && points !== opts.plyVertexCount) {
    hard.push(`meta.points=${points} 与 points.ply 的 element vertex=${opts.plyVertexCount} 不一致`);
  }

  const nadir = Number(meta.nadirConeDeg);
  if (!Number.isFinite(nadir) || nadir < 0) hard.push(`meta.nadirConeDeg=${JSON.stringify(meta.nadirConeDeg)} 必须是非负数`);
  else if (nadir < PANORAMA_GATE.nadirConeWarnDeg) warn.push(`天底锥仅 ${nadir}°，脚架 / 相机本体大概率留在点云里`);

  const bb = [meta.bboxMin, meta.bboxMax];
  if (bb[0] === null || bb[1] === null) warn.push('meta.bboxMin/Max 为空（有效点为空集）');
  else {
    if (!bb.every((v) => Array.isArray(v) && v.length === 3 && v.every(Number.isFinite))) hard.push('meta.bboxMin/Max 形状非法（各需 [x,y,z]）');
    else if (bb.flat().some((v) => Math.abs(v) > COORD_LIMIT)) hard.push(`包围盒坐标绝对值超 ${COORD_LIMIT}（尺度锚点或轴换算出错）`);
  }

  const files = Array.isArray(meta.files) ? meta.files : null;
  if (!files) warn.push('meta.files 缺文件清单');
  else {
    const missing = Object.values(PANORAMA_FILES).filter((f) => !files.includes(f));
    if (missing.length) warn.push(`meta.files 缺 ${missing.join(' / ')}`);
  }
  if (model.views !== undefined && Number(model.views) < 6) warn.push(`视角数 ${model.views} < 6，全景重叠区偏薄`);

  return {
    ok: hard.length === 0,
    hard,
    warn,
    info: { version, metric, scale: Number.isFinite(scale) ? scale : null, anchor, points: Number.isInteger(points) ? points : null, nadirConeDeg: Number.isFinite(nadir) ? nadir : null },
  };
}

// ---------------------------------------------------------------- 轴口径 / 闸门 / 标定记录
/**
 * 全景点云 → 项目轴（**只许一次**，口径由 meta 判定，调用方不许自己挑 axes）：
 *  · meta.axisTransform === PANORAMA_AXIS_TRANSFORM（Python 侧写盘前已换算）→ 原样返回，converted=false；
 *  · meta.axisRawPano === true（原始 Z-up 全景系产物）→ 按 AXIS_PRESETS['mogePano->project'] 换算一次并乘 meta.scale。
 * 换算两遍就是「上下颠倒」，所以这里只认 meta，不给参数口子。
 * @param {Float32Array} xyz
 * @param {object} meta
 * @param {object} [opts] { rotationY = 0, offset }
 * @returns {object} { ok, converted, xyz, error? }
 */
export function panoramaCloudToProject(xyz, meta, opts = {}) {
  const data = xyz instanceof Float32Array ? xyz : Float32Array.from(xyz ?? []);
  const m = meta || {};
  if (m.axisTransform === PANORAMA_AXIS_TRANSFORM) return { ok: true, converted: false, xyz: data };
  if (m.axisRawPano === true) {
    const scale = Number.isFinite(Number(m.scale)) ? Number(m.scale) : 1;
    const out = new Float32Array(data.length);
    for (let i = 0; i * 3 + 2 < data.length; i++) {
      const p = transformPoint([data[i * 3], data[i * 3 + 1], data[i * 3 + 2]], {
        axes: PANORAMA_AXES, scale, rotationY: opts.rotationY ?? 0, offset: opts.offset,
      });
      out[i * 3] = p[0]; out[i * 3 + 1] = p[1]; out[i * 3 + 2] = p[2];
    }
    return { ok: true, converted: true, xyz: out };
  }
  return {
    ok: false,
    error: `meta.axisTransform=${JSON.stringify(m.axisTransform)} 且 axisRawPano 不为 true：轴口径无法判定（Python 侧应写 ${PANORAMA_AXIS_TRANSFORM}）`,
    xyz: data,
  };
}

/**
 * 全景产物闸门（meta 口径 + 点云字节 + 地面验收三处合成；阈值只存在于 PANORAMA_GATE / CALIB_GATE）。
 * @param {object} o { meta, bytes?, report（statsPointCloudPly 的 report）, ground?（fitGroundPlane 结果） }
 * @returns {object} { ok, hard, warn }
 */
export function gatePanorama(o = {}) {
  const hard = [];
  const warn = [];
  const report = o.report || {};
  const v = validatePanoramaMeta(o.meta, { plyVertexCount: report.declared });
  hard.push(...v.hard);
  warn.push(...v.warn);

  if (Number.isFinite(o.bytes) && o.bytes > PANORAMA_GATE.maxBytes) {
    hard.push(`points.ply ${(o.bytes / 1048576).toFixed(1)}MB > 上限 ${(PANORAMA_GATE.maxBytes / 1048576).toFixed(0)}MB`);
  }
  if (report.truncated) hard.push(`points.ply 被截断：element vertex 声明 ${report.declared}，可解 ${report.usable}`);
  if (report.format === 'binary_big_endian') warn.push('PLY 是大端档：按小端解过才进闸门，跨端产物建议重导');
  if (report.hasRgb === false) warn.push('PLY 无 red/green/blue：装填只能纯色');
  if (Number.isFinite(report.sanitizeRatio) && report.sanitizeRatio > PANORAMA_GATE.sanitizeRejectRatio) {
    hard.push(`垃圾点丢弃 ${(report.sanitizeRatio * 100).toFixed(1)}% > ${(PANORAMA_GATE.sanitizeRejectRatio * 100).toFixed(0)}%（产物本身坏了）`);
  }
  if (Number(report.faceCount) > 0) warn.push(`PLY 带 ${report.faceCount} 个 face（本层只吃 vertex 记录）`);

  const g = o.ground;
  if (!g) warn.push('未做地面拟合（fitGroundPlane，upAxis=1）');
  else if (!g.ok) hard.push(`地面拟合失败：${g.reason}`);
  else {
    if (g.inlierRatio < CALIB_GATE.groundMinInlierRatio) hard.push(`地面内点率 ${(g.inlierRatio * 100).toFixed(2)}% < ${(CALIB_GATE.groundMinInlierRatio * 100).toFixed(0)}%`);
    if (g.residualRatio > CALIB_GATE.residualReject) hard.push(`地面残差 ${(g.residualRatio * 100).toFixed(2)}% > ${(CALIB_GATE.residualReject * 100).toFixed(0)}%（深度与地面不自洽）`);
    else if (g.residualRatio > CALIB_GATE.residualWarn) warn.push(`地面残差 ${(g.residualRatio * 100).toFixed(2)}% 偏高`);
  }
  return { ok: hard.length === 0, hard, warn };
}

/**
 * 全景标定记录（与 locationCalib.buildCalibration 同形状，直接写进场景 location.calibration）。
 *  轴预设 = 'mogePano->project'（Python 侧已执行）；scale = meta.scale；
 *  锚点一律记成 metricDepth（v2/v3 米制头直出 / v1 深度分位锚点），细节串留在 anchorDetail。
 * @param {object} meta
 * @param {object} [opts] { ground?, bytes?, report?, rotationY = 0, offset? }
 * @returns {object} calibration 记录（可 JSON 序列化）
 */
export function panoramaCalibration(meta, opts = {}) {
  const m = meta || {};
  const model = metaModel(m);
  const v = validatePanoramaMeta(m);
  const report = opts.report || {};
  const anchorDetail = v.info.anchor
    ?? (v.info.metric ? `MoGe ${v.info.version} 米制头直出（scale=${v.info.scale}）` : null);
  return buildCalibration({
    axes: PANORAMA_AXES,
    scale: Number.isFinite(Number(m.scale)) ? Number(m.scale) : 1,
    anchor: v.info.metric || v.info.anchor ? 'metricDepth' : null,
    anchorDetail,
    rotationY: Number.isFinite(opts.rotationY) ? opts.rotationY : 0,
    offset: opts.offset,
    ground: opts.ground
      ? { y: opts.ground.y, normal: opts.ground.normal, residualRatio: opts.ground.residualRatio, inlierRatio: opts.ground.inlierRatio }
      : null,
    capture: {
      panos: 1,
      fovs: [{ fovDeg: Number(model.fovXdeg) || 90, model: 'pinhole' }],
      start: null,
      end: null,
    },
    source: {
      file: m.input ?? null,
      bytes: Number.isFinite(opts.bytes) ? opts.bytes : null,
      splats: Number.isInteger(m.points) ? m.points : null,
      sanitizeRatio: Number.isFinite(report.sanitizeRatio) ? report.sanitizeRatio : 0,
      origin: 'mogePanorama',
    },
  });
}

// ---------------------------------------------------------------- 一站式装填
/**
 * meta.json + points.ply → splat-ready（闸门 / 标定 / 几何统计一次算完）。
 *
 * 轴口径：PLY 由 Python 侧写盘前已换算到项目轴（meta.axisTransform），本层**不再换算**；
 *  原始全景系产物（meta.axisRawPano=true）才在这里换算一次（见 panoramaCloudToProject）。
 * 地面：fitGroundPlane 的 upAxis 固定 1（项目轴 Y 上），与 splatKit 透视档同一算法。
 * @param {object|string} meta meta.json 对象或其文本
 * @param {Uint8Array} plyBytes points.ply 原始字节
 * @param {object} [opts] { max, strideStep, ground=false 关掉拟合, rotationY, offset }
 * @returns {object} { ok, error?, gate, calibGate, meta, report, xyz, rgb, ground, calibration, bbox }
 */
export function panoramaToSplat(meta, plyBytes, opts = {}) {
  let metaObj = meta;
  if (typeof meta === 'string') {
    try {
      metaObj = JSON.parse(meta);
    } catch (e) {
      return {
        ok: false, error: `meta.json 解析失败：${e.message}`, gate: { ok: false, hard: ['meta.json 解析失败'], warn: [] },
        calibGate: null, meta: null, report: {}, xyz: new Float32Array(0), rgb: null, ground: null, calibration: null, bbox: null,
      };
    }
  }
  const st = statsPointCloudPly(plyBytes, opts);
  const ground = st.ok && opts.ground !== false ? fitGroundPlane(st.xyz, { upAxis: 1, ...opts.groundOpts }) : null;
  const bytes = plyBytes && Number.isFinite(plyBytes.length) ? plyBytes.length : undefined;
  const gate = gatePanorama({ meta: metaObj, bytes, report: st.report, ground });
  const calibration = panoramaCalibration(metaObj, { ground, bytes, report: st.report, rotationY: opts.rotationY, offset: opts.offset });
  const calibGate = validateCalibration(calibration);
  const cloud = st.ok ? panoramaCloudToProject(st.xyz, metaObj, opts) : { ok: false, error: st.error, xyz: st.xyz };
  return {
    ok: gate.ok && cloud.ok,
    error: st.ok ? (cloud.ok ? null : cloud.error) : st.error,
    gate,
    calibGate,
    meta: metaObj,
    report: st.report,
    xyz: cloud.xyz,
    rgb: st.rgb,
    ground,
    calibration,
    bbox: st.ok ? analyzeCloud(cloud.xyz) : null,
  };
}

// ---------------------------------------------------------------- 深度图（EXR，解码器注入）
/**
 * 解码单通道深度 EXR（Python 侧 write_depth_exr 写的 **`Y` 通道 float32**）。
 *
 * 口径由 three 的 EXRLoader 钉死（本机 r170 源码 setupDecoder 实测）：它只认 **R+G+B**（转 RGBA，
 * stride=4）或**单 `Y`**（stride=1）；`Z` 通道直接 `throw 'file contains unsupported data channels'`。
 * 所以 Python 侧写 `Y`、这边默认取 `Y` —— 写 Z 的产物在这条通路上是解不出来的（不是"抽不到通道"，
 * 是解码器整体拒收），别指望容错。
 * `EXRLoader.parse` 交出来的是 `{ width, height, data: Float32Array, ... }`，**没有 channels 字段**，
 * 通道数只能由 `data.length / (width*height)` 反推；行序是**顶行 = dataWindow.max.y**（与 numpy 一致）。
 *
 * 本层不 import three（保持纯 JS 可测）：解码器由调用方注入 ——
 *   `decodeDepthExr(bytes, { loader: new EXRLoader() })`（EXRLoader.parse 不走 GPU、Node 侧可用，
 *   与 hdriBackground.js 同一条解码通路）。
 * @param {Uint8Array} bytes depth.exr 字节
 * @param {object} o { loader（带 parse 的 EXRLoader 实例）, channel = 'Y' }
 * @returns {object} { ok, width, height, channel, z: Float32Array, error? }
 */
export function decodeDepthExr(bytes, o = {}) {
  const want = o.channel ?? 'Y';
  if (!bytes || !bytes.length) return { ok: false, error: '空的 EXR 字节', width: 0, height: 0, channel: want, z: new Float32Array(0) };
  if (!o.loader || typeof o.loader.parse !== 'function') {
    throw new Error('decodeDepthExr 需要注入解码器：{ loader: new EXRLoader() }（本层不 import three）');
  }
  const slice = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  const info = o.loader.parse(slice);   // Z 通道文件在这一步就 throw，不是这里的返回
  const width = info.width | 0, height = info.height | 0;
  if (!(width > 0 && height > 0)) {
    return { ok: false, error: `EXRLoader 交出 ${width}×${height}`, width, height, channel: want, z: new Float32Array(0) };
  }
  const src = info.data;
  if (!(src instanceof Float32Array)) {
    return { ok: false, error: `EXRLoader 交出的是 ${src?.constructor?.name}，本层要 float32（用默认 setDataType(THREE.FloatType) 解）`, width, height, channel: want, z: new Float32Array(0) };
  }
  const px = width * height;
  const stride = Math.round(src.length / px);
  if (!(stride >= 1) || src.length < px * stride) {
    return { ok: false, error: `EXR 数据长度 ${src.length} 与 ${width}×${height} 不自洽`, width, height, channel: want, z: new Float32Array(0) };
  }
  // 通道下标：EXRLoader 的 RGBA 输出固定 R0/G1/B2/A3；单 Y 输出只有 0
  const index = { R: 0, G: 1, B: 2, A: 3, Y: 0 }[want] ?? -1;
  if (index < 0) {
    return { ok: false, error: `EXR 里没有通道 ${want}（EXRLoader 只认 R/G/B/A/Y）`, width, height, channel: want, z: new Float32Array(0) };
  }
  if (index >= stride) {
    return { ok: false, error: `EXR 是 ${stride} 通道输出，要不了第 ${index} 通道（深度档应是单 Y，stride=1）`, width, height, channel: want, z: new Float32Array(0) };
  }
  const z = new Float32Array(px);
  for (let i = 0; i < px; i++) z[i] = src[i * stride + index];
  return { ok: true, width, height, channel: want, z, stride };
}







