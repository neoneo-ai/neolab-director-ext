/**
 * splatKit —— 3DGS PLY 的解析 / 净化 / 几何统计（纯 JS：浏览器与 Node 共用）
 *
 * 为什么单独一层：splat 文件是「外部训练器的产物」，质量口径必须**只有一份实现** ——
 * 导入闸门（scripts/lib/splatImport.mjs）、场地装填（src/core/splatStage.js）、
 * 离线标定（scripts/locationCalib.mjs）三处都要读同一份统计，
 * 各自解析就会长出「闸门说合格、上场算出的包围盒不一样」这种难查的分叉。
 *
 * 本层不 import three、不碰 DOM、不 console.log —— 一切结果走返回值（对齐 scripts/lib/propImport.mjs 的纪律）。
 *
 * 净化规则照搬 image-to-location-demo 的实测结论（src/lib/sceneManager.ts:34-105）：
 *  SHARP 等 splat 导出器会写出 **NaN / 1e38 量级的垃圾高斯**，后果不是「不好看」而是
 *  · 包围盒被撑成 NaN（自动取景直接废掉）
 *  · 屏幕上炸开成散点（"explosion" 伪影）
 * 所以净化必须在**算包围盒之前**做完，且判定要查全部 property（非有限值在 scale / 旋转分量上同样致命）。
 *
 * 支持范围（写死在闸门里，不做「尽力而为」）：
 *  · format = binary_little_endian / binary_big_endian / ascii
 *  · 只认 element vertex 的逐点属性表；element face（3DGS 产物没有面）不参与统计
 *  · 多 element（顶点 + 面混排）只解析顶点段 —— 3DGS / 2DGS 标准产物就是纯顶点
 */

/** 文件字节上限（场地 splat 常 100–400MB；再大必须先裁剪 / 降采样，见闸门） */
export const MAX_PLY_BYTES = 400 * 1024 * 1024;
/** 高斯数上限：1.5M ≈ 372MB（62 float/点），视口预算内可 45fps+ */
export const MAX_SPLAT_COUNT = 1_500_000;
/** 坐标绝对值上限：超过即视为训练器炸出来的垃圾（1e5 远大于任何米制场景） */
export const COORD_LIMIT = 1e5;
/** 几何统计用的采样点数上限（RANSAC / 包围盒对 20 万点足够，全点遍历白烧 CPU） */
export const MAX_SAMPLE_POINTS = 200_000;

/** PLY 类型名 → 字节数（ply 规范全表，缺项按 4 兜底与 demo 口径一致） */
export const PLY_TYPE_SIZE = {
  char: 1, int8: 1,
  uchar: 1, uint8: 1,
  short: 2, int16: 2,
  ushort: 2, uint16: 2,
  int: 4, int32: 4,
  uint: 4, uint32: 4,
  float: 4, float32: 4,
  double: 8, float64: 8,
};

/** 几何统计只吃这三个坐标 */
const XYZ = ['x', 'y', 'z'];

function magicIsPly(bytes) {
  return bytes.length > 3 && bytes[0] === 0x70 && bytes[1] === 0x6c && bytes[2] === 0x79;
}

/**
 * 解析 PLY 头（不给假设式默认值：解不出来就 ok:false 交闸门拒收）。
 * @param {Uint8Array} bytes
 * @returns {object} { ok, error? , format?, vertexCount?, props?, stride?, dataStart?, headerText? }
 */
