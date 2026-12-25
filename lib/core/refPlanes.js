/**
 * 参考图平面层（对着照片摆姿势的编辑器辅助层，posemy.art 的 Image Planes）。
 *
 * 设计要点：
 *  · 独立子树 __refPlanes__：导出参考图时整层隐藏（renderPoseImages 按名字隐藏），
 *    截图里也不该出现 —— 它是「画稿用的描图板」，不是场景的一部分。
 *  · 材质只吃贴图不吃光照（MeshBasicMaterial + depthWrite:false）：
 *    参考图不该被场景光比影响，半透明叠在角色后面描形。
 *  · billboard 模式每帧把平面 quaternion 复制成相机的：
 *    照片视角固定时（正面全身照）转视角照片不会侧过去。
 *  · 贴图由 Image 元素直接解码自管（不走 THREE.TextureLoader）：ImageLoader 内部
 *    走 Canvas2D 且没有 dispose，贴图会永久占内存；objectURL 用完必须 revoke。
 *  · src 两种模式：data = 内嵌 dataURL（自包含，存库 / 存文件都带得走）；
 *    file = 仓库文件引用（'pose-lib/images/xxx.png'，走 fetch）。
 */
import * as THREE from 'three';

/** 单位平面共享几何（1×1，靠 mesh.scale 出尺寸；共享所以永不 dispose） */
const PLANE_GEOM = new THREE.PlaneGeometry(1, 1);
/** 选中框共享几何（平面四边） */
const EDGE_GEOM = new THREE.EdgesGeometry(new THREE.PlaneGeometry(1, 1));

/** 合法图片扩展名 → MIME */
export const IMAGE_MIME = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  bmp: 'image/bmp',
};

/** 单张参考图的内嵌字节上限（对齐 sceneFile.js 的 4M 字符上限：base64 ≈ 4/3 字节） */
export const MAX_IMAGE_BYTES = Math.floor((4 * 1024 * 1024 * 3) / 4);

/** 'pose-lib/images/a.png' → 'png' */
export function extOf(path) {
  const m = /\.([a-z0-9]+)$/i.exec(String(path).split('?')[0]);
  return m ? m[1].toLowerCase() : '';
}

/**
 * 读成 HTMLImageElement：dataURL 直解；文件引用走 fetch + objectURL（用完 revoke）。
 * @returns {Promise<HTMLImageElement>}
 */
async function loadImageElement(src) {
  if (!src || !src.value) throw new Error('参考图缺少 src.value');
  let objectUrl = null;
  let url = src.value;
  if (src.mode === 'file') {
    const res = await fetch(src.value);
    if (!res.ok) throw new Error(`取不到参考图文件 ${src.value}（HTTP ${res.status}）`);
    const type = res.headers.get('content-type') || '';
    if (type && !type.startsWith('image/')) throw new Error(`${src.value} 不是图片（${type}）`);
    objectUrl = URL.createObjectURL(await res.blob());
    url = objectUrl;
  }
  try {
    const img = new Image();
    img.decoding = 'async';
    const ready = new Promise((resolve, reject) => {
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`图片解码失败（mode=${src.mode}）`));
    });
    img.src = url;
    await ready;
    /* objectURL 撤销时机：解码完成后转交给 THREE.Texture 的是 img 元素本身，
       浏览器已持有解码位图，撤 URL 不会让贴图变黑 */
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    if (!img.naturalWidth || !img.naturalHeight) throw new Error('图片尺寸为 0');
    return img;
  } catch (err) {
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    throw err;
  }
}

/**
 * @param {object} env { scene, camera }
 * @returns {object} 参考图层 API（见文件末尾 return）
 */
