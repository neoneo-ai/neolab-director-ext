/**
 * 视口框选（全景标定 P0-2 追加）：**在 three 全景画布里拖一个框** = 一个全景裁片框。
 *
 * 为什么单独一个模块：拖框发生在渲染画布上，要把 pointer 从姿势拾取 / 物体拾取 / OrbitControls
 * 手里抢过来，还要把「屏幕两角 → 射线 → 全景 uv → 裁片框」这条链收在一处。几何不在这里重写：
 * 方向 → 全景 uv 走 panoMath.viewRayToPanoUv，角点 → 框走 panoMath.uvCornersToCrop。
 *
 * 口径（与面板画布那一路是两条，别混）：
 *  · **视口这一路不吃画布口径**：射线出来的方向直接就是全景方向，viewRayToPanoUv 出来的 u 就是
 *    pano-u —— 不偏移、不翻转（画布的 u 起点/上下翻转只属于「底图列号 ↔ 全景 u/v」那一路，
 *    落进面板后由面板按底图的 u 起点画框，才对得上底图像素）。
 *  · **只看方向**：全景只有一个光心（场地中心），射线从相机出发，方向说了算 —— 与「反查现机位
 *    只看方向」是同一条全景几何事实。
 *  · 拖拽期间 `orbit.enabled` 关掉（全景冻住才好框），松手**恢复原值**（不写死 true ——
 *    别的模块可能本来就把它关了）。
 *  · 接管挂在 window 捕获阶段 = 事件传播的第一站，先于 canvas 上的角色/物体拾取与 OrbitControls。
 *    姿势模式的关节球拾取绑在同一个 window 捕获且更早注册 —— 它先吃掉的事件这里接不到
 *    （姿势中不该框全景，让给它是对的）。
 *  · **拖中途 Esc 撤框**：pointerdown 时记下面板现状框，Esc（或拖框中途被关掉开关）就把面板
 *    交还给拖前那一框 —— 拖途中红框是实时落进面板的，不撤就会留下半截框。
 */
import * as THREE from 'three';
import { uvCornersToCrop, viewRayToPanoUv } from '../core/panoMath.js';

/** 拖出小于这个像素数的框不认（点一下不算框选） */
export const PANOVIEW_MIN_PX = 8;

const RAY = new THREE.Raycaster();
const NDC = new THREE.Vector2();

/**
 * 画布内一个屏幕点（client 坐标）→ 全景 uv。
 * @param {number} clientX @param {number} clientY 鼠标 client 坐标
 * @param {object} rect 渲染画布的 getBoundingClientRect()
 * @param {import('three').PerspectiveCamera} camera 场景相机（射线由它算）
 * @param {number} [rotationY=0] 场景朝向（弧度，与场地标定 / 面板「全景朝向」同一口径）
 * @returns {number[]} [u, v]（pano-u，v=0 天顶，可越出 [0,1] 由 uvCornersToCrop 夹极点）
 */
export function screenToPanoUv(clientX, clientY, rect, camera, rotationY = 0) {
  if (!camera?.isPerspectiveCamera) throw new Error(`screenToPanoUv 需要 PerspectiveCamera，收到 ${camera?.type ?? camera}`);
  const w = Number(rect?.width);
  const h = Number(rect?.height);
  if (!(w > 0) || !(h > 0)) throw new Error(`screenToPanoUv 需要画布宽高 > 0，收到 ${rect?.width} / ${rect?.height}`);
  const x = Number(clientX);
  const y = Number(clientY);
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error(`screenToPanoUv 需要有限屏幕坐标，收到 ${clientX} / ${clientY}`);
  NDC.x = ((x - (rect.left ?? 0)) / w) * 2 - 1;
  NDC.y = -(((y - (rect.top ?? 0)) / h) * 2 - 1);
  camera.updateMatrixWorld?.();
  RAY.setFromCamera(NDC, camera);
  return viewRayToPanoUv(RAY.ray.direction.toArray(), { rotationY });
}