export function parsePlyHeader(bytes) {
  if (!bytes || bytes.length < 16) return { ok: false, error: '文件不足 16 字节，不是 PLY' };
  if (!magicIsPly(bytes)) return { ok: false, error: '缺少 ply 魔数（前 3 字节不是 "ply"）' };

  const headLen = Math.min(bytes.length, 8192);
  let headerText = '';
  for (let i = 0; i < headLen; i++) headerText += String.fromCharCode(bytes[i]);
  const endIdx = headerText.indexOf('end_header');
  if (endIdx < 0) return { ok: false, error: '头里没有 end_header（前 8192 字节内）' };

  const nl = headerText.indexOf('\n', endIdx);
  if (nl < 0) return { ok: false, error: 'end_header 后没有换行，数据段起点无法定位' };

  const lines = headerText.slice(0, endIdx).split(/\r?\n/);
  const formatLine = lines.find((l) => l.startsWith('format'));
  const format = formatLine ? formatLine.split(/\s+/)[1] : '';
  if (format !== 'binary_little_endian' && format !== 'binary_big_endian' && format !== 'ascii') {
    return { ok: false, error: `不支持的 PLY format：${format || '(缺失)'}` };
  }

  const vertexLine = lines.find((l) => l.startsWith('element vertex'));
  if (!vertexLine) return { ok: false, error: '头里没有 element vertex（不是点云 / 高斯文件）' };
  const vertexCount = Number(vertexLine.split(/\s+/)[2]);
  if (!Number.isInteger(vertexCount) || vertexCount < 0) {
    return { ok: false, error: `element vertex 数量非法：${vertexLine.split(/\s+/)[2]}` };
  }

  const props = [];
  let stride = 0;
  for (const l of lines) {
    const m = /^property\s+(\w+)\s+(\S+)$/.exec(l);
    if (!m) continue;
    const size = PLY_TYPE_SIZE[m[1]];
    if (!size) return { ok: false, error: `未知 property 类型 ${m[1]}（字段 ${m[2]}）` };
    props.push({ name: m[2], type: m[1], size, offset: stride });
    stride += size;
  }
  if (!stride) return { ok: false, error: '头里没有一条 property，无法定位数据' };
  if (!XYZ.every((n) => props.some((p) => p.name === n))) {
    return { ok: false, error: 'property 表缺 x/y/z（无法做几何统计）' };
  }

  return {
    ok: true,
    format,
    vertexCount,
    props,
    stride,
    dataStart: nl + 1, // 换行本身不属于数据段
    headerText: headerText.slice(0, endIdx + 'end_header'.length),
  };
}

/** 小端 / 大端读一个 property（double 走 getFloat64） */
function readProp(view, base, prop, littleEndian) {
  return prop.size === 8
    ? view.getFloat64(base + prop.offset, littleEndian)
    : view.getFloat32(base + prop.offset, littleEndian);
}


/**
 * 净化 binary PLY：丢掉「任一 property 非有限」或「xyz 绝对值超 COORD_LIMIT」的高斯，重写 element vertex。
 * 判定口径逐字照搬 demo：非有限值查**全部** property，坐标超量只查 xyz。
 * @param {Uint8Array} bytes
 * @param {object} [opts] { coordLimit }
 * @returns {object} { ok, error?, buffer, kept, dropped, nonFinite, extreme, changed }
 */
export function sanitizePlyBuffer(bytes, opts = {}) {
  const coordLimit = Number.isFinite(opts.coordLimit) ? opts.coordLimit : COORD_LIMIT;
  const head = parsePlyHeader(bytes);
  if (!head.ok) return { ok: false, error: head.error, buffer: bytes, kept: 0, dropped: 0, nonFinite: 0, extreme: 0, changed: false };
  if (head.format === 'ascii') return sanitizeAscii(bytes, head, coordLimit);

  const littleEndian = head.format === 'binary_little_endian';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const { stride, props } = head;
  const usable = Math.floor((bytes.byteLength - head.dataStart) / stride);
  const count = Math.min(head.vertexCount, usable);
  const coordSet = new Set(XYZ);

  const kept = [];
  let nonFinite = 0;
  let extreme = 0;
  for (let i = 0; i < count; i++) {
    const base = head.dataStart + i * stride;
    if (base + stride > bytes.byteLength) break;
    let bad = 0; // 1 = 非有限值，2 = 坐标超量
    for (const prop of props) {
      const v = readProp(view, base, prop, littleEndian);
      if (!Number.isFinite(v)) { bad = 1; break; }
      if (coordSet.has(prop.name) && Math.abs(v) > coordLimit) { bad = 2; break; }
    }
    if (bad === 0) kept.push(bytes.subarray(base, base + stride));
    else if (bad === 1) nonFinite++;
    else extreme++;
  }

  const dropped = nonFinite + extreme;
  if (dropped === 0) {
    return { ok: true, buffer: bytes, kept: count, dropped: 0, nonFinite: 0, extreme: 0, changed: false };
  }

  const newHeader = `${head.headerText.replace(/element vertex \d+/, `element vertex ${kept.length}`)}\n`;
  const headerBytes = new TextEncoder().encode(newHeader);
  const out = new Uint8Array(headerBytes.length + kept.length * stride);
  out.set(headerBytes, 0);
  let pos = headerBytes.length;
  for (const row of kept) {
    out.set(row, pos);
    pos += stride;
  }
  return { ok: true, buffer: out, kept: kept.length, dropped, nonFinite, extreme, changed: true };
}

