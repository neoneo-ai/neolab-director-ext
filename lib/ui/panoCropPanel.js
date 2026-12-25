/**
 * 全景框选面板（全景标定 P0-2）：在全景图上拖一个框 = 一台相机。
 *
 * 口径唯一在 src/core/panoMath.js：框 ↔ 机位 ↔ 裁片（cropToCamera / cameraToCrop / cropFromFov）、
 * 地平线闭式拟合（horizonToPitchRoll）、焦距换算（focalMmFromFov）。面板只做三件事：
 *   1. 把拖框得到的**画布坐标**换成全景 uv（displayUvToPanoUv —— 镜像只在这一处进几何）；
 *   2. 把 panoMath 的数字如实写进报告（视场角 / 内参 / 极点 / 地面深度 / 提醒）；
 *   3. 把机位落到 three 相机上（three 的 `fov` 是**垂直**视场角，先由 cropToCamera 给出，
 *      反查现机位时再经 vfovToHfovDeg 换回水平 —— 两次换算都不在面板里写公式）。
 *
 * 底图三个来源（谁都能用，不要求跑过 MoGe）：
 *   · 本地全景图文件（.png/.jpg/.webp，等距柱状 2:1）
 *   · 场地产物里的 image.jpg（MoGe 跑完就有，与点云同源）
 *   · HDRI 背景层的显示轨像素（hdriBackground.displayPixels，压肩/锐化后的那份）
 *
 * 左右口径（uOrigin）：画布把底图**原样**画（画布 x = 来源像素列号），而「列号 = 全景 u 的几分之几」随来源变 ——
 * 位图 / 场地产物 image.jpg 的列号就是全景 u（同起点）；HDRI 显示轨的列号比全景 u 多半圈（背景球的 u 镜像标定）。
 * 拖框进几何前一律过 displayUvToPanoUv 带上这条来源的 u 起点，面板自己不写 1-u / +0.5。
 *
 * 上下口径（flipV）：底图像素第 0 行是天顶还是天底**随来源变** —— 文件框选的 PNG/JPG 走 canvas
 * 解码（顶行先，第 0 行 = 天顶），HDRI 显示轨吃的是 three 解码的贴图数组（`flipY=false`，
 * polyhaven 那类「顶行先写」的扫描线 EXR 解码第 0 行 = 文件末行 = 天底）。所以面板带一枚
 * 「上下翻转」勾选：载图时按像素判据自动置位（panoMath.panoSuggestFlipV，判不出就不猜），
 * 用户可手改并记忆。**只有 HDRI 显示轨这一路默认翻**，其余来源默认不翻。
 *
 * 视口框选：「视口框选」开关把拖框搬到 three 全景画布上（main.js 接管 pointer、冻视角、
 * 出屏幕红框），角点走 panoMath.viewRayToPanoUv → uvCornersToCrop —— 视口那一路**不镜像**
 * （视口看到的就是全景本身），与面板画布的镜像口径是两条，各自收口。
 *
 * 反查（现机位 → 框）按**方向**算：全景只有一个光心（在场地中心），现机位站哪儿不吃全景像素，
 * 吃的是「从场地中心朝这个方向看」的那块 —— 位置不进取景计算，这是全景的几何事实，不是近似。
 */
import {
  PANOMATH_FRAME,
  PANOMATH_U_ORIGIN,
  cameraToCrop,
  cropFromFov,
  cropToCamera,
  displayUvToPanoUv,
  groundDepthM,
  horizonRowsFromPose,
  horizonToPitchRoll,
  normalizeCrop,
  panoSuggestFlipV,
  panoUvToDisplayUv,
  poseFromView,
  unwrapU,
  vfovToHfovDeg,
  viewDirFromYawPitch,
} from '../core/panoMath.js';
import { CALIB_GATE, fovToIntrinsics, lookTarget } from '../core/locationCalib.js';

/** 框选底图的文件框白名单（.exr/.hdr 走「用背景全景」取显示轨像素，不吃文件框） */
export const PANOCROP_ACCEPT = '.png,.jpg,.jpeg,.webp';
/** 裁片像素档（上限比 panoMath.PANOMATH_FRAME 的 4096 收紧，浏览器拖框不吃 4K 内参） */
export const PANOCROP_SIZES = [256, 512, 1024, 2048];
/** 常用画幅（label + 宽高比）：「按 fov 建框」的 aspect 与裁片宽高同源，不在两处记 */
export const PANOCROP_ASPECTS = [
  { label: '16:9', aspect: 16 / 9 },
  { label: '4:3', aspect: 4 / 3 },
  { label: '1:1', aspect: 1 },
  { label: '2.39:1', aspect: 2.39 },
  { label: '9:16', aspect: 9 / 16 },
];
/** 底图 u 起点口径（与 panoMath.PANOMATH_U_ORIGIN 一一对应；载图按来源自动置位，用户可手改并记忆） */
export const PANOCROP_U_ORIGINS = [
  { value: PANOMATH_U_ORIGIN.pano, label: '同起点（位图 / 场地产物）' },
  { value: PANOMATH_U_ORIGIN.hdri, label: '差半圈（HDRI 显示轨）' },
];
/** 框 → 机位时视线目标的距离（米）：只影响 orbit 的阻尼手感，方向由框说了算 */
export const PANOCROP_TARGET_DISTANCE = 3;
/** 缩略图画布宽（CSS 像素按面板宽定的 600，高按底图 2:1 比例出） */
export const PANOCROP_CANVAS_W = 600;
/** 垂直视场角与像素宽高比差过这些度就提醒（正方形像素下本该为 0） */
export const PANOCROP_VFOV_TOL_DEG = 0.05;

const DEG = 180 / Math.PI;

/* ───────────────────────── 纯函数层（无 DOM，node 单测直接吃） ───────────────────────── */

/**
 * 画布两角点（CSS 像素）→ 全景框选。
 * 起点口径在这里进几何一次：两个角各过 displayUvToPanoUv，再以第一角为锚解缠绕（unwrapU），取 min/max 才是那个框。
 * 画布 x 与全景 u 的对应由第三个参数说了算：{ flipV, uOrigin }（这条来源的像素行序与 u 起点）。
 * @param {object} drag { x0, y0, x1, y1 }（画布坐标，允许任意方向拖）
 * @param {object} size { width, height }（画布宽高）
 * @param {object} [o] { flipV = false, uOrigin = 0 }
 * @returns {object} { u0,v0,u1,v1,uSpan,vSpan }（pano-u，v=0 天顶）
 */
export function cropFromDrag(drag, size, o = {}) {
  const w = Number(size?.width);
  const h = Number(size?.height);
  if (!(w > 0) || !(h > 0)) throw new Error(`cropFromDrag 需要画布宽高 > 0，收到 ${size?.width} / ${size?.height}`);
  const { x0, y0, x1, y1 } = drag ?? {};
  if (![x0, y0, x1, y1].every(Number.isFinite)) {
    throw new Error(`cropFromDrag 需要有限的 x0/y0/x1/y1，收到 ${JSON.stringify(drag)}`);
  }
  const [ua, va] = displayUvToPanoUv(x0 / w, y0 / h, o);
  const [ub0, vb] = displayUvToPanoUv(x1 / w, y1 / h, o);
  const ub = unwrapU(ub0, ua); // 拖框跨过接缝（画布上从 0.99 拖到 0.01）→ 以第一角为锚解缠绕
  return normalizeCrop({
    u0: Math.min(ua, ub),
    v0: Math.min(va, vb),
    u1: Math.max(ua, ub),
    v1: Math.max(va, vb),
  });
}

