/**
 * 视口物体点选 / 拖拽（Prop Picker）：在 3D 里点中一个物体，按住拖就是摆它。
 *
 * 为什么单独一个文件：射线与投影平面是纯几何。运行时（core/props.js）管增删挂，
 * 面板（ui/propPanel.js）管数值输入，这里只管「pointer → 场景里哪个物体 → 拖到哪」，
 * 三方共用同一批 records，谁都不复制谁的知识。
 *
 * 五条交互约定（写死在这里，main.js 照此接线）：
 *  1. **点物体就能选中**（不需要先开物体面板）：和「点人像进入姿势模式」同一套手感。
 *     角色挡在前面时不算点中物体（occluders 遮挡判定），所以「点人」不会被身后的椅子抢走。
 *  2. 关节球优先：poseController 的 pointerdown 挂在 window 捕获阶段，比这里（容器捕获）更早跑，
 *     命中手柄会 stopPropagation → 物体拿不到事件，不用互相让。
 *  3. 拖 = 水平面移动（平面 = 抓住那一点的高度）→ 家具拖完仍贴地，不会拖进地面或拖飘。
 *     Ctrl / Cmd + 拖 = 同一条水平面移动（跟布景物件同口径：sets.ts 的拖拽就认 Ctrl）。
 *     Shift + 拖 = 沿相机正平面移动 → 用来抬「离地高度」（物体要站在椅子上时用）。
 *     Ctrl+Shift + 拖 = 等比缩放（上下拖）；Alt + 拖 = 原地转朝向（横拖）—— 都不挪位置。
 *  4. 抓住挂在骨骼上的物体 = 顺手把它从骨骼上取下来：骨骼下的局部坐标是相对骨骼的，
 *     直接写位置必歪，「取下再拖」才是手上想要的手感。
 *  5. 选中物在物体原点画一圈「选中圈」，且**挂在物体下面** → 跟着移动 / 缩放，
 *     不用逐帧量包围盒；导出参考图时按名字隐藏（__propSelect__）。
 */
import * as THREE from 'three';
import { GROUND_Y } from './scene.js';
import { propMeshBounds } from './props.js';

/** 选中圈节点名（导出参考图时按名字隐藏，见 src/export/poseImage.js 的 EDITOR_ONLY） */
export const PROP_SELECT_NAME = '__propSelect__';
/** 「点中」与「拖动」的屏幕分界（px）：不超过它按点选算，不写变换 */
export const DRAG_SLOP_PX = 4;
/** Alt 拖 = 绕竖直轴转朝向：每像素多少弧度（≈0.7°/px，横拖 180px ≈ 124°） */
export const YAW_PER_PX = 0.012;
/** Ctrl+Shift 拖 = 等比缩放：每像素的指数系数（向上 100px ≈ ×1.65，向下 ≈ ×0.61） */
export const SCALE_PER_PX = 0.005;
/** 缩放边界（与面板「缩放」输入框的 min/max 同值，见 ui/propPanel.js） */
export const PICK_SCALE_MIN = 0.1;
export const PICK_SCALE_MAX = 6;

/** 拖完释放会补发一个 click：这个窗口内的 click 算「刚拖完」，不吃给参考图 / 退出姿势模式 */
const DRAG_CLICK_SWALLOW_MS = 350;
/** 点中物体后的那一次 click 归物体（不让「点空白 = 退出姿势模式」顺手触发） */
const PICK_CLICK_SWALLOW_MS = 700;
const PICK_CLICK_SLOP_PX = 6;
/** 遮挡判定的容差（米）：角色比物体近这么多才算「挡住了」 */
const OCCLUDER_EPS = 1e-3;

const RING_SEGMENTS = 72;
const RING_COLOR = 0x3b6ef5; // 与 UI 主色同源（main.css 的选中蓝）
const RING_MIN_R = 0.16; // 米：再小的物体也要看得见圈
const RING_FIT = 0.62; // 圈半径 = 物体水平包围盒较大边 × 它（圈住一点，不贴着边）
const UP = new THREE.Vector3(0, 1, 0);