/** ascii PLY 的净化（按行过滤；3DGS 产物极少走这条，留作完整口径） */
function sanitizeAscii(bytes, head, coordLimit) {
  const text = new TextDecoder('utf-8').decode(bytes);
  const cut = text.indexOf('\n', text.indexOf('end_header')) + 1;
  const headText = text.slice(0, cut);
  const rows = text.slice(cut).split(/\r?\n/).filter((l) => l.trim() !== '');
  const idx = {};
  head.props.forEach((p, i) => { idx[p.name] = i; });

  const kept = [];
  let nonFinite = 0;
  let extreme = 0;
  for (const line of rows) {
    const toks = line.trim().split(/\s+/);
    let bad = 0;
    for (const prop of head.props) {
      const v = Number(toks[idx[prop.name]]);
      if (!Number.isFinite(v)) { bad = 1; break; }
      if (XYZ.includes(prop.name) && Math.abs(v) > coordLimit) { bad = 2; break; }
    }
    if (bad === 0) kept.push(line);
    else if (bad === 1) nonFinite++;
    else extreme++;
  }
  const dropped = nonFinite + extreme;
  const outText = dropped === 0
    ? text
    : `${headText.replace(/element vertex \d+/, `element vertex ${kept.length}`)}${kept.join('\n')}\n`;
  return {
    ok: true,
    buffer: new TextEncoder().encode(outText),
    kept: kept.length,
    dropped,
    nonFinite,
    extreme,
    changed: dropped > 0,
  };
}

/**
 * 取 xyz 采样点（几何统计用，不复制全量：1.5M 点 ×3 float 是 18MB，统计用不着）。
 * @param {Uint8Array} bytes 已净化的 PLY
 * @param {object} [opts] { max = MAX_SAMPLE_POINTS, strideStep = 1 }
 * @returns {object} { ok, error?, xyz, n, total, sampled }
 */
export function readSplatPoints(bytes, opts = {}) {
  const head = parsePlyHeader(bytes);
  if (!head.ok) return { ok: false, error: head.error, xyz: new Float32Array(0), n: 0, total: 0, sampled: false };
  if (head.format === 'ascii') return readAsciiPoints(bytes, head, opts);

  const max = Number.isFinite(opts.max) ? opts.max : MAX_SAMPLE_POINTS;
  const step = Math.max(1, Math.round(opts.strideStep ?? 1));
  const littleEndian = head.format === 'binary_little_endian';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const px = head.props.find((p) => p.name === 'x');
  const py = head.props.find((p) => p.name === 'y');
  const pz = head.props.find((p) => p.name === 'z');
  const usable = Math.floor((bytes.byteLength - head.dataStart) / head.stride);
  const total = Math.min(head.vertexCount, usable);

  const take = Math.min(total, max * step);
  const xyz = new Float32Array(take * 3);
  let n = 0;
  for (let i = 0; i < take; i += step) {
    const base = head.dataStart + i * head.stride;
    if (base + head.stride > bytes.byteLength) break;
    xyz[n * 3] = readProp(view, base, px, littleEndian);
    xyz[n * 3 + 1] = readProp(view, base, py, littleEndian);
    xyz[n * 3 + 2] = readProp(view, base, pz, littleEndian);
    n++;
  }
  return { ok: true, xyz: xyz.subarray(0, n * 3), n, total, sampled: total > n };
}