/**
 * 全景框 → 画布矩形（显示坐标，可多段）。
 * 起点偏移 + 跨接缝都在这里收口：u 跨度 1 = 整圈 → 一整条；框跨过画布右缘 → 左右两段。
 * @param {object} crop { u0,v0,u1,v1 }
 * @param {object} size { width, height }
 * @param {object} [o] { flipV = false, uOrigin = 0 }
 * @returns {object[]} [{ x0,y0,x1,y1 }]（画布坐标）
 */
export function cropRectsOnCanvas(crop, size, o = {}) {
  const w = Number(size?.width);
  const h = Number(size?.height);
  if (!(w > 0) || !(h > 0)) throw new Error(`cropRectsOnCanvas 需要画布宽高 > 0，收到 ${size?.width} / ${size?.height}`);
  const c = normalizeCrop(crop);
  /* 上下也走同一对口径函数（flipV 决定画布顶行是天顶还是天底），这里不写第二份 1-v。
     两个 v 各自换算再取 min/max —— flipV 时全景的 v0 落在画布下方，取完才是画布口径的矩形 */
  const yA = panoUvToDisplayUv(0, c.v0, o)[1] * h;
  const yB = panoUvToDisplayUv(0, c.v1, o)[1] * h;
  const y0 = Math.min(yA, yB);
  const y1 = Math.max(yA, yB);
  if (c.uSpan >= 0.999999999999) return [{ x0: 0, y0, x1: w, y1 }]; // 整圈
  /* 起点偏移只走 panoUvToDisplayUv（它的逆）：从画布上的左端 da 向右量 uSpan，越过右缘就拆两段 */
  const da = ((panoUvToDisplayUv(c.u0, 0, o)[0] % 1) + 1) % 1;
  const hi = da + c.uSpan;
  if (hi <= 1) return [{ x0: da * w, y0, x1: hi * w, y1 }];
  return [
    { x0: da * w, y0, x1: w, y1 }, // 跨过画布右缘（全景接缝）→ 右段
    { x0: 0, y0, x1: (hi - 1) * w, y1 }, // 绕回来的左段
  ];
}


/**
 * 全景框 → 面板读数（一切数字来自 panoMath / locationCalib，面板不重算）。
 * 失败（fov 越界、框退化）不抛，返回 { ok:false, error } 给面板如实上屏。
 * @param {object} crop { u0,v0,u1,v1 }
 * @param {object} [o] { width=1024, height=512, rotationY=0, cameraHeightM=null }
 * @returns {object} { ok, error?, cam?, ground, notes:string[] }
 */
export function cropReadout(crop, o = {}) {
  const width = Number(o.width ?? 1024);
  const height = Number(o.height ?? 512);
  let cam = null;
  try {
    cam = cropToCamera(crop, { width, height, rotationY: o.rotationY ?? 0 });
  } catch (err) {
    return { ok: false, error: String(err?.message ?? err), notes: [] };
  }
  const notes = [];
  if (cam.wide) {
    notes.push(`水平视场角 ${cam.fovXDeg.toFixed(1)}° > ${CALIB_GATE.wideFovDeg}°：针孔内参开始失真，裁片要带畸变模型`);
  }
  if (cam.vfovConsistencyDeg > PANOCROP_VFOV_TOL_DEG) {
    notes.push(
      `垂直视场角与像素宽高比不吻合 ${cam.vfovConsistencyDeg.toFixed(3)}°：裁片宽高比应取 ${cam.aspectRequired.toFixed(4)}（越裁越糊的源头就在这）`,
    );
  }
  if (cam.poles.zenith) notes.push('框盖住天顶：整圈经线在极点收敛，这块裁片撕开');
  if (cam.poles.nadir) notes.push('框盖住天底：地面在极点处是整圈，这块裁片撕开');
  const h = Number(o.cameraHeightM);
  const ground = Number.isFinite(h) && h > 0
    ? groundDepthM({ cameraHeightM: h, elevationDeg: cam.pitchDeg })
    : { ok: false, slantM: Infinity, horizontalM: Infinity, reason: '未给相机离地高度（米）' };
  return { ok: true, cam, ground, notes };
}

/**
 * 全景框 → 场景机位（three 相机吃**垂直** fov，位置在场地中心正上方 cameraHeightM）。
 * @param {object} crop { u0,v0,u1,v1 }
 * @param {object} [o] { width=1024, height=512, rotationY=0, cameraHeightM=1.6, targetDistance=PANOCROP_TARGET_DISTANCE }
 * @returns {object} { camera:[x,y,z], target:[x,y,z], fovDeg, fovXDeg, yawDeg, pitchDeg, focalMm }
 */
export function viewFromCrop(crop, o = {}) {
  const width = Number(o.width ?? 1024);
  const height = Number(o.height ?? 512);
  const cam = cropToCamera(crop, { width, height, rotationY: o.rotationY ?? 0 });
  const hh = Number.isFinite(o.cameraHeightM) ? Number(o.cameraHeightM) : 1.6;
  const dist = Number.isFinite(o.targetDistance) ? Number(o.targetDistance) : PANOCROP_TARGET_DISTANCE;
  const position = [0, hh, 0];
  return {
    camera: position,
    target: lookTarget(position, cam.viewDirection, dist),
    fovDeg: cam.fovYDeg, // three 的 fov 是垂直的，这里给的就是它
    fovXDeg: cam.fovXDeg,
    yawDeg: cam.yawDeg,
    pitchDeg: cam.pitchDeg,
    focalMm: cam.focalMm,
  };
}

/**
 * 现机位 → 它吃哪块全景（反查）。
 * 方向口径：three 的 fov（垂直）→ vfovToHfovDeg → fovToIntrinsics → cameraToCrop，
 * 每一步都交现成函数，**位置不参与**（全景只有一个光心，取景由方向说了算）。
 * @param {object} view { camera:[x,y,z], target:[x,y,z], fovDeg }
 * @param {object} [o] { width=1024, height=512, rotationY=0, step=2 }
 * @returns {object} cameraToCrop 的产物（uRange/vRange/fovXDeg/fovYDeg/poles/wrapCrossed）
 */
