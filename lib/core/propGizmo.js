/**
 * 物体变换 gizmo：移动 / 旋转 / 缩放 三档（TransformControls）
 *
 * 与姿势的骨骼 gizmo 是**两套独立实例**，同一时刻只在「物体面板展开 + 选中了物体」时出现：
 *  · 自由摆放的物体：三档都能用，旋转 / 移动按**世界轴**（和人眼一致）；
 *  · 挂到骨骼上的物体：旋转 / 缩放**按局部轴**（转的就是「手里的弓」），移动档不出 gizmo ——
 *    它的位置由姿势决定，要挪位置先在面板点「取下」；
 *  · 拖 gizmo 期间禁用 OrbitControls，松手恢复（否则视角跟着一起转，物体跑出手心）；
 *  · 转过 / 缩过的贴地物体，松手时重新贴地（倾斜会改变包围盒，家具不该因此悬空或陷进地板）；
 *  · 导出参考图时按名字（__propGizmo__）隐藏，与选中圈 / 关节球 / 位移箭头同一套规则。
 *
 * 自由度收窄（道具的数据模型是「位置 + 三轴旋转 + 等比缩放」，见 core/props.js 的 transformOf）：
 *  · 旋转：三个环全放开（俯仰 / 横滚 / 偏航都能转，倾斜是姿态的主要信息）；
 *  · 缩放：只放开 Y 手柄（TransformControls 的缩放是逐轴的）→ 落回等比 scale.setScalar()；
 *  · 移动：X/Y/Z 都放开，但不许沉到地面以下（与走位箭头的「向下被地面钳制」同一口径）。
 *
 * 约束写在 normalizeGizmoTransform 里（纯函数，node 单测直接调，不依赖浏览器）。
 */
import * as THREE from 'three';
import { GROUND_Y } from './scene.js';
import { propMeshBounds } from './props.js';
import { createTransformControls, disposeTransformControls, onDragging } from './transformControlsCompat.js';

/** gizmo 节点名（导出参考图时按名字隐藏，见 src/export/poseImage.js 的 EDITOR_ONLY） */
export const PROP_GIZMO_NAME = '__propGizmo__';
/** 三档模式（顺序 = 面板按钮顺序） */
export const PROP_GIZMO_MODES = ['translate', 'rotate', 'scale'];
/** 缩放边界（与面板「缩放」输入框的 min/max 同值） */
export const PROP_SCALE_MIN = 0.1;
export const PROP_SCALE_MAX = 6;

const _euler = new THREE.Euler();
const _box = new THREE.Box3();

/**
 * 把 gizmo 刚写进物体的变换，收回到道具数据模型允许的范围里。
 * @param {THREE.Object3D} obj 道具根节点
 * @param {'translate'|'rotate'|'scale'} mode
 * @returns {null | {yaw?:number, scale?:number, lifted?:number}}
 */
export function normalizeGizmoTransform(obj, mode) {
  if (!obj) return null;
  if (mode === 'rotate') {
    /* 三轴旋转全放开：倾斜（俯仰 / 横滚）本身就是姿态信息 ——「弓斜着握在手里」靠它，
       所以这里**不**归零，只把四元数规范化一下（数值稳定）并把局部 Euler 回报给 UI */
    obj.quaternion.normalize();
    obj.updateMatrixWorld(true);
    const e = _euler.setFromQuaternion(obj.quaternion, 'XYZ');
    return { rotation: [e.x, e.y, e.z] };
  }
  if (mode === 'scale') {
    /* 只显示了 Y 手柄，所以读 Y 的绝对值当等比系数；顺手夹到与面板输入框一致的区间 */
    const s = Math.min(PROP_SCALE_MAX, Math.max(PROP_SCALE_MIN, obj.scale.y));
    obj.scale.setScalar(s);
    obj.updateMatrixWorld(true);
    return { scale: s };
  }
  /* translate：沉到地面以下就抬回来（贴地的家具拖 X/Z 时保持贴地，堆叠时也不会穿地） */
  obj.updateWorldMatrix(true, true);
  propMeshBounds(obj, _box); // 只量网格：选中圈会跟着倾斜，算进去会把家具凭空抬起
  if (_box.isEmpty()) return { lifted: 0 };
  const below = GROUND_Y - _box.min.y;
  if (below <= 1e-6) return { lifted: 0 };
  obj.position.y += below;
  obj.updateWorldMatrix(true, true);
  return { lifted: below };
}

/**
 * @param {object} o
 * @param {ReturnType<import('./props.js').createPropRuntime>} o.props 道具运行时（records 的唯一来源）
 * @param {THREE.Scene} o.scene 主场景（helper 挂在它下面）
 * @param {THREE.Camera} o.camera 拾取相机
 * @param {HTMLElement} o.domElement 事件源（= canvas）
 * @param {object} [o.orbit] OrbitControls（拖 gizmo 时临时禁用）
 * @param {()=>boolean} [o.isEnabled] 总开关（接物体面板展开态）
 * @param {(id:string)=>void} [o.onChange] 每次 gizmo 写入后（UI 同步数值输入）
 * @param {(id:string)=>void} [o.onStart] 开始拖
 * @param {(id:string)=>void} [o.onEnd] 松手
 */