function readAsciiPoints(bytes, head, opts) {
  const max = Number.isFinite(opts.max) ? opts.max : MAX_SAMPLE_POINTS;
  const text = new TextDecoder('utf-8').decode(bytes);
  const cut = text.indexOf('\n', text.indexOf('end_header')) + 1;
  const rows = text.slice(cut).split(/\r?\n/).filter((l) => l.trim() !== '');
  const idx = {};
  head.props.forEach((p, i) => { idx[p.name] = i; });
  const step = Math.max(1, Math.round(opts.strideStep ?? 1));
  const take = Math.min(rows.length, max * step);
  const xyz = new Float32Array(take * 3);
  let n = 0;
  for (let i = 0; i < take; i += step) {
    const toks = rows[i].trim().split(/\s+/);
    const x = Number(toks[idx.x]);
    const y = Number(toks[idx.y]);
    const z = Number(toks[idx.z]);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    xyz[n * 3] = x;
    xyz[n * 3 + 1] = y;
    xyz[n * 3 + 2] = z;
    n++;
  }
  return { ok: true, xyz: xyz.subarray(0, n * 3), n, total: rows.length, sampled: rows.length > n };
}

/**
 * 点云包围盒 / 尺度统计（净化后才是可信的：垃圾点会把包围盒撑成 NaN）。
 * @param {Float32Array} xyz
 * @returns {object} { n, min, max, center, extent, diagonal, thinAxis, thin }
 */
export function analyzeCloud(xyz) {
  const n = Math.floor(xyz.length / 3);
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < n; i++) {
    for (let a = 0; a < 3; a++) {
      const v = xyz[i * 3 + a];
      if (v < min[a]) min[a] = v;
      if (v > max[a]) max[a] = v;
    }
  }
  if (!n || !Number.isFinite(min[0])) {
    return { n: 0, min: [0, 0, 0], max: [0, 0, 0], center: [0, 0, 0], extent: [0, 0, 0], diagonal: 0, thinAxis: 1, thin: 0 };
  }
  const extent = min.map((v, a) => max[a] - v);
  const thinAxis = extent.indexOf(Math.min(...extent));
  return {
    n,
    min,
    max,
    center: min.map((v, a) => (v + max[a]) / 2),
    extent,
    diagonal: Math.hypot(extent[0], extent[1], extent[2]),
    thinAxis,
    thin: extent[thinAxis],
  };
}

