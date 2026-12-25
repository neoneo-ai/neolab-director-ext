/**
 * 参考网格查看器：把照片估出来的 **GLB** 贴进 three.js 场景（照片 → 3D 网格通路的显示端）。
 *
 * 用途：HMR2.0 的 SMPL 网格与 MediaPipe 摆出来的骨架**叠在同一位置**比较——
 * 所以这里做三件事：
 *   · GLTFLoader 解析 GLB（Blob → ArrayBuffer，无网络请求，不碰磁盘）；
 *   · 材质统一换成半透明蓝（SMPL 自带顶点色会盖住素体，看不清叠加效果），
 *     `depthWrite = false` 让它不遮挡素体自身的轮廓；
 *   · 按包围盒**贴地对齐 + 水平居中**到当前角色脚下（SMPL 原点在骨盆、胶囊网格原点在髋，
 *     两者都不在地面，所以位置一律由包围盒算，不信引擎给的平移）。
 *
 * 生命周期：`show()` 先清掉上一个网格；切换素体 / 重置时不自动消失（用户要对照着看），
 * 由 UI 的「清除参考网格」显式清。
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import { GROUND_Y } from '../core/scene.js';

/** 场景里参考网格的根节点名（导出截图 / 测试靠它找） */
export const MESH_OBJECT_NAME = '__photo3dMesh__';

/** 参考网格默认观感：半透明蓝、基础材质（不受光/色调映射影响，颜色稳定、轮廓清晰） */
const MESH_MATERIAL = {
  color: 0x7fb6ff,
  opacity: 0.5,
  side: THREE.FrontSide,
  /* 基础材质不参与光照：叠在灰白黏土 / 深色背景上都一样清楚，对比轮廓时就该这样 */
  toneMapped: false,
};

/**
 * @param {object} o
 * @param {THREE.Scene} o.scene 主场景（只往里加一个组，不动其它节点）
 * @param {number} [o.opacity] 初始透明度
 */
export function createMeshViewer({ scene, opacity = MESH_MATERIAL.opacity } = {}) {
  if (!scene) throw new Error('createMeshViewer 需要 three.js 场景');
  const loader = new GLTFLoader();
  /** 当前参考网格的根节点（没有就是 null） */
  let root = null;
  /** 最近一次的摘要（UI / 测试 / 调试用） */
  let info = null;
  let wireframe = false;

  /** GLB 字节 → gltf.scene（纯内存解析，不走网络） */
  function parseGlb(bytes) {
    return new Promise((resolve, reject) => {
      const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
      const fail = (err) => reject(new Error(`GLTFLoader 解析失败：${err?.message ?? err ?? '未知原因'}`));
      try {
        loader.parse(ab, '', (gltf) => resolve(gltf.scene ?? gltf.scenes?.[0] ?? new THREE.Group()), fail);
      } catch (err) {
        /* GLTFLoader 对坏 JSON 是**同步抛**（不走 onError）→ 这里也得接住，
           否则上层拿到的是一个看不懂的 SyntaxError */
        fail(err);
      }
    });
  }

  /** 释放上一个网格（geometry / material 都要 dispose，否则换图会漏显存） */
  function disposeObject(obj) {
    obj.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry?.dispose?.();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) m?.dispose?.();
    });
  }

  /**
   * 显示一个 GLB。
   * @param {Uint8Array} bytes GLB 字节（已通过 glbError 校验）
   * @param {object} [o] { target: {x,y,z} 对齐到哪个角色的脚下, label, engine }
   * @returns {Promise<{ object: THREE.Object3D, verts: number, meshes: number, size: THREE.Vector3 }>}
   */
  async function show(bytes, { target = null, offsetX = 0.9, label = null, engine = null } = {}) {
    clear();
    const gltfRoot = await parseGlb(bytes);
    const material = new THREE.MeshBasicMaterial({
      ...MESH_MATERIAL,
      opacity,
      transparent: true,
      depthWrite: false,
      wireframe,
    });

    let verts = 0;
    let meshes = 0;
    gltfRoot.traverse((o) => {
      if (!o.isMesh) return;
      meshes++;
      verts += o.geometry?.attributes?.position?.count ?? 0;
      o.material = material;          // 统一材质：引擎自带顶点色会盖住素体
      o.castShadow = false;
      o.receiveShadow = false;
      o.frustumCulled = false;
    });
    gltfRoot.name = MESH_OBJECT_NAME;

    /* 对齐：贴地 + 水平居中到目标脚下。
       两个引擎的原点都在骨盆/髋中心，Y 一律按包围盒最低点算，不信引擎给的平移。 */
    const box = new THREE.Box3().setFromObject(gltfRoot);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const t = target ?? { x: 0, y: GROUND_Y, z: 0 };
    gltfRoot.position.x += t.x + offsetX - center.x;
    gltfRoot.position.z += t.z - center.z;
    gltfRoot.position.y += (Number.isFinite(t.y) ? t.y : GROUND_Y) - box.min.y;

    scene.add(gltfRoot);
    root = gltfRoot;
    info = {
      label,
      engine,
      meshes,
      verts,
      size: { x: +size.x.toFixed(3), y: +size.y.toFixed(3), z: +size.z.toFixed(3) },
      opacity,
    };
    return { object: gltfRoot, verts, meshes, size };
  }

  /** 清掉参考网格（没有就什么都不做） */
  function clear() {
    if (!root) return false;
    scene.remove(root);
    disposeObject(root);
    root = null;
    info = null;
    return true;
  }

  /** 透明度：0.1–1（太低看不见，1 = 完全不透明会挡住素体） */
  function setOpacity(value) {
    const raw = Number(value);
    const v = Math.min(1, Math.max(0.1, Number.isFinite(raw) ? raw : MESH_MATERIAL.opacity));
    root?.traverse((o) => {
      if (o.isMesh && o.material) o.material.opacity = v;
    });
    if (info) info.opacity = v;
    return v;
  }

  /** 线框：SMPL 网格的拓扑密度 / 关节处塌陷能一眼看出来 */
  function setWireframe(on) {
    wireframe = !!on;
    root?.traverse((o) => {
      if (o.isMesh && o.material) o.material.wireframe = wireframe;
    });
    return wireframe;
  }

  /** 显示 / 隐藏（不销毁，来回切不用重估） */
  function setVisible(visible) {
    if (root) root.visible = !!visible;
    return !!visible;
  }

  return {
    show,
    clear,
    setOpacity,
    setWireframe,
    setVisible,
    get object() {
      return root;
    },
    get info() {
      return info;
    },
    get visible() {
      return !!root?.visible;
    },
  };
}