/**
 * 屏幕矩形两角 → 裁片框（视口框选的唯一几何出口）。
 * @param {{x:number,y:number}} a 一角（client 坐标）
 * @param {{x:number,y:number}} b 另一角
 * @param {object} rect 渲染画布 rect
 * @param {import('three').PerspectiveCamera} camera
 * @param {number} [rotationY=0] 场景朝向（弧度）
 * @returns {object} panoMath.uvCornersToCrop 的产物（u0/v0/u1/v1 + 跨度与极点如实报）
 */
export function screenRectToCrop(a, b, rect, camera, rotationY = 0) {
  const ua = screenToPanoUv(a?.x, a?.y, rect, camera, rotationY);
  const ub = screenToPanoUv(b?.x, b?.y, rect, camera, rotationY);
  return uvCornersToCrop([ua, ub]);
}

/**
 * 控制器：开关 + pointer 接管 + 屏幕红框 overlay + 把框实时交给面板。
 * @param {object} o {
 *   domElement（renderer.domElement）,
 *   getCamera: () => PerspectiveCamera,
 *   getOrbit: () => OrbitControls-like（有 enabled）| null,
 *   getRotationY: () => number（弧度）,
 *   onCrop: (crop) => any（交给面板落框，面板那份 {ok,error} 原样收着）,
 *   getCrop: () => crop|null（拖前把面板现状框记下来，Esc 撤框要交还给它）,
 *   onRestoreCrop: (crop|null) => any（Esc 撤框时把面板交还给拖前那一框）,
 *   toast: (msg) => void
 * }
 * @returns {object} { setActive, active, dragging, info, pickRect, dispose }
 */