/** 整条父链可见才算能点（道具组整组隐藏 = 截图态，不该拾取） */
function chainVisible(o) {
  for (let p = o; p; p = p.parent) {
    if (!p.visible) return false;
  }
  return true;
}

/** 父级世界缩放（挂在骨骼上时 = 骨架的世界缩放，素体常是 0.01 厘米单位） */
function parentWorldScaleOf(obj) {
  if (!obj?.parent) return 1;
  obj.parent.updateWorldMatrix(true, false);
  const s = new THREE.Vector3().setFromMatrixScale(obj.parent.matrixWorld);
  return Number.isFinite(s.x) && Math.abs(s.x) > 1e-6 ? s.x : 1;
}

/**
 * @param {object} o
 * @param {ReturnType<import('./props.js').createPropRuntime>} o.props 道具运行时（records 的唯一来源）
 * @param {THREE.Camera} o.camera 拾取相机（= 渲染相机）
 * @param {HTMLCanvasElement} [o.domElement] 事件落点换算用（缺省 = 只做程序化拾取）
 * @param {()=>boolean} [o.isEnabled] 拾取开关（缺省一直可拾取）
 * @param {()=>(THREE.Object3D[]|null)} [o.occluders] 遮挡物（角色网格）：比物体更近时不算点中物体，
 *   这样「点人像进入姿势模式」不会被身后/身前的椅子抢走。只在物体真的有命中时才射线，平时不花这份钱
 * @param {(id:string,item:object|null,at:object)=>void} [o.onSelect] 点中物体（UI 同步选中 + 提示）
 * @param {(id:string,label:string)=>void} [o.onDetach] 抓着挂点物体 → 已取下
 * @param {(id:string)=>void} [o.onMove] 拖拽中每帧（UI 同步输入框）
 * @param {(info:object)=>void} [o.onDragEnd] 拖完（UI 刷面板）
 */