export function cropFromView(view, o = {}) {
  const width = Number(o.width ?? 1024);
  const height = Number(o.height ?? 512);
  const pos = view?.camera;
  const tgt = view?.target;
  if (![pos?.[0], pos?.[1], pos?.[2], tgt?.[0], tgt?.[1], tgt?.[2]].every(Number.isFinite)) {
    throw new Error(`cropFromView 需要 camera 与 target 两个 [x,y,z]，收到 ${JSON.stringify(view)}`);
  }
  const fovDeg = Number(view.fovDeg);
  if (!Number.isFinite(fovDeg) || fovDeg <= 1 || fovDeg >= 180) {
    throw new Error(`cropFromView 需要 1<fovDeg<180（three 相机 fov），收到 ${view.fovDeg}`);
  }
  const d = [tgt[0] - pos[0], tgt[1] - pos[1], tgt[2] - pos[2]];
  const len = Math.hypot(d[0], d[1], d[2]);
  if (!(len > 0)) throw new Error('cropFromView 视线退化（camera 与 target 重合）');
  const dir = [d[0] / len, d[1] / len, d[2] / len];
  const hfovDeg = vfovToHfovDeg(fovDeg, width / height);
  const res = cameraToCrop(
    {
      pose: poseFromView(dir),
      intrinsics: fovToIntrinsics(hfovDeg, width, height),
      width,
      height,
      rotationY: o.rotationY ?? 0,
    },
    { width, height, step: o.step ?? 2 },
  );
  // 附带机位角度：直接取 cameraToCrop 的读数（yaw/pitch 口径唯一在 panoMath，画地平线 overlay 要 pitch）
  return {
    ...res,
    viewDirection: dir,
  };
}

/**
 * 机位姿态 → 画布上的地平线折线（正演：horizonRowsFromPose 逐列一行号，起点偏移与行序翻转
 * 走同一条 panoUvToDisplayUv —— 与拖框/画框同一口径，折线才不会跟框对不上）。
 * @param {object} o { width, height, pitchDeg=0, rollDeg=0, flipV=false, uOrigin=0 }（width/height = 画布宽高）
 * @returns {Array<[number, number]>} 画布坐标点（逐列，共 width 个）
 */
export function horizonPolyline({ width, height, pitchDeg = 0, rollDeg = 0, ...o }) {
  const w = Math.round(Number(width));
  const h = Math.round(Number(height));
  if (!(w > 0) || !(h > 0)) throw new Error(`horizonPolyline 需要画布宽高 > 0，收到 ${width} / ${height}`);
  const rows = horizonRowsFromPose({ width: w, pitchDeg, rollDeg });
  const pts = new Array(w);
  for (let col = 0; col < w; col++) {
    const [du, dv] = panoUvToDisplayUv((col + 0.5) / w, rows[col], o);
    pts[col] = [du * w, dv * h];
  }
  return pts;
}

/**
 * 画布上描的地平线采样点 → 机位俯仰/翻滚（闭式最小二乘，闸门在 panoMath）。
 * @param {Array<{x:number,y:number}>} points 画布坐标
 * @param {object} size { width, height } 画布宽高
 * @param {object} [opts] horizonToPitchRoll 的闸门覆盖
 * @param {object} [o] { flipV = false }
 * @returns {object} horizonToPitchRoll 的产物
 */
export function horizonFitFromCanvas(points, size, opts = null, o = {}) {
  const w = Number(size?.width);
  const h = Number(size?.height);
  if (!(w > 0) || !(h > 0)) throw new Error(`horizonFitFromCanvas 需要画布宽高 > 0，收到 ${size?.width} / ${size?.height}`);
  const samples = (points ?? []).map((p) => {
    const [u, v] = displayUvToPanoUv(p.x / w, p.y / h, o);
    return { u, v };
  });
  return horizonToPitchRoll(samples, opts ?? {});
}

/** 数字格式化（报告里所有度数/米数统一两位，非有限给 '—'，不许出现 NaN） */
const fmt2 = (v) => (Number.isFinite(v) ? v.toFixed(2) : '—');
const fmt4 = (v) => (Number.isFinite(v) ? v.toFixed(4) : '—');

/* ───────────────────────── DOM 面板层 ───────────────────────── */

/**
 * 面板挂载（与场地 / 参考图面板同一套 DOM 约定：root 出结构、按钮在工具栏、互斥由 controls.js 盯 class）。
 * @param {object} o {
 *   root, btn,
 *   getCamera: () => THREE.PerspectiveCamera（three 相机本体）,
 *   getOrbit: () => OrbitControls-like（有 target / update）,
 *   getHdriBg: () => createHdriBackground 返回值 | null（「用背景全景」取显示轨像素）,
 *   getLocationImport: () => createLocationImport 返回值 | null（底图 image.jpg + 标定 rotationY）,
 *   onViewportPick: (on:boolean) => void（「视口框选」开关通知 main 接管渲染画布的 pointer）,
 *   toast: (msg) => void
 * }
 * @returns {object} { refresh, syncFromCalibration, setCrop, applyCrop, reverseLookup, clear,
 *                     fitHorizon, applyHorizon, loadSourceFromFile, loadSourceFromDataUrl,
 *                     setFlipV, setViewPick, viewPickCrop, info }
 */