export function createRefPlanes({ scene, camera }) {
  const group = new THREE.Group();
  group.name = '__refPlanes__';
  group.renderOrder = 999;
  scene.add(group);

  /** id → { id, subject, mesh, texture, edge, grid } */
  const planes = new Map();
  let selectedId = null;
  let allVisible = true;

  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();

  /** 选中框：平面四边细线，不吃深度（半透明图盖不住它） */
  function makeEdge() {
    const line = new THREE.LineSegments(
      EDGE_GEOM,
      new THREE.LineBasicMaterial({ color: 0xffcc33, transparent: true, depthTest: false }),
    );
    line.renderOrder = 1000;
    line.visible = false;
    return line;
  }

  /** 参考网格辅助（Reference Grid）：平面脚下的小网格，用来对齐照片里的地平线 / 网格交点 */
  function makeGrid() {
    const g = new THREE.GridHelper(2, 4, 0xffcc33, 0x555a66);
    g.material.transparent = true;
    g.material.opacity = 0.5;
    g.material.depthTest = false;
    g.visible = false;
    return g;
  }

  /** 将 subject.transform 落到 mesh 上（scale = 平面高度，米；宽 = 高 × aspect） */
  function applyTransform(entry, t = {}) {
    const cur = entry.subject.transform;
    if (Array.isArray(t.position) && t.position.length === 3) cur.position = t.position.slice();
    if (Array.isArray(t.rotation) && t.rotation.length === 3) cur.rotation = t.rotation.slice();
    if (Number.isFinite(t.scale)) cur.scale = t.scale;
    const [x, y, z] = cur.position;
    entry.mesh.position.set(x, y, z);
    const h = cur.scale;
    entry.mesh.scale.set(h * entry.subject.aspect, h, 1);
    entry.mesh.rotation.set(cur.rotation[0], cur.rotation[1], cur.rotation[2]);
    if (entry.grid) entry.grid.scale.set(h * entry.aspect, 1, h * entry.aspect);
  }

  /** 选中（id 不存在时清选中）：选中框只画在选中平面上 */
  function setSelected(id) {
    selectedId = planes.has(id) ? id : null;
    planes.forEach((e) => {
      e.edge.visible = e.id === selectedId;
    });
    return selectedId;
  }

  /**
   * 加一张参考图（同 id 先删旧的 → 与物体层的「同 id 覆盖」同语义）。
   * @param {object} subject image 主体（见 sceneFile.js 的 buildImageSubject）
   * @returns {Promise<{ ok: boolean, id?: string, error?: string }>}
   */
  async function add(subject) {
    const s = subject && typeof subject === 'object' ? subject : {};
    const id = typeof s.id === 'string' && s.id ? s.id : `img-${Date.now().toString(36)}-${planes.size}`;
    const src = s.src && typeof s.src === 'object' ? s.src : null;
    if (!src?.value) return { ok: false, error: '参考图缺少 src.value' };
    if (src.mode === 'data' && src.value.length > 4 * 1024 * 1024) {
      return { ok: false, error: `内嵌图片 ${src.value.length} 字符 > 4M，先压缩` };
    }
    if (planes.has(id)) remove(id);
    let img;
    try {
      img = await loadImageElement(src);
    } catch (err) {
      return { ok: false, error: `「${s.label ?? id}」加载失败：${err.message}` };
    }
    const texture = new THREE.Texture(img);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.needsUpdate = true;
    const material = new THREE.MeshBasicMaterial({
      map: texture,
      transparent: true,
      opacity: Number.isFinite(s.opacity) ? Math.min(1, Math.max(0, s.opacity)) : 1,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(PLANE_GEOM, material);
    mesh.name = `refplane-${id}`;
    mesh.renderOrder = 999;
    const edge = makeEdge();
    const grid = makeGrid();
    mesh.add(edge);
    mesh.add(grid);
    group.add(mesh);
    const entry = {
      id,
      subject: {
        kind: 'image',
        id,
        label: s.label ?? '参考图',
        src: { mode: src.mode === 'file' ? 'file' : 'data', value: src.value },
        transform: {
          position: s.transform?.position?.slice?.() ?? [0, 0, 0],
          rotation: s.transform?.rotation?.slice?.() ?? [0, 0, 0],
          scale: Number.isFinite(s.transform?.scale) ? s.transform.scale : 2,
        },
        billboard: !!s.billboard,
        opacity: Number.isFinite(s.opacity) ? s.opacity : 1,
        /* 没给宽高比就按原图比例出平面（照片不变形） */
        aspect:
          Number.isFinite(s.aspect) && s.aspect > 0
            ? s.aspect
            : img.naturalWidth / img.naturalHeight,
        source: s.source ?? null,
      },
      mesh,
      texture,
      edge,
      grid,
    };
    planes.set(id, entry);
    applyTransform(entry, entry.subject.transform);
    setSelected(id);
    return { ok: true, id };
  }

  /** 删一张：几何共享不释放，材质 / 贴图 / 选中框 / 网格逐样释放 */
  function remove(id) {
    const e = planes.get(id);
    if (!e) return false;
    group.remove(e.mesh);
    e.mesh.remove(e.edge);
    e.mesh.remove(e.grid);
    e.edge.material.dispose();
    e.grid.geometry.dispose();
    e.grid.material.dispose();
    e.texture.dispose();
    e.mesh.material.dispose();
    planes.delete(id);
    if (selectedId === id) setSelected([...planes.keys()][0] ?? null);
    return true;
  }

  /** 改属性：transform / billboard / opacity / label / aspect（平面不存在返回 false） */
  function update(id, patch = {}) {
    const e = planes.get(id);
    if (!e) return false;
    if (Number.isFinite(patch.aspect) && patch.aspect > 0) e.subject.aspect = patch.aspect;
    if (typeof patch.billboard === 'boolean') e.subject.billboard = patch.billboard;
    if (typeof patch.label === 'string' && patch.label) e.subject.label = patch.label;
    if (Number.isFinite(patch.opacity)) {
      e.subject.opacity = Math.min(1, Math.max(0, patch.opacity));
      e.mesh.material.opacity = e.subject.opacity;
    }
    applyTransform(e, patch.transform ?? {});
    return true;
  }

  const removeMany = (ids) => (Array.isArray(ids) ? ids : []).filter((id) => remove(id)).length;
  function clear() {
    [...planes.keys()].forEach((id) => remove(id));
  }
  const list = () => [...planes.values()].map((e) => e.subject);
  const get = (id) => planes.get(id)?.subject ?? null;
  const count = () => planes.size;

  /** 整层显隐（面板「隐藏全部」，对着角色单独摆时用） */
  function setVisibleAll(on) {
    allVisible = !!on;
    group.visible = allVisible;
    return allVisible;
  }

  /** 每帧：billboard 平面正对相机（自由平面不动） */
  function applyBillboard() {
    if (!camera) return;
    planes.forEach((e) => {
      if (!e.subject.billboard) return;
      e.mesh.quaternion.copy(camera.quaternion);
      e.mesh.updateMatrixWorld(true);
    });
  }

  /** 选中平面朝向当前相机（对齐照片视角）：复制相机旋转并退出 billboard */
  function setAimToCamera() {
    const e = selectedId ? planes.get(selectedId) : null;
    if (!e || !camera) return null;
    const rot = new THREE.Euler().setFromQuaternion(camera.quaternion, 'YXZ');
    const rotation = [rot.x, rot.y, rot.z].map((v) => Math.round(v * 1e4) / 1e4);
    e.subject.billboard = false;
    applyTransform(e, { rotation });
    return rotation;
  }

  /** 参考网格显隐（选中平面） */
  function setGridVisible(on) {
    const e = selectedId ? planes.get(selectedId) : null;
    if (!e) return false;
    e.grid.visible = !!on;
    return e.grid.visible;
  }

  /** 射线点选：命中最靠近相机的平面并选中（没命中返回 null） */
  function pickAt(clientX, clientY, domElement) {
    if (!planes.size || !domElement) return null;
    const rect = domElement.getBoundingClientRect();
    ndc.set(
      ((clientX - rect.left) / rect.width) * 2 - 1,
      -((clientY - rect.top) / rect.height) * 2 + 1,
    );
    raycaster.setFromCamera(ndc, camera);
    const hits = raycaster.intersectObjects([...planes.values()].map((e) => e.mesh), false);
    if (!hits.length) return null;
    return setSelected(hits[0].object.name.replace(/^refplane-/, ''));
  }

  const exportSubjects = () => list();

  /** 套用场景文件里的参考图：整层重建（导出侧写全部，套用侧全建，往返忠实） */
  async function applySubjects(subjects) {
    const incoming = Array.isArray(subjects) ? subjects : [];
    const errors = [];
    let applied = 0;
    for (const s of incoming) {
      const r = await add(s);
      if (r.ok) applied += 1;
      else errors.push(r.error);
    }
    return { applied, total: incoming.length, warnings: [], errors };
  }

  /** 卸载：贴图与材质全部释放（不留 GPU 纹理） */
  function dispose() {
    clear();
    group.removeFromParent();
  }

  return {
    group,
    add,
    remove,
    update,
    removeMany,
    clear,
    list,
    get,
    count,
    select: setSelected,
    get selectedId() {
      return selectedId;
    },
    selectedSubject: () => (selectedId ? planes.get(selectedId)?.subject ?? null : null),
    pickAt,
    applyBillboard,
    setVisibleAll,
    get allVisible() {
      return allVisible;
    },
    setAimToCamera,
    setGridVisible,
    get gridVisible() {
      const e = selectedId ? planes.get(selectedId) : null;
      return e ? e.grid.visible : false;
    },
    exportSubjects,
    applySubjects,
    dispose,
    MAX_IMAGE_BYTES,
  };
}