export function createPropGizmo({
  props,
  scene,
  camera,
  domElement,
  orbit = null,
  isEnabled = () => true,
  onChange = () => {},
  onStart = () => {},
  onEnd = () => {},
} = {}) {
  if (!props?.objectOf || !scene || !camera) throw new Error('createPropGizmo 需要道具运行时、场景与相机');

  const { controls, helper } = createTransformControls({ camera, domElement, scene });
  helper.name = PROP_GIZMO_NAME;
  helper.visible = false;
  controls.setSpace('world'); // 位置 / 旋转都按世界轴：道具组是单位变换，世界 = 局部
  controls.setSize(0.7);

  let mode = 'translate';
  let currentId = null;
  let lastId = null;
  let lastEnabled = false;
  /** 拖之前这个物体是不是贴地的（转 / 缩完要把它放回地面，否则家具会陷进地板或悬空） */
  let dragGrounded = false;

  /** 按模式收窄可用轴：移动三轴、旋转三环、缩放只留 Y 手柄（等比靠 normalize 收回来） */
  function applyMode() {
    controls.setMode(mode);
    controls.showX = mode !== 'scale';
    controls.showZ = mode !== 'scale';
    controls.showY = true;
    helper.visible = !!currentId;
  }

  /** 是不是自由摆放的物体（挂到骨骼上的物体位置由姿势决定） */
  function isFree(id) {
    const obj = props.objectOf(id);
    return !!obj && obj.parent === props.group;
  }

  /** 贴地判据：包围盒最低点 ≈ 地面（委托给道具运行时：面板 / gizmo / 拖拽必须同一口径） */
  function isGrounded(id) {
    return props.isGrounded ? props.isGrounded(id) : false;
  }

  /**
   * 跟当前选中 / 面板开合 / 模式同步（每帧调用，内部无变化时直接返回）。
   * 挂点物体：旋转 / 缩放出 gizmo（局部轴，转的就是「手里的弓」），移动档不出（位置由姿势决定）。
   * @param {string|null} id 选中物体（通常 = propPicker.selected）
   * @param {boolean} [enabled] 总开关（通常 = 物体面板展开）
   * @returns {boolean} 有变化返回 true
   */
  function sync(id, enabled = isEnabled()) {
    lastId = id;
    lastEnabled = enabled;
    const free = !!id && isFree(id);
    const want = enabled && id && props.has(id) && (free || mode !== 'translate') ? id : null;
    if (want === currentId) {
      helper.visible = !!want; // 面板收起 / 展开要跟着显隐
      return false;
    }
    currentId = want;
    if (!want) {
      controls.detach();
      helper.visible = false;
      return true;
    }
    const obj = props.objectOf(want);
    if (!obj) {
      currentId = null;
      controls.detach();
      helper.visible = false;
      return true;
    }
    /* 自由物体用世界轴（和人眼一致）；挂点物体用局部轴（转的是相对骨骼的那副姿态） */
    controls.setSpace(free ? 'world' : 'local');
    controls.attach(obj);
    helper.visible = true;
    return true;
  }

  const onObjectChange = () => {
    if (!currentId) return;
    const obj = props.objectOf(currentId);
    if (!obj) return;
    normalizeGizmoTransform(obj, mode);
    onChange(currentId);
  };
  controls.addEventListener('objectChange', onObjectChange);

  /* TransformControls 的 helper 每次 updateMatrixWorld 都会摸一遍 attached 物体：
     物体被删（parent === null）而 helper 还挂着它时，three 会 console.error 一串
     「must be a part of the scene graph」。正常路径上 sync() 下一帧就摘掉了，
     但「删完立刻同步渲染」（导出参考图 / 库里预览 / 任何直接 render）会抢在那一帧之前。
     所以在更新前自查一次，把这个窗口关掉。 */
  const baseUpdateMatrixWorld = helper.updateMatrixWorld.bind(helper);
  helper.updateMatrixWorld = (force) => {
    const obj = controls.object;
    if (obj && !obj.parent) {
      currentId = null;
      controls.detach();
      helper.visible = false;
    }
    baseUpdateMatrixWorld(force);
  };

  const stopDragging = onDragging(controls, {
    onStart: () => {
      if (orbit) orbit.enabled = false; // 拖 gizmo 时视角别跟着转
      dragGrounded = currentId ? isGrounded(currentId) : false;
      if (currentId) onStart(currentId);
    },
    onEnd: () => {
      if (orbit) orbit.enabled = true;
      /* 转 / 缩完把贴地的物体放回地面：倾斜会让包围盒最低点抬高或压进地板，
         作者想要的是「家具还在地上」，而不是凭空悬起 / 陷进去 */
      if (currentId && dragGrounded && mode !== 'translate') {
        props.groundProp?.(currentId);
        onChange(currentId);
      }
      dragGrounded = false;
      if (currentId) onEnd(currentId);
    },
  });

  return {
    helper,
    controls,
    sync,
    /** 直接挂到某个物体（E2E / 调试用；正常走 sync） */
    attach(id) {
      return sync(id, true);
    },
    detach() {
      return sync(null, false);
    },
    /** 切换模式：返回生效后的模式（非法值原样返回当前模式） */
    setMode(next) {
      if (!PROP_GIZMO_MODES.includes(next)) return mode;
      if (next !== mode) {
        mode = next;
        applyMode();
        sync(lastId, lastEnabled); // 挂点物体切到「移动」档要立刻收起（位置由姿势决定）
      }
      return mode;
    },
    get mode() {
      return mode;
    },
    get modes() {
      return PROP_GIZMO_MODES.slice();
    },
    get id() {
      return currentId;
    },
    /** 正压在 gizmo 手柄上（悬停即有值）→ 拾取要让路 */
    get axis() {
      return controls.axis;
    },
    get dragging() {
      return controls.dragging;
    },
    get visible() {
      return helper.visible;
    },
    dispose() {
      controls.removeEventListener('objectChange', onObjectChange);
      stopDragging?.();
      controls.detach();
      helper.visible = false;
      disposeTransformControls(controls, helper, scene);
    },
  };
}