export function createPanoCropPanel({
  root,
  btn = null,
  getCamera = () => null,
  getOrbit = () => null,
  getHdriBg = () => null,
  getLocationImport = () => null,
  onViewportPick = () => {},
  toast = () => {},
}) {
  root.innerHTML = `
    <div class="pcp-head">
      <span class="pcp-title">全景框选 → 机位</span>
      <span class="pcp-meta" id="pcpSource">无底图</span>
    </div>
    <div class="pcp-head">
      <input type="file" id="pcpFile" accept="${PANOCROP_ACCEPT}" hidden />
      <button id="pcpPick" title="选一张等距柱状全景图（2:1）当底图">选全景图</button>
      <button id="pcpFromPano" title="用「场地资产」装过的全景产物里的 image.jpg（与点云同源）">用场地产物</button>
      <button id="pcpFromHdri" title="用 HDRI 背景层的显示轨像素当底图（与视口里看到的全景同一份）">用背景全景</button>
    </div>
    <canvas id="pcpCanvas" width="${PANOCROP_CANVAS_W}" height="${PANOCROP_CANVAS_W / 2}"></canvas>
    <div class="pcp-grid">
      <label>裁片宽<input id="pcpW" type="number" step="64" min="8" value="1024" /></label>
      <label>裁片高<input id="pcpH" type="number" step="64" min="8" value="512" /></label>
      <label>全景朝向(度)<input id="pcpYaw" type="number" step="5" value="0" /></label>
      <label>机位高(米)<input id="pcpCamH" type="number" step="0.05" min="0.05" value="1.6" /></label>
      <label>画幅<select id="pcpAspect"></select></label>
      <label>fov X(度)<input id="pcpFov" type="number" step="5" min="2" max="179" value="60" /></label>
    </div>
    <div class="pcp-head">
      <button id="pcpFovBox" title="以框中心为视线、按 fov 与画幅建框（cropFromFov 的精确逆）">按 fov 建框</button>
      <button id="pcpApply" title="把框写成场景机位（three 相机吃垂直 fov）">框 → 机位</button>
      <button id="pcpReverse" title="现机位吃哪块全景（按方向反查）">反查现机位</button>
      <button id="pcpViewPick" title="到 three 全景画布里拖框（拖拽期间视角冻住，松手落框；视口那一路不镜像）">视口框选</button>
      <button id="pcpClear" title="清框 / 清描点">清</button>
    </div>
    <div class="pcp-head">
      <label class="pcp-check"><input type="checkbox" id="pcpHorizonMode" />描地平线</label>
      <label class="pcp-check"><input type="checkbox" id="pcpShowHorizon" checked />画地平线</label>
      <label class="pcp-check" title="底图像素第 0 行是天底时勾上（HDRI 显示轨就是这种行序）。载图时会按像素判据自动置位，判不出就不动">
        <input type="checkbox" id="pcpFlipV" />上下翻转
      </label>
      <label class="pcp-check" title="底图像素列号与全景 u 的起点关系：位图 / 场地产物 image.jpg = 同起点；HDRI 显示轨 = 差半圈（背景球标定口径）。载图按来源自动置位，手改会记忆">
        底图u起点<select id="pcpUOrigin"></select>
      </label>
      <button id="pcpHorizonApply" title="把拟合出的 pitch 写成机位俯角（保持现偏航）">地平线 → 机位</button>
    </div>
    <pre class="pcp-report" id="pcpReport">拖一个框开始。</pre>`;

  const $ = (id) => root.querySelector(`#${id}`);
  const canvas = $('pcpCanvas');
  const ctx = canvas.getContext('2d');
  const reportEl = $('pcpReport');
  const sourceEl = $('pcpSource');
  const fileInput = $('pcpFile');
  const fields = {
    w: $('pcpW'), h: $('pcpH'), yaw: $('pcpYaw'), camH: $('pcpCamH'), aspect: $('pcpAspect'), fov: $('pcpFov'),
  };
  const checks = {
    horizonMode: $('pcpHorizonMode'),
    showHorizon: $('pcpShowHorizon'),
    flipV: $('pcpFlipV'),
    uOrigin: $('pcpUOrigin'),
  };
  const viewPickBtn = $('pcpViewPick');

  /** 上下翻转的记忆（localStorage 关掉/隐私模式炸了就当没记忆，不许把面板带崩） */
  const FLIPV_KEY = 'panocrop.flipV';
  const readFlipV = () => {
    try {
      const v = localStorage.getItem(FLIPV_KEY);
      return v === null ? null : v === '1';
    } catch {
      return null;
    }
  };
  const writeFlipV = (on) => {
    try {
      localStorage.setItem(FLIPV_KEY, on ? '1' : '0');
    } catch { /* 存不下就用当场状态 */ }
  };
  /** u 起点的记忆（同上口径：存不下就用当场状态） */
  const UORIGIN_KEY = 'panocrop.uOrigin';
  const readUOrigin = () => {
    try {
      const v = localStorage.getItem(UORIGIN_KEY);
      const n = Number(v);
      return v === null || !Number.isFinite(n) ? null : n;
    } catch {
      return null;
    }
  };
  const writeUOrigin = (origin) => {
    try {
      localStorage.setItem(UORIGIN_KEY, String(origin));
    } catch { /* 存不下就用当场状态 */ }
  };

  PANOCROP_ASPECTS.forEach((a) => {
    const opt = document.createElement('option');
    opt.value = String(a.aspect);
    opt.textContent = a.label;
    fields.aspect.appendChild(opt);
  });
  fields.aspect.value = String(PANOCROP_ASPECTS[0].aspect);
  PANOCROP_U_ORIGINS.forEach((o) => {
    const opt = document.createElement('option');
    opt.value = String(o.value);
    opt.textContent = o.label;
    checks.uOrigin.appendChild(opt);
  });

  /** 面板状态：source = 底图；crop = 拖出来的框；boxFromCamera = 反查框；horizon = 描点与拟合 */
  const st = {
    source: null, // { label, width, height, drawable, rowOrderHint }
    crop: null,
    boxFromCamera: null,
    horizonPoints: [],
    horizonFit: null,
    lastView: null, // 最近一次写进场景的机位（画地平线 overlay 用）
    lastError: null,
    /** 上下口径：true = 这条来源的像素第 0 行是天底（HDRI 显示轨）；记忆优先于自动判定 */
    flipV: readFlipV() ?? false,
    flipManual: readFlipV() !== null, // 用户手改过 → 载图时不覆盖他的选择
    flipSuggest: null, // 最近一次 panoSuggestFlipV 的读数（报告里出出处）
    /** 左右口径：底图列号 → 全景 u 的起点偏移（PANOMATH_U_ORIGIN）；记忆优先于按来源自动置位 */
    sourceKind: null, // 'pano' | 'hdri'（最近一次载图是哪条来源）
    uOrigin: readUOrigin() ?? PANOMATH_U_ORIGIN.pano,
    uOriginManual: readUOrigin() !== null,
    viewPick: false, // 「视口框选」开关
  };
  checks.flipV.checked = st.flipV;
  checks.uOrigin.value = String(st.uOrigin);

  const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
  const plateSize = () => ({
    width: Math.max(PANOMATH_FRAME.minPx, Math.round(num(fields.w.value, 1024))),
    height: Math.max(PANOMATH_FRAME.minPx, Math.round(num(fields.h.value, 512))),
  });
  /** 面板吃度数、core 吃弧度（rotationY 与 buildCalibration.rotationY 同一口径） */
  const rotationYRad = () => num(fields.yaw.value, 0) / DEG;
  const cameraHeightM = () => num(fields.camH.value, 1.6);
  const canvasSize = () => ({ width: canvas.width, height: canvas.height });
  /** 画布 ↔ 全景的口径（面板唯一的 flipV / uOrigin 出口，逐函数传进去，不在别处写 1-v / 1-u / +0.5） */
  const uvOpts = () => ({ flipV: st.flipV, uOrigin: st.uOrigin });

  /** 画布尺寸跟底图走（宽固定，高按底图宽高比；底图换了就重开） */
  function syncCanvasSize() {
    const src = st.source;
    const w = PANOCROP_CANVAS_W;
    const h = src ? Math.max(1, Math.round((w * src.height) / src.width)) : Math.round(w / 2);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    return canvasSize();
  }

  function draw() {
    const size = syncCanvasSize();
    const w = size.width;
    const h = size.height;
    ctx.fillStyle = '#101218';
    ctx.fillRect(0, 0, w, h);
    if (st.source?.drawable) {
      ctx.imageSmoothingQuality = 'high';
      /* 上下翻转只翻绘制变换（不复制像素）：底行先的来源（HDRI 显示轨）第 0 行是天底，
         画在画布顶就倒了，翻变换把天顶摆到画布顶 —— 与 panoUvToDisplayUv 同一口径 */
      if (st.flipV) {
        ctx.save();
        ctx.translate(0, h);
        ctx.scale(1, -1);
        ctx.drawImage(st.source.drawable, 0, 0, w, h);
        ctx.restore();
      } else {
        ctx.drawImage(st.source.drawable, 0, 0, w, h);
      }
    } else {
      ctx.fillStyle = '#7a8090';
      ctx.font = '13px system-ui, sans-serif';
      ctx.fillText('先选一张等距柱状全景图（2:1），或从场地资产 / HDRI 背景取图', 14, h / 2);
    }
    /* 网格：u 八等分、v 四等分 + 地平线基准行 v=0.5（水平相机的地平线就在这） */
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255,255,255,0.15)';
    for (let i = 1; i < 8; i++) {
      const x = (w * i) / 8;
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h); ctx.stroke();
    }
    for (let i = 1; i < 4; i++) {
      const y = (h * i) / 4;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(w, y); ctx.stroke();
    }
    ctx.strokeStyle = 'rgba(255,255,255,0.4)';
    ctx.beginPath(); ctx.moveTo(0, h / 2); ctx.lineTo(w, h / 2); ctx.stroke();

    /* 地平线 overlay：按最近一次写进场景的机位俯仰正演（闭式，panoMath.horizonRowsFromPose） */
    if (checks.showHorizon.checked && st.lastView) {
      ctx.strokeStyle = 'rgba(96,196,255,0.95)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      horizonPolyline({
        width: w,
        height: h,
        pitchDeg: st.lastView.pitchDeg,
        rollDeg: st.lastView.rollDeg ?? 0,
        flipV: st.flipV,
        uOrigin: st.uOrigin,
      }).forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.stroke();
      ctx.lineWidth = 1;
    }

    /* 反查框（现机位吃的那块，虚线）→ 拖框（实线）逐段画（跨接缝自动拆两段） */
    const paintRects = (crop, stroke, dash) => {
      ctx.strokeStyle = stroke;
      ctx.setLineDash(dash);
      cropRectsOnCanvas(crop, size, uvOpts()).forEach((r) => {
        ctx.strokeRect(r.x0 + 0.5, r.y0 + 0.5, Math.max(1, r.x1 - r.x0), Math.max(1, r.y1 - r.y0));
      });
      ctx.setLineDash([]);
    };
    if (st.boxFromCamera) paintRects(st.boxFromCamera, 'rgba(255,213,74,0.95)', [6, 4]);
    if (st.crop) paintRects(st.crop, 'rgba(255,86,86,0.95)', []);

    /* 地平线描点 */
    ctx.fillStyle = 'rgba(96,196,255,1)';
    st.horizonPoints.forEach((p) => {
      ctx.beginPath();
      ctx.arc(p.x, p.y, 3, 0, Math.PI * 2);
      ctx.fill();
    });
  }

  function renderReport() {
    const lines = [];
    lines.push(st.source ? `底图 ${st.source.label}（${st.source.width}×${st.source.height}）` : '底图：无');
    const { width, height } = plateSize();
    lines.push(`裁片 ${width}×${height}px · 全景朝向 ${num(fields.yaw.value, 0).toFixed(1)}° · 机位高 ${cameraHeightM().toFixed(2)}m`);
    lines.push(
      `上下 ${st.flipV ? '翻（底行先：像素末行当天顶，HDRI 显示轨就吃这一档）' : '正（顶行先：像素第 0 行当天顶）'}` +
      ` · ${st.flipManual ? '手动设定（已记忆）' : '自动判定'}` +
      (st.flipSuggest ? ` · 判据 ${st.flipSuggest.reason}` : ''),
    );
    lines.push(
      `u 起点 ${st.uOrigin === PANOMATH_U_ORIGIN.hdri ? '差半圈（HDRI 显示轨：列号 = 全景 u + 0.5）' : '同起点（列号 = 全景 u）'}` +
      ` · ${st.uOriginManual ? '手动设定（已记忆）' : `按来源自动（${st.sourceKind ?? '未载底图'}）`}`,
    );
    if (st.viewPick) lines.push('视口框选：开 —— 在 three 画布里拖框（拖拽期间视角冻住），松手落框');
    if (!st.crop) {
      lines.push('框：无 —— 在图上拖一个框，或「按 fov 建框」/「反查现机位」');
    } else {
      const r = cropReadout(st.crop, { width, height, rotationY: rotationYRad(), cameraHeightM: cameraHeightM() });
      if (!r.ok) {
        lines.push(`框不合法：${r.error}`);
      } else {
        const c = r.cam;
        const i = c.intrinsics;
        lines.push(
          `fov ${c.fovXDeg.toFixed(2)}° × ${c.fovYDeg.toFixed(2)}° · 画幅 ${c.aspectRequired.toFixed(4)} · ${c.focalMm.toFixed(1)}mm(等效)`,
        );
        lines.push(`内参 ${i.model} fx=${i.fx.toFixed(1)} fy=${i.fy.toFixed(1)} cx=${i.cx.toFixed(1)} cy=${i.cy.toFixed(1)} · vfov 吻合 ${c.vfovConsistencyDeg.toFixed(3)}°`);
        lines.push(`姿态 yaw ${c.yawDeg.toFixed(2)}° · pitch ${c.pitchDeg.toFixed(2)}° · roll ${c.rollDeg}`);
        lines.push(
          `框 u ${fmt4(c.crop.u0)}→${fmt4(c.crop.u1)}（跨度 ${fmt4(c.crop.uSpan)}）· v ${fmt4(c.crop.v0)}→${fmt4(c.crop.v1)}（跨度 ${fmt4(c.crop.vSpan)}）`,
        );
        lines.push(
          r.ground.ok
            ? `地面（离地 ${cameraHeightM().toFixed(2)}m）：斜距 ${fmt2(r.ground.slantM)}m · 水平距 ${fmt2(r.ground.horizontalM)}m`
            : `地面：${r.ground.reason}`,
        );
        r.notes.forEach((n) => lines.push(`提醒 · ${n}`));
      }
    }
    if (st.boxFromCamera) {
      const b = st.boxFromCamera;
      lines.push(
        `现机位吃这块：u ${fmt4(b.uRange[0])}→${fmt4(b.uRange[1])} · v ${fmt4(b.vRange[0])}→${fmt4(b.vRange[1])} · fovX ${b.fovXDeg.toFixed(2)}° · 跨接缝 ${b.wrapCrossed ? '是' : '否'} · 极点 ${b.poles.zenith ? '天顶' : ''}${b.poles.nadir ? '/天底' : ''}${!b.poles.zenith && !b.poles.nadir ? '无' : ''}`,
      );
    }
    if (st.horizonFit) {
      const f = st.horizonFit;
      lines.push(
        f.ok
          ? `地平线拟合（${f.n} 点）：pitch ${fmt2(f.pitchDeg)}° · roll ${f.rollDeg === null ? `不可辨识（${f.reason}）` : fmt2(f.rollDeg) + '°'} · 残差 ${fmt2(f.residualDeg)}° · 方位跨度 ${fmt2(f.azimuthSpreadDeg)}°`
          : `地平线拟合失败：${f.reason}`,
      );
    }
    if (st.lastView) {
      const v = st.lastView;
      lines.push(
        `已写机位 pos [${v.camera.map((x) => fmt2(x)).join(', ')}] · 视线 yaw ${fmt2(v.yawDeg)}° pitch ${fmt2(v.pitchDeg)}° · 垂直 fov ${fmt2(v.fovDeg)}°`,
      );
    }
    if (st.lastError) lines.push(`失败：${st.lastError}`);
    reportEl.textContent = lines.join('\n');
    sourceEl.textContent = st.source ? `${st.source.width}×${st.source.height}` : '无底图';
  }

  function refresh() {
    draw();
    renderReport();
  }

  /* ── 底图来源（文件框 / 场地产物 image.jpg / HDRI 显示轨像素 / dataURL 调试口子）── */
  /**
   * 载图后按来源置 u 起点口径：位图/产物 = 同起点，HDRI 显示轨 = 差半圈。
   * 用户手改过（st.uOriginManual）就不覆盖，只记来源；返回「口径变了没有」供 toast 说清。
   */
  function applySourceOrigin(kind) {
    st.sourceKind = kind;
    const origin = PANOMATH_U_ORIGIN[kind] ?? PANOMATH_U_ORIGIN.pano;
    if (st.uOriginManual) return null;
    const changed = st.uOrigin !== origin;
    st.uOrigin = origin;
    checks.uOrigin.value = String(origin);
    return changed ? origin : null;
  }

  async function loadSourceFromFile(file, { silent = false } = {}) {
    if (!file) return { ok: false, error: '没选文件' };
    if (!String(file.type).startsWith('image/')) return { ok: false, error: `「${file.name}」不是图片` };
    let bitmap;
    try {
      bitmap = await createImageBitmap(file);
    } catch (err) {
      return {
        ok: false,
        error: `解码失败：${err?.message ?? err}（.exr / .hdr 浏览器原生解不了 —— 走 HDRI 背景层，再用「用背景全景」）`,
      };
    }
    st.source = { label: file.name, width: bitmap.width, height: bitmap.height, drawable: bitmap };
    st.horizonPoints = [];
    st.horizonFit = null;
    st.lastError = null;
    const originSet = applySourceOrigin('pano');
    const suggest = suggestFlip();
    refresh();
    if (!silent) {
      toast(
        `底图已换：${file.name}（${bitmap.width}×${bitmap.height}）` +
        (originSet !== null ? ' · 列号=全景 u（同起点）' : '') +
        (suggest?.flipV === true && !st.flipManual ? ' · 判为底行先，已自动上下翻转' : ''),
      );
    }
    return { ok: true, source: { label: file.name, width: bitmap.width, height: bitmap.height }, flipSuggest: suggest };
  }

  /** HDRI 显示轨像素 → 底图（core 已把 half 档压成 8bit RGBA，这里只管摆上画布） */
  function loadSourceFromPixels(px, label = null) {
    if (!px?.data || !(px.width > 0) || !(px.height > 0)) return { ok: false, error: '显示轨像素为空' };
    const off = document.createElement('canvas');
    off.width = px.width;
    off.height = px.height;
    off.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(px.data), px.width, px.height), 0, 0);
    st.source = { label: label ?? px.label ?? '背景全景（显示轨）', width: px.width, height: px.height, drawable: off };
    st.lastError = null;
    const originSet = applySourceOrigin('hdri');
    /* 行序**不用判**：显示轨是自家管线出的（照明轨解码 → 缩放/压肩 → 显示轨，索引序 0 行 = 脚下），
       与「panoMath 的 HDRI 显示口径（flipV=true）」是同一条事实。亮度/色调判据只给来路不明的位图用 ——
       真 HDRI 里天空与地面一样亮的图不少，判据在那儿会翻错（判错就是整张图上下颠倒，框全落反）。
       用户手勾过（flipManual）就不覆盖他的选择。 */
    const suggest = {
      flipV: true,
      reason: '来源行序已知：显示轨管线 0 行 = 脚下（HDRI 显示口径 flipV=true，不判不猜）',
    };
    st.flipSuggest = suggest;
    if (!st.flipManual) {
      st.flipV = true;
      checks.flipV.checked = true;
    }
    refresh();
    return {
      ok: true,
      source: { label: st.source.label, width: px.width, height: px.height, bits: px.bits },
      flipV: st.flipV,
      flipSuggest: suggest,
      uOrigin: st.uOrigin,
      uOriginChanged: originSet !== null,
    };
  }

  /** 测试 / 调试口子：dataURL → 底图（e2e 不必真点文件框） */
  async function loadSourceFromDataUrl(url, label = 'dataURL') {
    const img = new Image();
    await new Promise((res, rej) => {
      img.onload = res;
      img.onerror = () => rej(new Error('底图解码失败'));
      img.src = url;
    });
    const off = document.createElement('canvas');
    off.width = img.naturalWidth;
    off.height = img.naturalHeight;
    off.getContext('2d').drawImage(img, 0, 0);
    st.source = { label, width: off.width, height: off.height, drawable: off };
    st.lastError = null;
    applySourceOrigin('pano');
    const suggest = suggestFlip();
    refresh();
    if (suggest?.flipV === true && !st.flipManual) toast('底图判为底行先（下面更像天空）→ 已自动上下翻转，要改就取消勾「上下翻转」');
    return { ok: true, source: { label, width: off.width, height: off.height }, flipSuggest: suggest };
  }

  /**
   * 载图后判上下（flipV 自动置位）：底图缩到 FLIP_SUGGEST_W 宽以内跑 panoMath.panoSuggestFlipV。
   * 判据是「天空侧更蓝、更亮、更平」的三面统计，**不是精确判据** —— 读数连出处一起进报告，
   * 判不出（flipV=null）就不动现状；用户手改过（st.flipManual）就只出读数、不覆盖他的选择。
   */
  const FLIP_SUGGEST_W = 512;
  function suggestFlip() {
    const src = st.source;
    if (!src?.drawable) return null;
    const w = Math.min(FLIP_SUGGEST_W, src.width);
    const h = Math.max(1, Math.round((w * src.height) / src.width));
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const cx = c.getContext('2d');
    cx.drawImage(src.drawable, 0, 0, w, h);
    let d = null;
    try {
      d = cx.getImageData(0, 0, w, h).data;
    } catch {
      return null; // 画布被跨源像素污染读不到 —— 判不了就不猜，报告里不出判据
    }
    const s = panoSuggestFlipV({ data: d, width: w, height: h, channels: 4 });
    st.flipSuggest = s;
    if (st.flipManual) return s;
    if (s.flipV !== null && s.flipV !== st.flipV) {
      st.flipV = s.flipV;
      checks.flipV.checked = s.flipV;
    }
    return s;
  }

  /* ── 机位读写（three 相机：位置 / 垂直 fov / orbit 目标）── */
  function liveView() {
    const cam = getCamera();
    const orbit = getOrbit();
    if (!cam?.position || !orbit?.target) return null;
    return { camera: cam.position.toArray(), target: orbit.target.toArray(), fovDeg: cam.fov };
  }

  function applyCrop() {
    if (!st.crop) {
      st.lastError = '没有框';
      refresh();
      return { ok: false, error: st.lastError };
    }
    const cam = getCamera();
    const orbit = getOrbit();
    if (!cam || !orbit) {
      st.lastError = '相机未接线';
      refresh();
      return { ok: false, error: st.lastError };
    }
    let view;
    try {
      view = viewFromCrop(st.crop, { ...plateSize(), rotationY: rotationYRad(), cameraHeightM: cameraHeightM() });
    } catch (err) {
      st.lastError = String(err?.message ?? err);
      refresh();
      return { ok: false, error: st.lastError };
    }
    cam.position.set(view.camera[0], view.camera[1], view.camera[2]);
    cam.fov = view.fovDeg; // 垂直视场角（three 的 fov 口径）
    cam.updateProjectionMatrix?.();
    cam.lookAt(view.target[0], view.target[1], view.target[2]);
    orbit.target.set(view.target[0], view.target[1], view.target[2]);
    orbit.update?.();
    st.lastView = { ...view, rollDeg: 0 };
    st.lastError = null;
    refresh();
    toast(
      `机位：yaw ${view.yawDeg.toFixed(1)}° · pitch ${view.pitchDeg.toFixed(1)}° · fovX ${view.fovXDeg.toFixed(1)}°（垂直 ${view.fovDeg.toFixed(1)}°）· ${view.focalMm.toFixed(0)}mm`,
    );
    return { ok: true, view };
  }

  /** 反查现机位（按方向；全景只有一个光心，位置不参与取景） */
  function reverseLookup() {
    const view = liveView();
    if (!view) {
      st.lastError = '相机未接线';
      refresh();
      return { ok: false, error: '相机未接线' };
    }
    try {
      const res = cropFromView(view, { ...plateSize(), rotationY: rotationYRad() });
      // 反查框既要在画布上画（cropRectsOnCanvas 吃 u0/v0/u1/v1），又要在报告里出逐列边界
      // （uRange/vRange/fovXDeg/wrapCrossed/poles）—— 一份对象同时带这两套字段，缺一个就是 undefined 上屏
      st.boxFromCamera = {
        ...res,
        u0: res.uRange[0], v0: res.vRange[0], u1: res.uRange[1], v1: res.vRange[1],
      };
      st.lastView = {
        camera: view.camera, target: view.target, fovDeg: view.fovDeg, fovXDeg: res.fovXDeg,
        yawDeg: res.yawDeg, pitchDeg: res.pitchDeg, rollDeg: 0,
      };
      st.lastError = null;
      refresh();
      return { ok: true, crop: res };
    } catch (err) {
      st.lastError = String(err?.message ?? err);
      refresh();
      return { ok: false, error: st.lastError };
    }
  }

  /** 地平线拟合 → 机位俯角（偏航沿用现机位；roll 只出读数，three 相机 up=+Y，写 roll 要动 camera.up，P0-2 不做） */
  function applyHorizon() {
    const f = st.horizonFit;
    const cam = getCamera();
    const orbit = getOrbit();
    if (!f?.ok) {
      st.lastError = '先描地平线（有效点 ≥2，方位跨度要够）';
      refresh();
      return { ok: false, error: st.lastError };
    }
    if (!cam || !orbit) {
      st.lastError = '相机未接线';
      refresh();
      return { ok: false, error: st.lastError };
    }
    const yawDeg = st.lastView?.yawDeg ?? 0;
    const dir = viewDirFromYawPitch(yawDeg, f.pitchDeg);
    const position = [0, cameraHeightM(), 0];
    const target = lookTarget(position, dir, PANOCROP_TARGET_DISTANCE);
    cam.position.set(position[0], position[1], position[2]);
    cam.lookAt(target[0], target[1], target[2]);
    orbit.target.set(target[0], target[1], target[2]);
    orbit.update?.();
    st.lastView = { camera: position, target, fovDeg: cam.fov, fovXDeg: null, yawDeg, pitchDeg: f.pitchDeg, rollDeg: f.rollDeg ?? 0 };
    st.lastError = null;
    refresh();
    toast(`机位俯角已按地平线写成 ${f.pitchDeg.toFixed(2)}°（残差 ${f.residualDeg.toFixed(2)}°，roll 只出读数不写相机）`);
    return { ok: true, fit: f, view: st.lastView };
  }

  const fitHorizon = () => {
    st.horizonFit = horizonFitFromCanvas(st.horizonPoints, canvasSize(), null, uvOpts());
    refresh();
    return st.horizonFit;
  };

  /* ── 拖框 / 描点（画布坐标按 CSS 像素 → 画布像素换算，面板窄时缩放也不歪）── */
  const canvasPoint = (ev) => {
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((ev.clientX - rect.left) * canvas.width) / Math.max(1, rect.width),
      y: ((ev.clientY - rect.top) * canvas.height) / Math.max(1, rect.height),
    };
  };
  let dragging = null;
  canvas.addEventListener('pointerdown', (ev) => {
    if (!st.source) {
      toast('先选一张全景底图（选文件 / 用场地产物 / 用背景全景）');
      return;
    }
    const p = canvasPoint(ev);
    if (checks.horizonMode.checked) {
      st.horizonPoints.push(p);
      st.horizonFit = horizonFitFromCanvas(st.horizonPoints, canvasSize(), null, uvOpts());
      st.lastError = null;
      refresh();
      return;
    }
    dragging = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
    // 指针捕获只是手感（拖出画布也不丢事件）；合成事件 / 无活动指针时 setPointerCapture 会抛，
    // 捕获失败不能让整次拖框死在监听器里
    try {
      canvas.setPointerCapture?.(ev.pointerId);
    } catch { /* 捕获不了照常拖 */ }
  });
  canvas.addEventListener('pointermove', (ev) => {
    if (!dragging) return;
    const p = canvasPoint(ev);
    dragging.x1 = p.x;
    dragging.y1 = p.y;
    if (Math.abs(dragging.x1 - dragging.x0) < 2 || Math.abs(dragging.y1 - dragging.y0) < 2) return; // 退化框不上屏
    st.crop = cropFromDrag(dragging, canvasSize(), uvOpts());
    st.boxFromCamera = null;
    st.lastError = null;
    refresh();
  });
  const endDrag = () => { dragging = null; };
  canvas.addEventListener('pointerup', endDrag);
  canvas.addEventListener('pointercancel', endDrag);

  /* ── 控件接线 ── */
  $('pcpPick').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    fileInput.value = ''; // 允许同一个文件连选两次
    if (!f) return;
    const r = await loadSourceFromFile(f);
    if (!r.ok) toast(r.error);
  });
  $('pcpFromPano').addEventListener('click', async () => {
    const f = getLocationImport?.()?.last?.imageFile;
    if (!f) {
      toast('场地资产里没有 image.jpg：先在「场地资产」装一份全景产物（跑 MoGe 的产物自带 image.jpg）');
      return;
    }
    const r = await loadSourceFromFile(f);
    if (!r.ok) toast(r.error);
  });
  $('pcpFromHdri').addEventListener('click', () => {
    const px = getHdriBg?.()?.displayPixels;
    if (!px) {
      toast('背景全景没有显示轨像素：先在 HDRI 背景面板选一张 .exr/.hdr');
      return;
    }
    const r = loadSourceFromPixels(px);
    if (r.ok) toast(`底图已用背景全景 ${px.width}×${px.height}（显示轨 ${px.bits} → 8bit 像素）· 列号 = 全景 u + 0.5（背景球标定口径）`);
    else toast(r.error);
  });
  $('pcpFovBox').addEventListener('click', () => {
    const center = st.crop
      ? { u: (st.crop.u0 + st.crop.u1) / 2, v: (st.crop.v0 + st.crop.v1) / 2 }
      : { u: 0.5, v: 0.5 };
    try {
      st.crop = cropFromFov({
        u: center.u,
        v: center.v,
        fovXDeg: num(fields.fov.value, 60),
        aspect: num(fields.aspect.value, 16 / 9),
      });
      st.boxFromCamera = null;
      st.lastError = null;
      refresh();
    } catch (err) {
      st.lastError = String(err?.message ?? err);
      refresh();
    }
  });
  $('pcpApply').addEventListener('click', () => applyCrop());
  $('pcpReverse').addEventListener('click', () => reverseLookup());
  $('pcpHorizonApply').addEventListener('click', () => applyHorizon());
  $('pcpClear').addEventListener('click', () => {
    st.crop = null;
    st.boxFromCamera = null;
    st.horizonPoints = [];
    st.horizonFit = null;
    st.lastError = null;
    refresh();
  });
  checks.showHorizon.addEventListener('change', () => draw());
  /* 上下翻转：手改即成「手动设定」并记忆（之后载图不再被自动判定覆盖） */
  checks.flipV.addEventListener('change', () => {
    st.flipV = checks.flipV.checked;
    st.flipManual = true;
    writeFlipV(st.flipV);
    refresh();
    toast(st.flipV ? '上下翻转：画布顶行按天底行（底行先的来源）' : '上下翻转：画布顶行按像素第 0 行（顶行先的来源）');
  });
  /* u 起点：手改即成「手动设定」并记忆（之后载图不再被按来源自动置位覆盖） */
  checks.uOrigin.addEventListener('change', () => {
    st.uOrigin = num(checks.uOrigin.value, PANOMATH_U_ORIGIN.pano);
    st.uOriginManual = true;
    writeUOrigin(st.uOrigin);
    refresh();
    toast(
      st.uOrigin === PANOMATH_U_ORIGIN.hdri
        ? 'u 起点：差半圈（底图列号 = 全景 u + 0.5，HDRI 显示轨口径）'
        : 'u 起点：同起点（底图列号 = 全景 u，位图 / 场地产物口径）',
    );
  });
  /* 视口框选：开关只负责通知 main 接管/交还渲染画布（拖框逻辑在 main.js 的 panoCropPick） */
  function setViewPick(on) {
    const next = !!on;
    if (next === st.viewPick) return st.viewPick;
    st.viewPick = next;
    viewPickBtn.classList.toggle('active', next);
    viewPickBtn.textContent = next ? '退出视口框选' : '视口框选';
    try {
      onViewportPick(next);
    } catch (err) {
      st.viewPick = false;
      viewPickBtn.classList.remove('active');
      viewPickBtn.textContent = '视口框选';
      toast(`视口框选接不上：${err?.message ?? err}`);
      refresh();
      return false;
    }
    refresh();
    toast(next ? '视口框选：在 three 画布里按住拖一个框（拖拽期间视角冻住，松手落框）' : '视口框选：退出，视角控制交还');
    return st.viewPick;
  }
  viewPickBtn.addEventListener('click', () => setViewPick(!st.viewPick));
  checks.horizonMode.addEventListener('change', () => {
    if (!checks.horizonMode.checked) {
      st.horizonPoints = [];
      st.horizonFit = null;
    }
    refresh();
  });
  Object.values(fields).forEach((el) => el.addEventListener('input', () => refresh()));

  /** 场地标定到货后同步默认朝向（rotationY 与 buildCalibration.rotationY 同一口径；机位高不猜，留给用户） */
  function syncFromCalibration() {
    const cal = getLocationImport?.()?.calibration;
    if (!cal || !Number.isFinite(cal.rotationY)) return;
    if (num(fields.yaw.value, 0) === 0) fields.yaw.value = (cal.rotationY * DEG).toFixed(1);
  }

  btn?.addEventListener('click', () => {
    const open = root.classList.toggle('open');
    btn.textContent = open ? '全景框选：收' : '全景框选';
    if (open) {
      syncFromCalibration();
      refresh();
    }
  });

  /** 落框的唯一出口（拖框 / 按 fov 建框 / 视口框选 / 调试口子都走这里，闸门都在 normalizeCrop） */
  function setCropState(crop) {
    try {
      st.crop = normalizeCrop(crop);
      st.boxFromCamera = null;
      st.lastError = null;
      refresh();
      return { ok: true, crop: st.crop };
    } catch (err) {
      st.lastError = String(err?.message ?? err);
      refresh();
      return { ok: false, error: st.lastError };
    }
  }

  refresh();
  return {
    refresh,
    syncFromCalibration,
    liveView,
    applyCrop,
    reverseLookup,
    applyHorizon,
    fitHorizon,
    loadSourceFromFile,
    loadSourceFromPixels,
    loadSourceFromDataUrl,
    setCrop: setCropState,
    clear: () => {
      st.crop = null;
      st.boxFromCamera = null;
      st.horizonPoints = [];
      st.horizonFit = null;
      st.lastError = null;
      refresh();
    },
    /** 上下口径读写（e2e / 调试用；写 = 手改，同样记忆并锁住自动判定） */
    setFlipV: (on) => {
      st.flipV = !!on;
      st.flipManual = true;
      checks.flipV.checked = st.flipV;
      writeFlipV(st.flipV);
      refresh();
      return st.flipV;
    },
    flipV: () => st.flipV,
    /** 左右口径读写（e2e / 调试用；写 = 手改，同样记忆并锁住「按来源自动置位」） */
    setUOrigin: (origin) => {
      st.uOrigin = Number.isFinite(Number(origin)) ? Number(origin) : PANOMATH_U_ORIGIN.pano;
      st.uOriginManual = true;
      checks.uOrigin.value = String(st.uOrigin);
      writeUOrigin(st.uOrigin);
      refresh();
      return st.uOrigin;
    },
    uOrigin: () => st.uOrigin,
    sourceKind: () => st.sourceKind,
    /** 视口框选开关（面板按钮与调试口子同一入口） */
    setViewPick,
    viewPick: () => st.viewPick,
    /** 视口拖框过程中/落框的框（角点已由 main 过 panoMath 换成 pano uv，这里只管上屏） */
    viewPickCrop: (crop) => setCropState(crop),
    /** 面板完整读数（e2e 断言「拖框算出来的数字」用；readout 与报告同一份计算） */
    info: () => ({
      source: st.source ? { label: st.source.label, width: st.source.width, height: st.source.height } : null,
      crop: st.crop,
      boxFromCamera: st.boxFromCamera,
      horizonSamples: st.horizonPoints.length,
      horizonFit: st.horizonFit,
      lastView: st.lastView,
      lastError: st.lastError,
      plate: plateSize(),
      rotationYDeg: num(fields.yaw.value, 0),
      cameraHeightM: cameraHeightM(),
      canvas: canvasSize(),
      flipV: st.flipV,
      flipManual: st.flipManual,
      uOrigin: st.uOrigin,
      uOriginManual: st.uOriginManual,
      sourceKind: st.sourceKind,
      /** 上下自动判定的读数（连三条分与出处一起给，e2e 判「判据有没有说谎」） */
      flipSuggest: st.flipSuggest
        ? { flipV: st.flipSuggest.flipV, score: st.flipSuggest.score, reason: st.flipSuggest.reason }
        : null,
      viewPick: st.viewPick,
      readout: st.crop
        ? cropReadout(st.crop, { ...plateSize(), rotationY: rotationYRad(), cameraHeightM: cameraHeightM() })
        : null,
      report: reportEl.textContent,
    }),
  };
}


