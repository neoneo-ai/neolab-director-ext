/**
 * TransformControls 兼容层（three r169 起破坏性变更的收敛点）
 *
 * ## 为什么要这一层
 * three r169 把 `TransformControls` 从 `Object3D` 子类改成了 `Controls` 子类，
 * 连带三处 API 变化：
 *
 *   1. 它自己不再是场景图节点 → 必须把 `getHelper()` 返回的 root 加进场景，
 *      并且「显隐 / 加入场景 / 移除」都作用在 helper 上，而不是 controls 上。
 *   2. `dragging-changed` 事件被移除 → 改用 `mouseDown` / `mouseUp`。
 *      （`dragging` 属性仍在，可直接读。）
 *   3. `isTransformControls` 标记被 `isTransformControlsRoot` 取代
 *      → 场景里数 gizmo 个数的逻辑要改判 root 标记。
 *
 * 把差异全部关在这里，上层（poseController / 导出 / 测试）只面对一套稳定的接口：
 *   · controls   —— 事件源（mouseDown / mouseUp / objectChange）
 *   · helper     —— 场景图节点（visible 才是真正的显隐开关）
 *   · dragging   —— 拖拽中
 *
 * 本项目锁定 three 0.170.0，但保留 r160 分支的成本几乎为零，
 * 便于日后回退或升级时只需改这一处。
 */
import { TransformControls } from 'three/addons/controls/TransformControls.js';

/** r169+ 的 controls 不再是 Object3D，helper 才是场景图节点 */
const IS_MODERN = typeof TransformControls.prototype.getHelper === 'function';

/**
 * 创建 TransformControls，并把 helper 接进场景。
 *
 * @param {object} opts
 * @param {import('three').Camera} opts.camera
 * @param {HTMLElement} opts.domElement
 * @param {import('three').Scene} opts.scene
 * @returns {{ controls: TransformControls, helper: import('three').Object3D }}
 */
export function createTransformControls({ camera, domElement, scene }) {
  const controls = new TransformControls(camera, domElement);
  const helper = IS_MODERN ? controls.getHelper() : controls;

  helper.visible = false;
  scene.add(helper);

  return { controls, helper };
}

/**
 * 订阅「开始拖拽 / 结束拖拽」。
 *
 * r160 用 `dragging-changed`（带 e.value），r169+ 用 `mouseDown` / `mouseUp`（无值）。
 * 这里统一成 onStart / onEnd 两个回调，屏蔽差异。
 *
 * @param {TransformControls} controls
 * @param {{ onStart?: () => void, onEnd?: () => void }} handlers
 * @returns {() => void} 取消订阅
 */
export function onDragging(controls, { onStart, onEnd } = {}) {
  if (IS_MODERN) {
    const down = () => onStart?.();
    const up = () => onEnd?.();
    controls.addEventListener('mouseDown', down);
    controls.addEventListener('mouseUp', up);
    return () => {
      controls.removeEventListener('mouseDown', down);
      controls.removeEventListener('mouseUp', up);
    };
  }

  const changed = (e) => (e.value ? onStart?.() : onEnd?.());
  controls.addEventListener('dragging-changed', changed);
  return () => controls.removeEventListener('dragging-changed', changed);
}

/**
 * 场景里的 TransformControls 节点个数（用于「切换角色后 gizmo 有没有泄漏」这类断言）。
 * r169+ 场景里放的是 root（标记 isTransformControlsRoot），r160 放的是本体。
 */
export function countTransformControls(root) {
  let n = 0;
  root?.traverse?.((o) => {
    if (o.isTransformControlsRoot || o.isTransformControls) n++;
  });
  return n;
}

/**
 * 释放：从场景移除 helper 并销毁 controls。
 */
export function disposeTransformControls(controls, helper, scene) {
  if (helper) scene?.remove(helper);
  controls?.dispose?.();
}