/** 确定性随机（mulberry32）：标定结果必须可复现，不能用 Math.random */
export function rng(seed) {
  let s = (seed >>> 0) || 1;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * RANSAC 拟合「近水平地面平面」—— 尺度锚定与贴地的依据（场地标定核心）。
 *
 * 判定口径（写死，面板与闸门共用）：
 *  · 法向的 up 分量 >= minUp（默认 0.85 → 与水平面夹角 <= 32°）才算地面候选
 *  · 内点 = 到平面距离 <= tol；内点率 >= minRatio 才算拟合成功
 *  · residual = 内点到平面平均距离；residualRatio = residual / 场景对角线，闸门按 2% 判硬阈值
 * @param {Float32Array} xyz
 * @param {object} [opts] { seed, iters, tol, minUp, minRatio, upAxis, sample }
 * @returns {object} { ok, y, normal, inliers, inlierRatio, residual, residualRatio, iters, sampled, reason }
 */
export function fitGroundPlane(xyz, opts = {}) {
  const seed = Number.isFinite(opts.seed) ? opts.seed : 20261026;
  const iters = Math.max(1, Math.round(opts.iters ?? 240));
  const tol = Number.isFinite(opts.tol) ? opts.tol : 0.05;
  const minUp = Number.isFinite(opts.minUp) ? opts.minUp : 0.85;
  const minRatio = Number.isFinite(opts.minRatio) ? opts.minRatio : 0.05;
  const upAxis = Number.isFinite(opts.upAxis) ? opts.upAxis : 1;
  const rand = rng(seed);

  const n = Math.floor(xyz.length / 3);
  if (n < 24) {
    return { ok: false, y: 0, normal: [0, 1, 0], inliers: 0, inlierRatio: 0, residual: 0, residualRatio: 1, iters: 0, sampled: n, reason: `点数不足（${n} < 24）` };
  }
  // 内点统计用抽样子集：1.5M 点跑 240 轮 RANSAC 是数亿次距离，CPU 白烧
  const sample = Math.min(n, Math.max(4000, Math.round(opts.sample ?? 40_000)));
  const idxOf = (r) => Math.min(n - 1, Math.floor(r * n));

  let best = null;
  for (let k = 0; k < iters; k++) {
    const i0 = idxOf(rand());
    const i1 = idxOf(rand());
    const i2 = idxOf(rand());
    if (i0 === i1 || i1 === i2 || i0 === i2) continue;
    const ax = xyz[i1 * 3] - xyz[i0 * 3], ay = xyz[i1 * 3 + 1] - xyz[i0 * 3 + 1], az = xyz[i1 * 3 + 2] - xyz[i0 * 3 + 2];
    const bx = xyz[i2 * 3] - xyz[i0 * 3], by = xyz[i2 * 3 + 1] - xyz[i0 * 3 + 1], bz = xyz[i2 * 3 + 2] - xyz[i0 * 3 + 2];
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    const len = Math.hypot(nx, ny, nz);
    if (!(len > 1e-9)) continue;
    nx /= len; ny /= len; nz /= len;
    const upComp = Math.abs(ny); // upAxis 默认 1（Y 上）
    if (upComp < minUp) continue; // 非水平面：墙 / 斜面不是地面候选
    const d = nx * xyz[i0 * 3] + ny * xyz[i0 * 3 + 1] + nz * xyz[i0 * 3 + 2];

    let inliers = 0;
    let sum = 0;
    let sumUp = 0;
    for (let s = 0; s < sample; s++) {
      const i = idxOf(rand());
      const dist = Math.abs(nx * xyz[i * 3] + ny * xyz[i * 3 + 1] + nz * xyz[i * 3 + 2] - d);
      if (dist <= tol) {
        inliers++;
        sum += dist;
        sumUp += xyz[i * 3 + 1];
      }
    }
    if (inliers < 2) continue;
    const ratio = inliers / sample;
    if (!best || ratio > best.inlierRatio) {
      best = {
        ok: ratio >= minRatio,
        y: sumUp / inliers,
        normal: [nx, ny, nz],
        inliers,
        inlierRatio: ratio,
        residual: sum / inliers,
        iters: k + 1,
        sampled: sample,
        reason: ratio >= minRatio ? 'ok' : `内点率 ${(ratio * 100).toFixed(2)}% < ${(minRatio * 100).toFixed(2)}%`,
      };
    }
  }
  if (!best) {
    return { ok: false, y: 0, normal: [0, 1, 0], inliers: 0, inlierRatio: 0, residual: 0, residualRatio: 1, iters, sampled: sample, reason: '没有近水平平面候选' };
  }
  return { ...best, residualRatio: best.residual / (analyzeCloud(xyz).diagonal || 1) };
}

/**
 * 一站式文件统计（闸门 / 面板 / CLI 共用同一份数字）。
 * @param {Uint8Array} bytes
 * @param {object} [opts] 透传 sanitizePlyBuffer / fitGroundPlane
 * @returns {object} { ok, error?, report, buffer }
 */
export function statsSplatFile(bytes, opts = {}) {
  const head = parsePlyHeader(bytes);
  if (!head.ok) return { ok: false, error: head.error, report: {}, buffer: bytes };
  const san = sanitizePlyBuffer(bytes, opts);
  if (!san.ok) return { ok: false, error: san.error, report: {}, buffer: bytes };
  const pts = readSplatPoints(san.buffer, opts);
  if (!pts.ok) return { ok: false, error: pts.error, report: {}, buffer: san.buffer };
  return {
    ok: true,
    buffer: san.buffer,
    report: {
      format: head.format,
      declared: head.vertexCount,
      kept: san.kept,
      dropped: san.dropped,
      nonFinite: san.nonFinite,
      extreme: san.extreme,
      sanitizeRatio: head.vertexCount ? san.dropped / head.vertexCount : 0,
      sanitized: san.changed,
      sampled: pts.n,
      total: pts.total,
      box: analyzeCloud(pts.xyz),
      ground: fitGroundPlane(pts.xyz, opts),
    },
  };
}