export function createPanoViewPick({
  domElement,
  getCamera = () => null,
  getOrbit = () => null,
  getRotationY = () => 0,
  onCrop = () => null,
  getCrop = () => null,
  onRestoreCrop = () => null,
  toast = () => {},
}) {
  if (!domElement) throw new Error('createPanoViewPick 需要 domElement（渲染画布）');
  let active = false;
  let drag = null;
  let orbitPrev = null;
  let lastCrop = null;
  let lastError = null;
  let cropBeforeDrag = null; // pointerdown 时面板那一框（Esc 交还它）
  let liveApplied = false; // 拖途中是否已把红框实时落进面板（没落过就不必交还）

  /* 屏幕红框：position:fixed 吃 client 坐标，挂 body 上（不进 canvas-host，省得跟它的定位打架） */
  const overlay = document.createElement('div');
  overlay.className = 'panoview-rect';
  overlay.hidden = true;
  document.body.appendChild(overlay);

  const rectOf = () => domElement.getBoundingClientRect();
  const sizeOf = () => ({
    w: Math.abs((drag?.x1 ?? 0) - (drag?.x0 ?? 0)),
    h: Math.abs((drag?.y1 ?? 0) - (drag?.y0 ?? 0)),
  });
  function place() {
    if (!drag) return;
    const x0 = Math.min(drag.x0, drag.x1);
    const y0 = Math.min(drag.y0, drag.y1);
    const { w, h } = sizeOf();
    overlay.hidden = false;
    overlay.style.left = `${Math.round(x0)}px`;
    overlay.style.top = `${Math.round(y0)}px`;
    overlay.style.width = `${Math.round(w)}px`;
    overlay.style.height = `${Math.round(h)}px`;
  }
  const enoughSize = () => {
    const { w, h } = sizeOf();
    return w >= PANOVIEW_MIN_PX && h >= PANOVIEW_MIN_PX;
  };
  function computeCrop() {
    const crop = screenRectToCrop(
      { x: drag.x0, y: drag.y0 },
      { x: drag.x1, y: drag.y1 },
      rectOf(),
      getCamera(),
      getRotationY(),
    );
    lastCrop = crop;
    lastError = null;
    const res = onCrop(crop);
    if (res && res.ok === false) lastError = String(res.error);
    else liveApplied = true;
    return crop;
  }
  /** Esc / 拖途中关开关：面板交还拖前那一框（实时落过框才交还，没落过不动面板） */
  function restoreBeforeDrag() {
    if (!liveApplied) return;
    liveApplied = false;
    try {
      onRestoreCrop(cropBeforeDrag ?? null);
    } catch (err) {
      lastError = String(err?.message ?? err);
    }
  }

  const onDown = (e) => {
    if (!active || e.button !== 0 || e.target !== domElement) return;
    if (!getCamera()) {
      toast('视口框选接不上：相机不可用');
      return;
    }
    drag = { x0: e.clientX, y0: e.clientY, x1: e.clientX, y1: e.clientY };
    cropBeforeDrag = getCrop() ?? null; // 拖前那一框，Esc 交还它
    liveApplied = false;
    const orbit = getOrbit();
    orbitPrev = orbit ? !!orbit.enabled : null;
    if (orbit) orbit.enabled = false; // 拖框期间全景冻住
    place();
    e.stopPropagation(); // 抢在角色/物体拾取与 OrbitControls 前
    e.preventDefault();
  };
  const onMove = (e) => {
    if (!drag) return;
    drag.x1 = e.clientX;
    drag.y1 = e.clientY;
    place();
    if (!enoughSize()) return;
    e.stopPropagation();
    try {
      computeCrop(); // 实时落框：面板的红框与读数跟着拖走
    } catch (err) {
      lastError = String(err?.message ?? err);
    }
  };
  function endDrag(commit) {
    if (!drag) return null;
    let out = null;
    if (commit && enoughSize()) {
      try {
        out = computeCrop();
      } catch (err) {
        lastError = String(err?.message ?? err);
        toast(`视口框选失败：${lastError}`);
      }
    }
    if (!commit) restoreBeforeDrag(); // 不要这一框 = 面板回到拖前
    drag = null;
    cropBeforeDrag = null;
    overlay.hidden = true;
    const orbit = getOrbit();
    if (orbit && orbitPrev !== null) orbit.enabled = orbitPrev; // 恢复原值，不写死
    orbitPrev = null;
    if (out) {
      toast(
        `视口框已落：u ${out.u0.toFixed(4)}→${out.u1.toFixed(4)} · v ${out.v0.toFixed(4)}→${out.v1.toFixed(4)}` +
          `（经度 ${out.uSpanDeg.toFixed(1)}° · 天顶${out.polesTouched.zenith ? '贴' : '不贴'}）· 面板出 fov/内参`,
      );
    }
    return out;
  }
  const onUp = (e) => {
    if (!drag) return;
    endDrag(true);
    if (e) e.stopPropagation();
  };
  const onKey = (e) => {
    if (e.key === 'Escape' && drag) endDrag(false); // 拖中途 Esc = 不要这一框
  };

  function setActive(on) {
    const next = !!on;
    if (next === active) return active;
    active = next;
    if (active) {
      window.addEventListener('pointerdown', onDown, true);
      window.addEventListener('pointermove', onMove, true);
      window.addEventListener('pointerup', onUp, true);
      window.addEventListener('pointercancel', onUp, true);
      window.addEventListener('keydown', onKey, true);
      domElement.style.cursor = 'crosshair';
    } else {
      window.removeEventListener('pointerdown', onDown, true);
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onUp, true);
      window.removeEventListener('keydown', onKey, true);
      endDrag(false);
      domElement.style.cursor = '';
    }
    return active;
  }

  return {
    setActive,
    active: () => active,
    dragging: () => (drag ? { ...drag, ...sizeOf() } : null),
    /** e2e 判据：开关状态 / 拖到哪了 / 最后一次落框与失败原因 */
    info: () => ({ active, dragging: drag ? { ...drag, ...sizeOf() } : null, minPx: PANOVIEW_MIN_PX, lastCrop, lastError }),
    /** 调试/e2e 口子：不点鼠标直接把屏幕矩形算成框并落进面板（与真拖框同一条数学） */
    pickRect: (a, b) => {
      drag = { x0: a?.x, y0: a?.y, x1: b?.x, y1: b?.y };
      try {
        return { ok: true, crop: computeCrop() };
      } catch (err) {
        lastError = String(err?.message ?? err);
        return { ok: false, error: lastError };
      } finally {
        drag = null;
        overlay.hidden = true;
      }
    },
    dispose: () => {
      setActive(false);
      overlay.remove();
    },
  };
}