export function createPropPicker({
  props,
  camera,
  domElement = null,
  isEnabled = () => true,
  occluders = null,
  onSelect = () => {},
  onDetach = () => {},
  onMove = () => {},
  onDragEnd = () => {},
} = {}) {
  if (!props?.list || !camera) throw new Error('createPropPicker 需要道具运行时与相机');

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const plane = new THREE.Plane();
  const hit = new THREE.Vector3();
  const lastHit = new THREE.Vector3();
  const camDir = new THREE.Vector3();
  const objPos = new THREE.Vector3();
  const offset = new THREE.Vector3();
  const box = new THREE.Box3();
  const size = new THREE.Vector3();

  /* ── 选中圈：单位半径圆环（几何半径 1，靠 scale 配世界尺寸） ── */
  const ringGeo = new THREE.BufferGeometry().setFromPoints(
    Array.from({ length: RING_SEGMENTS }, (_, i) => {
      const a = (i / RING_SEGMENTS) * Math.PI * 2;
      return new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
    }),
  );
  const ringMat = new THREE.LineBasicMaterial({
    color: RING_COLOR,
    transparent: true,
    opacity: 0.95,
    depthTest: false, // 被物体 / 人挡住也要看得见
  });
  const ring = new THREE.LineLoop(ringGeo, ringMat);
  ring.name = PROP_SELECT_NAME;
  ring.renderOrder = 999;
  ring.visible = false;
  /* 线的拾取阈值按「米」算（Raycaster.params.Line.threshold = 1），留着会把整圈附近都算点中 */
  ring.raycast = () => {};

  let selected = null;
  const drag = {
    active: false, id: null, mode: 'xz',
    x0: 0, y0: 0, moved: 0,
    yaw0: 0, scale0: 1, // Alt 转 / Ctrl 缩放的起点值
    grounded0: false, // 起手时是否贴地（转完 / 缩完要放回地面）
  };
  const pick = { id: null, x: 0, y: 0, at: 0 };
  let dragEndAt = -Infinity; // 初值不能是 0：那会让「进程启动 350ms 内」的所有 click 被当成刚拖完

  function ndcOf(clientX, clientY) {
    const rect = domElement?.getBoundingClientRect?.();
    if (!rect || !rect.width || !rect.height) return null;
    ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    return ndc;
  }

  /** 拾取候选 = 场上全部可见物体（挂点物体在骨骼子树里、不在道具组下，按 records 取才不漏） */
  function targets() {
    const out = [];
    for (const s of props.list()) {
      const o = props.objectOf(s.id);
      if (o && chainVisible(o)) out.push(o);
    }
    return out;
  }

  /** 命中的子网格 → 往上找到道具根（记录 id 在根节点的 userData 上） */
  function idOfHit(obj) {
    for (let o = obj; o; o = o.parent) {
      const id = o.userData?.propId ?? (o.parent === props.group ? o.name : null);
      if (id && props.has(id)) return id;
    }
    return null;
  }

  function itemOf(id) {
    return props.list().find((p) => p.id === id) ?? null;
  }

  /** 射线点中一个物体（不看开关，调用方自己判 isEnabled）。没命中返回 null */
  function rayPick(clientX, clientY) {
    if (!ndcOf(clientX, clientY)) return null;
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects(targets(), true);
    if (!hits.length) return null;
    const id = idOfHit(hits[0].object);
    if (!id) return null;
    /* 遮挡：角色挡在前面时不算点中物体（否则「点人进入姿势模式」会被椅子抢走）。
       只在物体真有命中时才射线角色 —— 悬停空白 / 拖拽都不额外花钱 */
    if (occluders) {
      const blockers = occluders();
      if (blockers && blockers.length) {
        const wall = raycaster.intersectObjects(blockers, false)[0];
        if (wall && wall.distance < hits[0].distance - OCCLUDER_EPS) return null;
      }
    }
    lastHit.copy(hits[0].point);
    return id;
  }
  /** 悬停检测（给光标用，不改选中） */
  function hoverAt(clientX, clientY) {
    if (drag.active || !isEnabled()) return null;
    return rayPick(clientX, clientY);
  }

  /** 选中一个物体：圈挂到物体原点（= 底面中心），半径按包围盒配 */
  function setSelected(id) {
    selected = id ?? null;
    ring.visible = false;
    ring.removeFromParent();
    if (!selected) return false;
    const obj = props.objectOf(selected);
    if (!obj) { selected = null; return false; }
    obj.updateWorldMatrix(true, true);
    /* 先量再挂：圈是物体的孩子，挂着量会把圈自己的半径算进包围盒（每选一次大一圈） */
    propMeshBounds(obj, box);
    box.getSize(size);
    const worldScale = parentWorldScaleOf(obj) * (Math.abs(obj.scale.x) > 1e-6 ? obj.scale.x : 1);
    const r = Math.max(RING_MIN_R, Math.max(size.x, size.z) * RING_FIT);
    const k = r / Math.max(1e-6, worldScale);
    ring.scale.setScalar(k);
    ring.position.set(0, 0.002 / Math.max(1e-6, worldScale), 0); // 抬 2mm 防与地面同面闪
    obj.add(ring);
    ring.visible = true;
    return true;
  }

  /** 点选：命中即选中并回报（没命中返回 null，选中保持不变 —— 点空白不该清空面板选中） */
  function pickAt(clientX, clientY, { enabled = isEnabled() } = {}) {
    if (!enabled) return null;
    const id = rayPick(clientX, clientY);
    if (!id) return null;
    setSelected(id);
    pick.id = id;
    pick.x = clientX;
    pick.y = clientY;
    pick.at = performance.now();
    onSelect(id, itemOf(id), { clientX, clientY });
    return id;
  }

  /**
   * 按下 = 点选并起拖。
   * 模式按修饰键选（优先级 alt > ctrl+shift > shift）：
   *  · 无 / ctrl / cmd   'xz'   —— 抓取点所在的水平面移动（跟布景物件同口径：
   *                                  sets.ts 的拖拽就认 Ctrl；贴地的家具拖完还贴地）
   *  · shift             'free' —— 沿相机正平面移动 → 抬「离地高度」（物体要站在椅子上时用）
   *  · ctrl + shift      'scale'—— 上下拖等比缩放（向上变大）
   *  · alt               'yaw'  —— 横拖绕竖直轴转朝向（原地转，不挪位置）
   * 移动类会先把挂点物体从骨骼上取下（骨骼下的局部坐标直接写位置必歪）；转 / 缩放是原地改，不摘。
   * @param {object} o { shift, alt, ctrl } ctrl 请把 mac 的 meta 一并传进来
   * @returns {null | { ok, id, mode, detached }}
   */
  function beginDrag(clientX, clientY, { shift = false, alt = false, ctrl = false } = {}) {
    const id = pickAt(clientX, clientY);
    if (!id) return null;
    const obj = props.objectOf(id);
    if (!obj) return null;
    const mode = alt ? 'yaw' : ctrl && shift ? 'scale' : shift ? 'free' : 'xz';
    const item = itemOf(id);
    let detached = false;
    if (mode !== 'yaw' && mode !== 'scale' && item?.attached) {
      if (props.detach(id).ok) {
        detached = true;
        onDetach(id, item.label ?? id);
      }
    }
    drag.active = true;
    drag.id = id;
    drag.mode = mode;
    drag.x0 = clientX;
    drag.y0 = clientY;
    drag.moved = 0;
    if (mode === 'yaw') {
      drag.yaw0 = obj.rotation.y; // 局部朝向：自由物体 = 世界朝向；挂点物体 = 相对骨骼的朝向
      /* 记一下起手时贴不贴地：yaw 一般不改最低点，但「斜着的物体转水平角」会改包围盒 → 松手重贴地 */
      propMeshBounds(obj, box);
      drag.grounded0 = !box.isEmpty() && Math.abs(box.min.y - GROUND_Y) < 1e-3;
    } else if (mode === 'scale') {
      drag.scale0 = item?.scale ?? obj.scale.x; // 世界缩放（挂点物体局部缩放带骨骼缩放系数）
      propMeshBounds(obj, box);
      drag.grounded0 = !box.isEmpty() && Math.abs(box.min.y - GROUND_Y) < 1e-3;
    } else {
      if (shift) {
        camera.getWorldDirection(camDir);
        plane.setFromNormalAndCoplanarPoint(camDir, lastHit);
      } else {
        plane.setFromNormalAndCoplanarPoint(UP, lastHit);
      }
      obj.getWorldPosition(objPos);
      offset.copy(objPos).sub(lastHit); // 抓在哪就把手心钉在哪（不会把物体中心甩到指针上）
    }
    return { ok: true, id, mode, detached };
  }

  /** 拖拽中：按模式写变换（位置 / 朝向 / 缩放），每帧回报给 UI */
  function moveDrag(clientX, clientY) {
    if (!drag.active) return null;
    const obj = props.objectOf(drag.id);
    if (!obj) { drag.active = false; return null; }
    drag.moved = Math.max(drag.moved, Math.hypot(clientX - drag.x0, clientY - drag.y0));
    const info = {
      id: drag.id,
      mode: drag.mode,
      moved: drag.moved,
      position: [obj.position.x, obj.position.y, obj.position.z],
      rotation: [obj.rotation.x, obj.rotation.y, obj.rotation.z],
      rotationY: obj.rotation.y,
      scale: obj.scale.x,
    };
    /* 点选手抖：屏幕位移没超过阈值时一律不写变换（否则单击也会把朝向转 2°、把物体缩一点） */
    if (drag.moved <= DRAG_SLOP_PX) return info;
    if (drag.mode === 'yaw') {
      /* 绕竖直轴转：横拖多少像素就转多少度（不改位置 → 贴地的家具转完还贴地） */
      obj.rotation.y = drag.yaw0 + (clientX - drag.x0) * YAW_PER_PX;
      obj.updateMatrixWorld(true);
    } else if (drag.mode === 'scale') {
      /* 等比缩放：向上拖变大（指数手感，缩到 0 不会失控）；scale 走运行时是为了「世界缩放」口径一致 */
      const k = Math.min(
        PICK_SCALE_MAX,
        Math.max(PICK_SCALE_MIN, drag.scale0 * Math.exp(-(clientY - drag.y0) * SCALE_PER_PX)),
      );
      props.setTransform(drag.id, { scale: k });
    } else {
      if (!ndcOf(clientX, clientY)) return null;
      raycaster.setFromCamera(ndc, camera);
      if (!raycaster.ray.intersectPlane(plane, hit)) return null;
      obj.position.copy(hit).add(offset);
      obj.updateMatrixWorld(true);
    }
    onMove(drag.id);
    info.position = [obj.position.x, obj.position.y, obj.position.z];
    info.rotation = [obj.rotation.x, obj.rotation.y, obj.rotation.z];
    info.rotationY = obj.rotation.y;
    info.scale = obj.scale.x;
    return info;
  }

  /** 释放：结束拖拽并回报移动量（没拖动 = 纯点选，onDragEnd 不触发） */
  function endDrag() {
    if (!drag.active) return null;
    const { id, mode, moved, grounded0 } = drag;
    drag.active = false;
    drag.id = null;
    drag.grounded0 = false;
    dragEndAt = performance.now();
    const obj = props.objectOf(id);
    /* 转 / 缩完把贴地的物体放回地面：倾斜与缩放都会改变包围盒最低点，
       否则「地上的家具」会悬空或陷进地板（与 gizmo 松手同一口径） */
    if (obj && grounded0 && mode !== 'xz' && mode !== 'free') props.groundProp?.(id);
    const info = {
      id,
      mode,
      moved,
      dragged: moved > DRAG_SLOP_PX,
      position: obj ? [obj.position.x, obj.position.y, obj.position.z] : null,
      rotation: obj ? [obj.rotation.x, obj.rotation.y, obj.rotation.z] : null,
      rotationY: obj ? obj.rotation.y : null,
      scale: obj ? obj.scale.x : null,
    };
    /* 缩放把物体尺寸改了 → 选中圈要按新包围盒重新配半径（圈是物体的孩子，不然会跟着一起变小/变大） */
    if (mode === 'scale' && obj && selected === id) setSelected(id);
    if (info.dragged) onDragEnd(info);
    return info;
  }

  /** 这次 click 归不归物体：刚拖完的合成 click 与「点中物体那一次」都要消费掉 */
  function consumeClick(clientX, clientY) {
    const now = performance.now();
    if (drag.active) return true;
    if (now - dragEndAt < DRAG_CLICK_SWALLOW_MS) return true;
    if (
      pick.id &&
      now - pick.at < PICK_CLICK_SWALLOW_MS &&
      Math.hypot(clientX - pick.x, clientY - pick.y) <= PICK_CLICK_SLOP_PX
    ) return true;
    return false;
  }

  /** 物体被删 / 清空后收尾（选中圈随物体一起消失，这里只清选中记录） */
  function syncSelection() {
    if (selected && !props.has(selected)) return setSelected(null);
    return false;
  }

  return {
    pickAt,
    hoverAt,
    setSelected,
    beginDrag,
    moveDrag,
    endDrag,
    consumeClick,
    syncSelection,
    get selected() { return selected; },
    get dragging() { return drag.active; },
    get dragMode() { return drag.active ? drag.mode : null; },
    get ring() { return ring; },
    get targets() { return targets(); },
    dispose() {
      ring.removeFromParent();
      ringGeo.dispose();
      ringMat.dispose();
    },
  };
}


