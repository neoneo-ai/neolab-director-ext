/**
 * 道具运行时（Prop Runtime）：把场景文件 v2 的 prop 主体**摆进 three 场景**。
 *
 * 分工：物体「长什么样、存什么」在 core/propKit.js（纯数据，Node 也读得懂）；
 * 本文件只做 THREE 侧的几何构建 / 骨骼挂载 / 贴地 / 释放。
 *
 * 三条硬规矩（都是为了让「导出 → 套用」可靠）：
 *  1. 道具局部系统一「原点在底面中心」→ 贴地 = 把包围盒最低点压到 GROUND_Y，
 *     不信模型自己给的原点（GLB 的原点千奇百怪，一律按包围盒算）。
 *  2. 挂到骨骼上用 `Object3D.attach`（保世界变换）后**存局部偏移**：素体换姿势物体跟着走，
 *     文件里存的偏移与骨架当前姿态无关，换素体 / 换姿势都能套。
 *  3. 同 id 覆盖：套用场景文件时按 id 增删，不清空用户手摆的其它物体。
 */
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

import { GROUND_Y } from './scene.js';
import { isPoseableBone } from './boneFilter.js';
import { shortBoneName } from '../pose/boneCodec.js';
import { assetUrl } from './appBase.js';
import {
  BOW_DRAW_MAX,
  BOW_DRAW_GESTURE,
  BOW_R,
  bowGripWorld,
  GRIP_PALM_INSET_M,
  PROP_REGISTRY_URL,
  defaultAttachLocal,
  eulerDegToQuat,
  fistCenterOf,
  freeSpotOf,
  gripSpecOf,
  handGripParams,
  listPropOptions,
  palmNormalLocal,
  parsePropRegistry,
  propGripWorld,
  propSpec,
  quatRotate,
} from './propKit.js';
import { checkPropPenetration, detectSelfIntersection } from '../pose/selfIntersection.js';

/** 道具根节点名（导出截图 / 测试 / 拾取靠它找） */
export const PROP_GROUP_NAME = '__poseProps__';
/** GLB 归一化到的目标高度（米）：任意模型按包围盒缩到 1m，注册表 scale 与用户 scale 再叠加 */
export const GLB_NORM_HEIGHT = 1.0;

/** 内置道具配色：木色家具 / 金属器械 / 软垫与球类 */
const PROP_COLORS = {
  chair: 0xb98755,
  stool: 0xb98755,
  table: 0xa9743f,
  box: 0xc08a52,
  barrel: 0x9c6b3c,
  pedestal: 0xb9b2a6,
  rail: 0x8f96a3,
  cylinder: 0x9aa2ad,
  sphere: 0x6f9ecf,
  ball: 0xd9784a,
  ramp: 0x7f8b6f,
  mat: 0x4f7f96,
  sword: 0xb9c0c8,
  dagger: 0xb9c0c8,
  spear: 0x9a7b4f,
  stick: 0x8c5a2b,
  staff: 0x8c5a2b,
  bow: 0x8c5a2b,
  arrow: 0xc2ab86,
  shield: 0x6f7f92,
};
const FALLBACK_COLOR = 0xa89a86;

/** 内置道具 PBR 参数（按类型）：木家具中粗糙零金属 / 金属器械高金属低粗糙 / 软垫球类高粗糙。
 *  glb 导出带这些参数 → Blender 渲出木 / 金属 / 织物质感，不再一把 clay。 */
const PROP_PBR = {
  chair: { roughness: 0.7, metalness: 0 },
  stool: { roughness: 0.7, metalness: 0 },
  table: { roughness: 0.65, metalness: 0 },
  box: { roughness: 0.75, metalness: 0 },
  barrel: { roughness: 0.7, metalness: 0 },
  pedestal: { roughness: 0.9, metalness: 0 },
  rail: { roughness: 0.4, metalness: 0.85 },
  cylinder: { roughness: 0.35, metalness: 0.9 },
  sphere: { roughness: 0.5, metalness: 0.1 },
  ball: { roughness: 0.6, metalness: 0 },
  ramp: { roughness: 0.8, metalness: 0 },
  mat: { roughness: 0.9, metalness: 0 },
  sword: { roughness: 0.3, metalness: 0.95 },
  dagger: { roughness: 0.3, metalness: 0.95 },
  spear: { roughness: 0.7, metalness: 0 },
  stick: { roughness: 0.75, metalness: 0 },
  staff: { roughness: 0.7, metalness: 0 },
  bow: { roughness: 0.6, metalness: 0 },
  arrow: { roughness: 0.55, metalness: 0.2 },
  shield: { roughness: 0.45, metalness: 0.7 },
};

/** 按短名 / 后缀找骨骼：场景文件存短名，模型自带 mixamorig 前缀 */
export function findPropBoneByName(hips, name) {
  if (!hips || !name) return null;
  const want = String(name);
  const shortOf = (n) => String(n).replace(/^mixamorig\d*[:._-]*/i, '');
  let exact = null;
  let loose = null;
  hips.traverse((b) => {
    if (!b.isBone) return;
    if (!exact && (shortOf(b.name) === want || b.name === want)) exact = b;
    if (!loose && b.name.endsWith(want)) loose = b;
  });
  return exact ?? loose;
}

/** GLB 字节 → gltf.scene（纯内存解析；GLTFLoader 对坏文件是**同步抛**，必须接住） */
function parseGlb(loader, bytes) {
  return new Promise((resolve, reject) => {
    const ab = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
    const fail = (err) => reject(new Error(`GLB 解析失败：${err?.message ?? err ?? '未知原因'}`));
    try {
      loader.parse(ab, '', (gltf) => resolve(gltf.scene ?? gltf.scenes?.[0] ?? null), fail);
    } catch (err) {
      fail(err);
    }
  });
}
/**
 * 只量**网格**的包围盒（贴地 / 尺寸判据）。
 * 必须排除选中圈（__propSelect__ 是 LineLoop）：它是物体的孩子，物体一倾斜圈也跟着倾斜，
 * 半径几十厘米的圈能把「最低点」压到地面以下 → 贴地就会凭空把家具抬起来（实测抬起 12cm）。
 * @param {THREE.Object3D} obj
 * @param {THREE.Box3} [target] 复用容器（避免每帧新建）
 */
export function propMeshBounds(obj, target = new THREE.Box3()) {
  target.makeEmpty();
  let meshes = 0;
  obj.traverse((o) => {
    if (!o.isMesh || !o.geometry?.attributes?.position) return;
    target.expandByObject(o);
    meshes += 1;
  });
  if (!meshes) target.setFromObject(obj); // 没有网格的怪东西：退回整体量（至少不返回空盒）
  return target;
}

/**
 * 道具**自身局部系**里的网格包围盒（米）：握点、长轴、柄半径都按这一份量。
 * 不能用 propMeshBounds —— 那是世界盒，物体已经挂在手上 / 转过 45° 时，
 * 「Y 高」量到的就不是道具长度了（斜握的棍会被当成一根短棍，握点随之跑偏）。
 * @param {THREE.Object3D} obj
 * @returns {{min: number[], max: number[], size: number[]}}
 */
export function propLocalBounds(obj) {
  obj.updateWorldMatrix(true, true);
  const inv = new THREE.Matrix4().copy(obj.matrixWorld).invert();
  const local = new THREE.Matrix4();
  const v = new THREE.Vector3();
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  obj.traverse((o) => {
    const attr = o.isMesh && o.geometry ? o.geometry.attributes.position : null;
    if (!attr) return;
    local.copy(inv).multiply(o.matrixWorld);
    for (let i = 0; i < attr.count; i += 1) {
      v.set(attr.getX(i), attr.getY(i), attr.getZ(i)).applyMatrix4(local);
      for (let k = 0; k < 3; k += 1) {
        const c = v.getComponent(k);
        if (c < min[k]) min[k] = c;
        if (c > max[k]) max[k] = c;
      }
    }
  });
  if (!Number.isFinite(min[0])) return { min: [-0.5, 0, -0.5], max: [0.5, 1, 0.5], size: [1, 1, 1] };
  return { min, max, size: [max[0] - min[0], max[1] - min[1], max[2] - min[2]] };
}



// ════════════════════════════════════════════════════════════
// 运行时
// ════════════════════════════════════════════════════════════
/**
 * @param {object} o
 * @param {THREE.Scene} o.scene 主场景（只往里加一个道具组节点，不动其它节点）
 * @param {string} [o.registryUrl] GLB 道具注册表地址（public/models/props/index.json）
 * @param {typeof fetch} [o.fetchImpl] 注入 fetch（测试里换成假实现）
 */
/** 骨骼世界坐标（米）：读 matrixWorld 的平移列，不新建 Vector3 */
function worldPosOf(node) {
  node.updateWorldMatrix(true, false);
  const e = node.matrixWorld.elements;
  return [e[12], e[13], e[14]];
}

/** 三元向量归一（纯数组，不依赖 propKit 的私有 vecUnit） */
function vecUnitArr(v) {
  const l = Math.hypot(v[0], v[1], v[2]);
  return l > 1e-9 ? [v[0] / l, v[1] / l, v[2] / l] : [0, 1, 0];
}

/**
 * 骨骼世界四元数：必须走 getWorldQuaternion（它先归一化掉缩放）。
 * 直接 setFromRotationMatrix(matrixWorld) 是错的 —— Mixamo 骨链的世界矩阵带着 0.01 的缩放，
 * 那套公式只对纯旋转矩阵成立，喂给它就退回「几乎单位四元数」：握持轴永远是世界 Z，
 * 手怎么转道具都不跟（这就是「手转了 90°，棍还是横着」的根因）。
 */
function worldQuatOf(node) {
  node.updateWorldMatrix(true, false);
  const q = new THREE.Quaternion();
  node.getWorldQuaternion(q);
  return [q.x, q.y, q.z, q.w];
}

/**
 * 四指近节（X1）的骨位（世界坐标，米）。**用 X1 的原点，不用 X1→X2 的中点**：
 * 指节原点不随手指屈伸移动，握点因此在「手张开」和「手握住」两种状态下是同一个点 ——
 * 拿中点当握点，先量握点再合手指，手指一弯握点就跑了（实测偏 2cm，柄看起来没进掌心）。
 */
function knucklePointsOf(handBone) {
  const pts = [];
  for (const child of handBone.children) {
    if (!child.isBone) continue;
    if (!/Hand(?:Thumb|Index|Middle|Ring|Pinky)1$/.test(shortBoneName(child.name))) continue;
    pts.push(worldPosOf(child));
  }
  return pts;
}

/** 握它那只手的链（手骨 + 指骨）短名：手指围住柄是握持本体，不报穿模 */
function gripChainKeysOf(capsules, side) {
  return (capsules ?? []).filter((c) => c.key.startsWith(`${side}Hand`)).map((c) => c.key);
}

export function createPropRuntime({ scene, registryUrl = assetUrl(PROP_REGISTRY_URL), fetchImpl = null, onGripPose = null } = {}) {
  if (!scene) throw new Error('createPropRuntime 需要 three.js 场景');
  const fetchImpl2 = fetchImpl ?? (typeof fetch === 'function' ? fetch : null);

  /** 道具根节点：整组进出，导出截图时整组隐藏 */
  const group = new THREE.Group();
  group.name = PROP_GROUP_NAME;
  scene.add(group);

  const loader = new GLTFLoader();
  /** id → 记录 { id, propKey, label, object, attach: { hips, bone } | null } */
  const records = new Map();
  /** GLB 模板缓存：同文件多次摆放只下载一次 */
  const glbTemplates = new Map();
  /** 注册表：拉不到 = 只剩内置道具（项目刚建时就是这个状态，不是错误） */
  let registry = { props: [] };
  let registryInfo = { loaded: false, errors: [] };
  let seq = 1;

  // ── 内置道具：按零件清单搭几何 ──
  function makePartGeometry(p) {
    if (p.type === 'box') return new THREE.BoxGeometry(p.size[0], p.size[1], p.size[2]);
    if (p.type === 'sphere') return new THREE.SphereGeometry(p.r, 24, 16);
    if (p.type === 'cylinder') return new THREE.CylinderGeometry(p.r, p.r, p.h, 24);
    /* prism = 三棱柱（横放）= 斜坡：「上坡 / 跳上箱子」这类姿势得有东西可站 */
    if (p.type === 'prism') {
      const g = new THREE.CylinderGeometry(p.r, p.r, p.h, 3);
      g.rotateZ(Math.PI / 2);
      return g;
    }
    /* arc = 圆弧（关于 +Y 对称）：弓这类弧形物 —— Torus 默认从 +X 起扫，旋到以 +Y 为中心 */
    if (p.type === 'arc') {
      const th = THREE.MathUtils.degToRad(p.arc ?? 180);
      const g = new THREE.TorusGeometry(p.R, p.r, 10, 32, th);
      g.rotateZ(Math.PI / 2 - th / 2);
      return g;
    }
    return null;
  }

  function buildBuiltin(spec, material = null) {
    const obj = new THREE.Group();
    const pbr = PROP_PBR[spec.id] ?? { roughness: 0.85, metalness: 0.05 };
    const mats = material ?? new THREE.MeshStandardMaterial({
      color: PROP_COLORS[spec.id] ?? FALLBACK_COLOR,
      roughness: pbr.roughness,
      metalness: pbr.metalness,
    });
    for (const p of spec.parts) {
      const geo = makePartGeometry(p);
      if (!geo) continue;
      const mesh = new THREE.Mesh(geo, mats);
      const c = p.center ?? [0, 0, 0];
      mesh.position.set(c[0], c[1], c[2]);
      /* 零件的局部欧拉（度）：弓弦两段要靠它折成 V 形，没给就保持默认朝向 */
      if (p.rotation) mesh.quaternion.fromArray(eulerDegToQuat(p.rotation));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      obj.add(mesh);
    }
    obj.userData.propKind = 'builtin';
    obj.userData.material = mats;
    return obj;
  }

  // ── GLB 道具：拉取 → 解析 → 包围盒归一化（底面中心为原点，高度归一到 1m） ──
  async function getGlbTemplate(file) {
    const cached = glbTemplates.get(file);
    if (cached) return cached;
    if (!fetchImpl2) throw new Error('没有可用的 fetch，读不到 GLB 道具');
    const base = String(registryUrl).replace(/index\.json$/, '');
    /* glb 也带时间戳防缓存：改过材质 / 几何的 glb 同名覆盖，HTTP 缓存会把旧副本
     * 喂回来（导演台里「改了没生效」）；同会话内 glbTemplates 仍命中不重拉。 */
    const url = `${base}${file}${base.includes('?') ? '&' : '?'}t=${Date.now()}`;
    const res = await fetchImpl2(url);
    if (!res.ok) throw new Error(`GLB 道具读取失败：${url} → HTTP ${res.status}`);
    const buf = await res.arrayBuffer();
    const root = await parseGlb(loader, new Uint8Array(buf));
    if (!root) throw new Error(`GLB 道具里没有场景节点：${file}`);
    root.traverse((o) => {
      if (!o.isMesh) return;
      o.castShadow = true;
      o.receiveShadow = true;
    });
    const box = new THREE.Box3().setFromObject(root);
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const h = Number.isFinite(size.y) && size.y > 1e-6 ? size.y : 1;
    const k = GLB_NORM_HEIGHT / h;
    root.scale.setScalar(k);
    root.position.set(-center.x * k, -box.min.y * k, -center.z * k);
    const template = new THREE.Group();
    template.name = `propTemplate:${file}`;
    template.add(root);
    template.userData.propKind = 'glb';
    template.userData.file = file;
    glbTemplates.set(file, template);
    return template;
  }

  // ── 变换工具 ──
  /**
   * 从模板生成一个可摆放的道具实例。
   * THREE 的 clone() 默认共享 geometry / material —— 同一模型摆 N 次只用一份 GPU 资源，
   * 因此 removeProp 绝不能 dispose 实例几何（会连带把模板的几何释放掉，下次 clone 拿到废几何），
   * 几何只能由 dispose()（卸载运行时）统一释放。
   */
  function buildGlb(template) {
    if (!template) throw new Error('GLB 模板不存在（解析未成功）');
    const obj = template.clone(true);
    obj.userData.propKind = 'glb';
    obj.userData.file = template.userData.file ?? null;
    return obj;
  }

  /**
   * 读出道具的变换（导出 / UI / 测试共用）。
   * 必须用 decompose 读旋转：道具带着缩放（GLB 归一化系数 × 注册表 scale × 用户 scale），
   * 直接 setFromRotationMatrix(matrixWorld) 会把缩放当旋转解 —— 导出的 rotationY 是错的
   * （实测 0.7 rad 在 scale=1.3 下变成 0.8939 rad，缩放越大偏得越多），
   * 写进场景文件就是「套用后朝向不对」。
   *
   * 三个旋转字段各有分工（三轴旋转上线后，只写 yaw 会把「弓斜握在手里」这类姿态存丢）：
   *  · rotation      —— **局部** Euler XYZ（弧度）：面板的 转X/转Y/转Z 读它、gizmo 写它
   *  · rotationY     —— 世界偏航（老字段，人读 / 老文件唯一来源）
   *  · quaternion    —— 世界四元数（场景文件 transform 的权威值）
   *  · localQuaternion —— 局部四元数（挂点物体的权威值，= attach.quaternion）
   */
  function transformOf(obj) {
    obj.updateWorldMatrix(true, false);
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3();
    obj.matrixWorld.decompose(pos, quat, scl);
    const euler = new THREE.Euler().setFromQuaternion(quat, 'YXZ');
    const local = new THREE.Euler().setFromQuaternion(obj.quaternion, 'XYZ');
    return {
      position: [pos.x, pos.y, pos.z],
      rotation: [local.x, local.y, local.z],
      rotationY: euler.y,
      /* 世界缩放（不是 object.scale）：挂在骨骼上的物体，局部缩放 = 世界缩放 ÷ 骨骼世界缩放
         （素体是厘米单位模型，骨骼世界缩放 0.01 → 局部缩放是世界的 100 倍）。
         导出/套用一律以世界缩放为准，否则每往返一次尺寸 ×100。 */
      scale: scl.x,
      quaternion: [quat.x, quat.y, quat.z, quat.w],
      localQuaternion: obj.quaternion.toArray(),
    };
  }

  /**
   * 写入旋转：`quaternion`（局部，权威）> `rotation`（局部 Euler XYZ，弧度）> `rotationY`（老字段，只转偏航）。
   * 三轴旋转时代，四元数才是无损载体（Euler 有万向锁），场景文件里的倾斜靠它逐位还原。
   * @returns {boolean} 是否用了三轴（false = 只写了偏航）
   */
  function applyRotation(obj, t = {}) {
    const q = t.quaternion;
    if (Array.isArray(q) && q.length === 4 && q.every((v) => Number.isFinite(v))) {
      obj.quaternion.fromArray(q).normalize();
      return true;
    }
    const r = t.rotation;
    if (Array.isArray(r) && r.length === 3 && r.every((v) => Number.isFinite(v))) {
      obj.rotation.set(r[0], r[1], r[2]);
      return true;
    }
    obj.rotation.set(0, Number.isFinite(t.rotationY) ? t.rotationY : 0, 0);
    return false;
  }

  /** 父级的世界缩放（挂在骨骼上时 = 骨架的世界缩放，自由摆放 = 1） */
  function parentWorldScaleOf(obj) {
    if (!obj.parent) return 1;
    obj.parent.updateWorldMatrix(true, false);
    const s = new THREE.Vector3().setFromMatrixScale(obj.parent.matrixWorld);
    return Number.isFinite(s.x) && Math.abs(s.x) > 1e-6 ? s.x : 1;
  }


/** 贴地：把包围盒最低点压到 GROUND_Y（局部原点在底面中心，只改 y） */
function groundObject(obj) {
  const box = propMeshBounds(obj);
  if (!Number.isFinite(box.min.y)) return 0;
  const shift = GROUND_Y - box.min.y;
  obj.position.y += shift;
  obj.updateWorldMatrix(true, false);
  return shift;
}

  function disposeObject(obj) {
    obj.traverse((o) => {
      if (!o.isMesh) return;
      o.geometry?.dispose?.();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      /* 内置道具的多个零件共用一份材质：逐网格 dispose 会重复释放，
         dispose 是幂等的，但重复调用没有意义 → 去重后释放 */
      for (const m of [...new Set(mats)]) m?.dispose?.();
    });
  }

  // ── 增删 ──
  /**
   * 生成一个道具。
   * @param {object} o { propKey, id, transform, attach, ground, hips, place, avoid }
   *   attach { bone, position?, quaternion? } = 生成后挂到某副骨架的骨骼上；
   *   position/quaternion 给了就用它当**局部偏移**（套用场景文件时的权威值），
   *   没给就保持刚摆好的世界位置（Object3D.attach 换算成局部）。
   *   place: 'free' = 落点自己找空位（XZ 换成空位格子的中心，Y 照贴地规则），
   *   配 avoid = 额外的已占矩形 `{ x, z, w, d }`：道具运行时不认识人，素体的占地由调用方量好喂进来。
   * @returns {Promise<{ ok, id?, label?, transform?, error?, warnings? }>}
   */
  async function addProp({ propKey, id = null, transform = null, attach = null, ground = true, hips = null, place = null, avoid = null } = {}) {
    const spec = propSpec(propKey, registry);
    if (!spec) return { ok: false, error: `道具定义不存在：${propKey}（内置道具表与 GLB 注册表里都没有）` };
    const propId = id ?? `prop-${seq++}`;
    if (records.has(propId)) removeProp(propId); // 同 id 覆盖：套用场景文件就靠这条

    let obj = null;
    try {
      obj = spec.kind === 'builtin' ? buildBuiltin(spec) : buildGlb(await getGlbTemplate(spec.file));
    } catch (err) {
      return { ok: false, error: String(err?.message ?? err) };
    }

    const warnings = [];
    obj.name = propId;
    obj.userData.propKey = propKey;
    obj.userData.propId = propId;
    group.add(obj);
    const t = transform ?? {};
    const scale = Number.isFinite(t.scale) && t.scale > 0 ? t.scale : Number.isFinite(spec.scale) && spec.scale > 0 ? spec.scale : 1;
    obj.scale.setScalar(scale);
    const p = Array.isArray(t.position) && t.position.length === 3 ? t.position : [0, 0, 0];
    obj.position.set(p[0], p[1], p[2]);
    applyRotation(obj, t); // quaternion（三轴，权威）> rotation > rotationY（老文件）
    obj.updateWorldMatrix(true, true);
    if (ground) groundObject(obj);

    if (place === 'free') {
      /* 空位摆放：先量自己占地，再找格子 —— 场上已摆的道具算已占，素体的占地由调用方喂进来。
         顺序固定，连点两次「添加」拿到的必然是两个格子（第一格已被自己占上） */
      const box = groundBoxOf(obj);
      const spot = freeSpotOf({
        w: box.w,
        d: box.d,
        occupied: [...groundFootprints(), ...(Array.isArray(avoid) ? avoid : [])],
      });
      obj.position.x = spot[0];
      obj.position.z = spot[1];
      obj.updateWorldMatrix(true, true);
      if (ground) groundObject(obj);
    }

    const rec = { id: propId, propKey, label: spec.label, object: obj, attach: null, draw: 0 };
    records.set(propId, rec);

    if (attach) {
      const a = attachToBone({ id: propId, hips, bone: attach.bone, matrix: attach.matrix, position: attach.position, quaternion: attach.quaternion, scale: attach.scale });
      if (!a.ok) {
        /* 挂不上不毁掉物体：留在原地自由摆放，并把原因说清楚
           （场景文件里的骨骼名在新素体上不存在是常态，静默丢物体最难查） */
        warnings.push(`挂点失效（${a.error}），已改为自由摆放`);
      }
    }
    return { ok: true, id: propId, label: spec.label, transform: transformOf(obj), warnings };
  }

  /** 一件物体在世界 XZ 上的占地（包围盒投影）：空位搜索吃这一份 */
  function groundBoxOf(obj) {
    obj.updateWorldMatrix(true, true);
    const box = new THREE.Box3().setFromObject(obj);
    return {
      x: (box.min.x + box.max.x) / 2,
      z: (box.min.z + box.max.z) / 2,
      w: box.max.x - box.min.x,
      d: box.max.z - box.min.z,
    };
  }

  /** 场上已摆道具的占地清单（挂在骨骼上的也算：它跟着人动，新物件的落点照样不能压在它身上） */
  function groundFootprints() {
    return [...records.values()].map((rec) => groundBoxOf(rec.object));
  }

  /** 移除一个道具（GLB 的几何与模板缓存共用，不 dispose，否则下次clone拿到已释放的几何） */
  function removeProp(id) {
    const rec = records.get(id);
    if (!rec) return false;
    rec.object.parent?.remove(rec.object);
    if (rec.object.userData.propKind !== 'glb') disposeObject(rec.object);
    records.delete(id);
    return true;
  }

  function clearAll() {
    for (const id of [...records.keys()]) removeProp(id);
  }

  // ── 骨骼挂载 ──
  /** 挂到骨骼上：attach 保世界变换，局部偏移写进 object 供导出 */
  function attachToBone({ id, hips, bone, position = null, quaternion = null, scale = null, matrix = null } = {}) {
    const rec = records.get(id);
    if (!rec) return { ok: false, error: `道具不存在：${id}` };
    const b = findPropBoneByName(hips, bone);
    if (!b) return { ok: false, error: `找不到骨骼：${bone}` };
    b.updateWorldMatrix(true, false);
    b.attach(rec.object);
    /* 骨骼链的世界矩阵是「转 → 缩 → 转」的乘积，带剪切（手骨各轴列长差几十倍）：
       只反旋转让局部偏移，会把「掌心外推 9cm」压成 1mm（沿短轴只剩 1/2380），画面就是棍子穿前臂；
       连 decompose 也保不住（decompose 丢剪切）。所以局部变换写整矩阵：局部 = 骨骼世界矩阵⁻¹ · 想要的世界变换，
       世界变换逐位复原，骨骼一动道具照旧跟着走。 */
    if (Array.isArray(matrix) && matrix.length === 16) {
      rec.object.matrixAutoUpdate = false;
      rec.object.matrix.fromArray(matrix);
      rec.object.matrixWorldNeedsUpdate = true;
    }
    if (Array.isArray(position) && position.length === 3) rec.object.position.fromArray(position);
    if (Array.isArray(quaternion) && quaternion.length === 4) rec.object.quaternion.fromArray(quaternion);
    if (Array.isArray(scale) && scale.length === 3) rec.object.scale.fromArray(scale);
    rec.object.updateWorldMatrix(true, true);
    rec.attach = { hips, bone: b };
    /* 普通挂载（腰 / 头 / 背 / 手背上放的箱子）不是「握」：局部偏移是用户摆的，换姿势不许被握姿重算抹掉 */
    rec.grip = false;
    return {
      ok: true,
      bone: b.name,
      local: { position: rec.object.position.toArray(), quaternion: rec.object.quaternion.toArray() },
    };
  }

  /**
   * 把长柄道具**握进手里**（刀剑棍矛 / 弓，挂点在手骨）。四步：
   *  1. 握点 = 拳心：四指近节（X1）骨位均值，再往掌心侧挪 8mm —— 现量骨位，任意姿势都准；
   *  2. 柄轴 = 手掌的**握持轴**（Hand 局部 +Z = 拇指→小指的指节连线）：手指围着它卷，
   *     所以柄穿过拳头、手指真的围得住。**不是**「前臂 → 手」那条方向 —— 柄顺胳膊摆就是
   *     「棍子顺着小臂长」，必穿小臂，而且手指怎么弯都围不上一根平行于手指的棍子；
   *  3. 两个方向（拇指侧 / 小指侧）都算一遍，取净空检查里穿模更轻的那头；
   *     豁免握它那只手的整条链（手指围住柄是握持本体，不是穿模），前臂 / 躯干 / 腿照查；
   *  4. 弓额外把弓面摆到「握弓手 ↔ 拉弓手」这条线上，拉弓量照两拳距离算。
   * 只动道具、不动骨骼：解穿模不能靠偷改用户的姿势（手往哪边摆是用户在摆）。
   * @param {object} o { id, hips, bone }
   * @returns {{ ok, bone, local, grip, side, penetration, flip, warnings }|{ ok: false, error }}
   *   grip = 该给这只手上什么手势（handGripParams 算的，UI 落骨）；非手骨挂点退回 defaultAttachLocal
   */
  function attachGrip({ id, hips, bone } = {}) {
    const rec = records.get(id);
    if (!rec) return { ok: false, error: `$道具不存在：${id}` };
    const b = findPropBoneByName(hips, bone);
    if (!b) return { ok: false, error: `$找不到骨骼：${bone}` };
    const short = shortBoneName(b.name);
    const side = /^Left/i.test(short) ? 'Left' : /^Right/i.test(short) ? 'Right' : null;
    if (!/Hand$|Wrist$/i.test(short) || !side) return attachToBone({ id, hips, bone, ...defaultAttachLocal(b.name) });
    hips.updateWorldMatrix(true, true);
    rec.object.updateWorldMatrix(true, true);
    const handPos = worldPosOf(b);
    const forearmBone = b.parent && b.parent.isBone ? b.parent : null;
    const forearmPos = forearmBone ? worldPosOf(forearmBone) : null;
    const boneQuat = worldQuatOf(b);
    /* 掌心法线（左 −Y / 右 +Y）：拳心要从指节骨往掌面里挪半个掌厚，柄才躺在掌心 */
    const palmN = quatRotate(boneQuat, palmNormalLocal(side));
    const fist = fistCenterOf({ hand: handPos, knuckles: knucklePointsOf(b), palmNormal: palmN, inset: GRIP_PALM_INSET_M });
    if (!fist) return { ok: false, error: `$量不到手骨位置：${rec.propKey}` };
    const box = propLocalBounds(rec.object);
    const scale = rec.object.getWorldScale(new THREE.Vector3()).x;
    const spec = gripSpecOf(rec.propKey, { scale, registry });
    /* 包围盒是**局部**尺寸（GLB 归一化到 1m 高），握持要的是世界尺寸 —— 照 scale 还原成米。
       2m 的齐眉棍归一化后局部只有 1m：拿局部长度当柄长，净空胶囊只盖住半根棍，
       戳到腿上的那半截查不出来；局部半径同理（手指照归一化半径合握，实际柄粗一倍）。 */
    const length = Number.isFinite(box.max.y) && Number.isFinite(box.min.y) ? Math.max(0.05, (box.max.y - box.min.y) * scale) : scale;
    /* 柄半径优先吃注册表的量测值（propGripMeasure 在柄身那一段量的中位半径）；
       没有量测才退包围盒 —— 包围盒的最小横截面常常是刀头 / 棍头，不是手握的那段。 */
    const radiusM = spec.handleRMeasured
      ? spec.handleR
      : Math.min(Math.max(0.005, (box.max.x - box.min.x) / 2), Math.max(0.005, (box.max.z - box.min.z) / 2)) * scale;
    const grip = handGripParams(rec.propKey, { radiusM, scale, registry });
    const body = detectSelfIntersection(hips);
    const excl = gripChainKeysOf(body.capsules, side);
    /* 弓是特例：弓面必须沿「握弓手 ↔ 拉弓手」这条线，弦的 nock 落在拉弓手里。
       拉弓手也豁免净空检查（弦钩在指头上是握持的本体，和握弓手的指头同理）。 */
    const isBow = rec.propKey === 'builtin:bow';
    const drawSide = side === 'Left' ? 'Right' : 'Left';
    const drawBone = isBow ? findPropBoneByName(hips, drawSide + 'Hand') : null;
    const drawFist = drawBone
      ? fistCenterOf({
          hand: worldPosOf(drawBone),
          knuckles: knucklePointsOf(drawBone),
          palmNormal: quatRotate(worldQuatOf(drawBone), palmNormalLocal(drawSide)),
          inset: GRIP_PALM_INSET_M,
        })
      : null;
    if (isBow && drawBone) excl.push(...gripChainKeysOf(body.capsules, drawSide));
    const foreAxis = forearmPos
      ? vecUnitArr([handPos[0] - forearmPos[0], handPos[1] - forearmPos[1], handPos[2] - forearmPos[2]])
      : null;
    /* 双手持械（棍术 / 长矛 / 大剑）：另一只手常常就搭在柄上。
       判据直接用「那只手的胶囊与柄轴是否相交」—— 比拿拳心到轴线的距离稳：
       拳心是估出来的，手掌贴柄时拳心可能差好几厘米，而胶囊相交正是用户看到的那处「杆穿手掌」。
       判成搭在柄上时：1) 那只手也上握姿（不然画面是「杆从摊开的手掌里穿过去」），
       2) 它的整条链从净空检查里豁免（手指围住柄是握持本体，不是穿模）。 */
    const otherSide = side === 'Left' ? 'Right' : 'Left';
    const otherHandCaps = (body.capsules ?? []).filter((c) => c.key.startsWith(`${otherSide}Hand`));
    const ptSegDist = (p, a, b) => {
      const dx = b[0] - a[0];
      const dy = b[1] - a[1];
      const dz = b[2] - a[2];
      const l2 = dx * dx + dy * dy + dz * dz;
      const t = l2 > 1e-12 ? Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy + (p[2] - a[2]) * dz) / l2)) : 0;
      return Math.hypot(p[0] - (a[0] + dx * t), p[1] - (a[1] + dy * t), p[2] - (a[2] + dz * t));
    };

    /* 候选：拇指侧（默认，刀剑的锋从拇指那侧出去）与反向 —— 各算一次净空，取穿模更轻的那头。
       弓的朝向由「弓梢朝上 + 弓面朝拉弓手」定死，没有第二头可选。 */
    const candidates = isBow
      ? [{ flip: false, w: bowGripWorld({ gripPoint: fist, handQuaternion: boneQuat, drawFist, forward: foreAxis, scale }) }]
      : [false, true].map((flip) => ({
          flip,
          w: propGripWorld(rec.propKey, { gripPoint: fist, handQuaternion: boneQuat, scale, length, radiusM, flip, registry }),
        }));
    /* 弓弦擦过握弓手的前臂是真实射箭的样子（护臂就是为这个存在的）：弦那两段额外豁免握弓手的前臂，
       弓臂不许 —— 把「弦贴着弓臂过去」当成穿模报，会逼着人把弓推出画面。 */
    const bowArmKeys = isBow ? (body.capsules ?? []).filter((c) => c.key === `${side}Arm` || c.key === `${side}ForeArm`).map((c) => c.key) : [];
    let best = null;
    for (const cand of candidates) {
      if (!cand.w) continue;
      const shaftA = cand.w.shaft ? cand.w.shaft.a : cand.w.shafts[0]?.a;
      const shaftB = cand.w.shaft ? cand.w.shaft.b : cand.w.shafts[0]?.b;
      const shaftR = cand.w.shaft ? cand.w.shaft.r : radiusM;
      /* 另一只手搭在这根柄上（它和柄轴的那条胶囊相交）→ 也算握持，不报穿模 */
      const otherOnShaft = !isBow && otherHandCaps.length > 0 && !!shaftA
        && checkPropPenetration([{ key: rec.id, a: shaftA, b: shaftB, r: shaftR }], otherHandCaps, { excludeKeys: [] }).pairs.length > 0;
      const exclHere = otherOnShaft ? [...excl, ...gripChainKeysOf(body.capsules, otherSide)] : excl;
      let pen;
      if (isBow) {
        const limb = cand.w.shafts.filter((seg) => seg.part !== 'string').map((seg) => ({ key: rec.id, ...seg }));
        const string = cand.w.shafts.filter((seg) => seg.part === 'string').map((seg) => ({ key: rec.id, ...seg }));
        const pLimb = checkPropPenetration(limb, body.capsules, { excludeKeys: exclHere });
        const pStr = checkPropPenetration(string, body.capsules, { excludeKeys: [...exclHere, ...bowArmKeys] });
        const pairs = [...pLimb.pairs, ...pStr.pairs];
        pen = { pairs, worstCm: pairs.reduce((m, p) => Math.max(m, p.overlapCm), 0) };
      } else {
        pen = checkPropPenetration([{ key: rec.id, ...cand.w.shaft }], body.capsules, { excludeKeys: exclHere });
      }
      const score = pen.pairs.length * 1000 + pen.worstCm;
      if (!best || score < best.score) best = { ...cand, pen, score, otherOnShaft };
    }
    if (!best) return { ok: false, error: `$握姿算不出来（量不到手骨/握持轴）：${rec.propKey}` };
    const w = best.w;
    const pen = best.pen;
    /* 拉弓量照两拳距离算出来，先重建弦再挂骨头 —— 弦的 V 形要正好收到拉弓手 */
    if (isBow) setBowDraw(id, w.draw);
    const worldScale = rec.object.getWorldScale(new THREE.Vector3());
    const mWorld = new THREE.Matrix4()
      .compose(new THREE.Vector3(w.position[0], w.position[1], w.position[2]), new THREE.Quaternion().fromArray(w.quaternion), worldScale);
    const pL = new THREE.Vector3();
    const qL = new THREE.Quaternion();
    const sL = new THREE.Vector3();
    const localM = new THREE.Matrix4().copy(b.matrixWorld).invert().multiply(mWorld);
    localM.decompose(pL, qL, sL);
    const local = { position: pL.toArray(), quaternion: qL.toArray(), scale: sL.toArray(), matrix: localM.elements.slice() };
    const a = attachToBone({ id, hips, bone, matrix: local.matrix, position: local.position, quaternion: local.quaternion, scale: local.scale });
    if (!a.ok) return a;
    /* 记下「这件是握进去的」：换姿势之后要按新骨骼重握、重新合手指（普通挂载不重算） */
    rec.grip = true;
    /* 双手持械：候选循环里已经按「另一只手的胶囊与候选柄轴相交」判过（见 otherOnShaft），
       这里直接把它翻成要落的握姿。放好之后的轴就是候选轴（local = bone⁻¹·世界，逐位复原），
       不需要再用矩阵反推一遍 —— 那条路会经过 decompose，骨骼链一带缩放就出 NaN。 */
    const secondGrip = !isBow && best.otherOnShaft
      ? { side: otherSide, gesture: grip.gesture, curl: grip.curl, spread: grip.spread }
      : null;
    const penFinal = pen;
    const warnings = [];
    if (isBow) {
      const reach = (BOW_R + BOW_DRAW_MAX) * scale;
      if (drawBone && w.handGap > reach + 0.05) {
        warnings.push(`拉弓手离握弓手 ${(w.handGap * 100).toFixed(0)}cm，超过这把弓的最大拉程 ${(reach * 100).toFixed(0)}cm：弦只能拉到 ${(reach * 100).toFixed(0)}cm（已按满弓摆），把拉弓手收到 ${(BOW_R * scale * 100).toFixed(0)}cm 左右弦才够得着`);
      }
      /* 弦只能沿弓面走：拉弓手要是离开弓面（多半是手腕把弓端平了），nock 就够不到它 —— 照实报 */
      if (drawBone && drawFist && w.nock) {
        const gap = Math.hypot(w.nock[0] - drawFist[0], w.nock[1] - drawFist[1], w.nock[2] - drawFist[2]);
        if (gap > 0.08) {
          warnings.push(`弦够不到拉弓手（差 ${(gap * 100).toFixed(0)}cm）：拉弓手要落在弓面里 —— 用「手部」的掌向把手腕转一下、让弓立起来，或把拉弓手挪到握弓手正后方`);
        }
      }
      if (!drawBone) warnings.push(`场上没有 ${drawSide}Hand 骨：弓只能单手持，拉弓量按前臂方向估`);
    }
    if (pen.pairs.length) {
      const who = [...new Set(pen.pairs.map((p) => p.bone))].slice(0, 3).join('、');
      warnings.push(`道具仍与身体相交（${who}，最深 ${pen.worstCm}cm）：握持点没动，要挪开得改姿势（转手腕 / 抬胳膊）`);
    }
    return {
      ok: true,
      bone: a.bone,
      local,
      grip,
      side,
      flip: best.flip,
      penetration: penFinal,
      warnings,
      draw: w.draw,
      /* 另一只手也搭在柄上（双手持棍 / 长矛 / 大剑）：它同样要上握姿，否则画面是「杆从摊开的手掌里穿过去」 */
      secondGrip,
      drawPose: isBow ? { side: drawSide, gesture: BOW_DRAW_GESTURE.gesture, curl: BOW_DRAW_GESTURE.curl, spread: BOW_DRAW_GESTURE.spread } : null,
    };
  }
  /**
   * 换姿势之后把手重新握进道具。挂点在手骨上的道具照当前骨骼位置重算一遍 attachGrip：
   *  1. 握点照新姿势的拳心、柄轴照新的握持轴，手指照握姿重新合上（换姿势会把手抹回张开）；
   *  2. 净空照新姿势重算，拉弓手照新的两手距离重新拉弓、重新钩弦；
   *  3. 只动道具与手指，骨骼照用户摆的 —— 解穿不靠偷改姿势。
   * 落手势走宿主给的 onGripPose（与面板「挂到骨骼」同一条通道），history 关掉：
   * 换姿势这一次动作在撤销栈里只占一条，不该被握姿拆成第二条。
   * @param {THREE.Bone} [hips] 活动骨架的髋骨，省略 = 用挂点自己记着的骨架
   * @returns {{ refreshed: number, warnings: string[] }}
   */
  function refreshGrips(hips = null) {
    const out = { refreshed: 0, warnings: [] };
    for (const rec of records.values()) {
      const bone = rec.attach?.bone;
      if (!bone || !bone.isBone) continue;
      /* 只重握「握进去」的那批：手背上挂的箱子、用户自己调过朝向的道具都不动 */
      if (!rec.grip) continue;
      const short = shortBoneName(bone.name);
      if (!/Hand$|Wrist$/i.test(short)) continue;
      /* 传短名字符串：attachGrip 收的是骨名（面板那条路也是），
         直接把 Bone 对象塞进去会「找不到骨骼」，重握静默失败（换姿势后手指就一直是张开的） */
      const res = attachGrip({ id: rec.id, hips: rec.attach.hips ?? hips, bone: short });
      if (!res.ok) {
        out.warnings.push(`${rec.label}：${res.error}`);
        continue;
      }
      if (res.grip && res.side) onGripPose?.({ side: res.side, gesture: res.grip.gesture, curl: res.grip.curl, spread: res.grip.spread }, { history: false });
      if (res.secondGrip) onGripPose?.(res.secondGrip, { history: false });
      if (res.drawPose) onGripPose?.(res.drawPose, { history: false });
      out.warnings.push(...(res.warnings ?? []));
      out.refreshed += 1;
    }
    return out;
  }

  /** 从骨骼上取下（回到道具组，世界位置不变） */
  function detach(id) {
    const rec = records.get(id);
    if (!rec) return { ok: false, error: `道具不存在：${id}` };
    group.attach(rec.object);
    rec.attach = null;
    rec.grip = false;
    /* 取下 = 回到自由摆放：把 attachGrip 关掉的 matrixAutoUpdate 放回来，否则之后的拖拽 / 转角度全不动 */
    rec.object.matrixAutoUpdate = true;
    rec.object.updateMatrix();
    return { ok: true };
  }

  /**
   * 卸掉挂在某副骨架上的全部物体（删素体 / 换素体前必调）。
   * 物体挂在骨骼下面 = 骨骼在谁的树里，谁被 dispose 掉时物体会跟着从场景里消失，
   * 而 records 里还留着这条 → UI 列表有它、画面里没有它。所以删骨架前必须先把物体摘下来。
   * @param {THREE.Object3D} hips 要被移除/替换的那副骨架的髋骨
   * @returns {number} 摘下来的物体数
   */
  function dropAttachedTo(hips) {
    if (!hips) return 0;
    let n = 0;
    for (const rec of records.values()) {
      if (rec.attach && rec.attach.hips === hips) {
        group.attach(rec.object);
        rec.attach = null;
        n++;
      }
    }
    return n;
  }

  /**
   * 改变换（UI 滑块 / gizmo / 套用场景文件共用；scale 一律按**世界缩放**理解）。
   * 旋转三选一，优先级 quaternion > rotation > rotationY：
   *  · quaternion [x,y,z,w] —— 局部四元数（三轴无损；场景文件 / gizmo 用）
   *  · rotation   [x,y,z]   —— 局部 Euler XYZ（面板的 转X/转Y/转Z）
   *  · rotationY  number    —— 只转偏航（老字段 / 「转朝向」这类快捷操作）
   */
  function setTransform(id, {
    position = null,
    rotation = null,
    quaternion = null,
    rotationY = null,
    scale = null,
    ground = false,
  } = {}) {
    const rec = records.get(id);
    if (!rec) return { ok: false, error: `道具不存在：${id}` };
    /* 挂进手里那一步把 matrixAutoUpdate 关了（整份局部矩阵才是权威，decompose 会丢剪切）：
       用户手动改变换时必须把它放回来，否则「转X°」写进 position/quaternion 却不动画面 */
    if (rec.object.matrixAutoUpdate === false) {
      rec.object.matrixAutoUpdate = true;
      rec.grip = false; // 手动改过 = 不再按握姿重算（下一次换姿势不该把手摆的朝向抹掉）
    }
    if (Array.isArray(position) && position.length === 3) rec.object.position.fromArray(position);
    if (Array.isArray(quaternion) || Array.isArray(rotation) || Number.isFinite(rotationY)) {
      applyRotation(rec.object, { quaternion, rotation, rotationY });
    }
    /* 挂在骨骼上时局部缩放要除掉骨骼的世界缩放，否则「缩放 1.2」写进去变成 120 */
    if (Number.isFinite(scale) && scale > 0) rec.object.scale.setScalar(scale / parentWorldScaleOf(rec.object));
    rec.object.updateWorldMatrix(true, true);
    if (ground) groundObject(rec.object);
    return { ok: true, transform: transformOf(rec.object) };
  }

  /**
   * 重新贴地（把包围盒最低点压到 GROUND_Y）。
   * 旋转 / 缩放都会改变包围盒 —— 家具转个倾斜角之后原来贴地的那条腿可能已经悬空或陷进地面，
   * 所以「转完 / 缩完」要能再贴一次地（UI 与拖拽收尾共用）。
   */
  function groundProp(id) {
    const rec = records.get(id);
    if (!rec) return { ok: false, error: `道具不存在：${id}` };
    const shift = groundObject(rec.object);
    return { ok: true, shift };
  }

  /**
   * 拉弓 / 撒手：重建内置道具的零件（弓弦折成 V 形），物体自身的变换与挂点一律不动。
   * 只有认了 dynamicParts 的道具吃这个动作（现在是 bow）；其余按「不支持」出声，
   * 免得面板摆一个「拉了没反应」的控件。
   * @param {string} id 道具实例 id
   * @param {number} amount 拉弓量 0..1
   */
  function setBowDraw(id, amount = 0) {
    const rec = records.get(id);
    if (!rec) return { ok: false, error: `道具不存在：${id}` };
    const spec = propSpec(rec.propKey, registry);
    if (!spec?.dynamicParts) return { ok: false, error: `道具不支持拉形变：${rec.propKey}` };
    const obj = rec.object;
    const n = Number(amount);
    const draw = Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0;
    /* 旧零件的几何是这份实例自己造的 → 释放；材质共用 → 留给新零件，不许 dispose */
    for (const child of [...obj.children]) {
      if (!child.isMesh) continue; // 选中圈（LineLoop）是物体的孩子，不是零件
      child.geometry?.dispose?.();
      obj.remove(child);
    }
    const rebuilt = buildBuiltin({ ...spec, parts: spec.dynamicParts({ draw }) }, obj.userData.material ?? null);
    obj.add(...rebuilt.children); // Object3D.add 会把孩子从 rebuilt 上摘下来
    obj.userData.material = rebuilt.userData.material;
    rec.draw = draw;
    obj.updateWorldMatrix(true, true);
    if (isGrounded(id)) groundObject(obj); // 弦的位置变了 → 重新量最低点，别让它沉进地板
    return { ok: true, draw, transform: transformOf(obj) };
  }

  /**
   * 飞行（脚本的道具通道）：把道具推到「脱手点 + 方向 × 距离」的那一格。
   * 脱手点每帧现量（挂点骨骼此刻的世界位置），不存状态 —— 播放头来回扫同一个时刻
   * 必须得到同一个位置，否则逐帧截图会串出第二条轨迹。
   * travel = 0 是「还在手上」：挂回骨骼跟着手走（撒手之前那一半拍）。
   * 长轴（局部 +Y）转到飞行方向：道具表里箭「立着」定义、头在 +Y 那端，
   * 转完才是箭头朝目标、箭尾留在弓上。
   * @param {string} id 道具实例 id
   * @param {object} o { hips, bone, vector, travel } vector = 世界单位向量，travel = 米
   */
  function flyProp(id, { hips = null, bone = null, vector = null, travel = 0 } = {}) {
    const rec = records.get(id);
    if (!rec) return { ok: false, error: `道具不存在：${id}` };
    const t = Number.isFinite(travel) ? Math.max(0, travel) : 0;
    if (t === 0) {
      if (rec.attach?.bone === findPropBoneByName(hips, bone)) return { ok: true, travel: 0, transform: transformOf(rec.object) };
      return attachToBone({ id, hips, bone });
    }
    const b = hips && bone ? findPropBoneByName(hips, bone) : null;
    if (!b) return { ok: false, error: `飞行要贴着挂点骨骼算脱手点，找不到骨骼：${bone ?? '(没给 bone)'}` };
    const v = Array.isArray(vector) && vector.length === 3 ? new THREE.Vector3(...vector.map(Number)) : null;
    if (!v || !Number.isFinite(v.lengthSq()) || v.lengthSq() < 1e-9) {
      return { ok: false, error: `飞行方向算不出来：${vector ? vector.join(', ') : '(没给 vector)'}` };
    }
    b.updateWorldMatrix(true, false);
    const origin = new THREE.Vector3();
    b.getWorldPosition(origin);
    group.attach(rec.object); // 从骨骼上摘到道具组：此后不再跟着手走
    rec.attach = null;
    const dir = v.normalize();
    rec.object.position.copy(origin).addScaledVector(dir, t);
    rec.object.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    rec.object.updateWorldMatrix(true, true);
    return { ok: true, travel: t, transform: transformOf(rec.object) };
  }

  /**
   * 物体现在是不是贴着地面（只量网格）。
   * 面板改角度时要用它判断「改完要不要放回地面」——不能看「离地输入 == 0」：
   * 贴地物体的原点 y 是 GROUND_Y（-0.01），那个判据永远判成「离地」，
   * 于是转个倾斜角就沉进地板（实测 -0.13m）。
   */
  function isGrounded(id) {
    const rec = records.get(id);
    if (!rec || rec.attach) return false;
    const box = propMeshBounds(rec.object);
    return !box.isEmpty() && Math.abs(box.min.y - GROUND_Y) < 1e-3;
  }

  // ── 读出（导出 / UI / 测试共用） ──
  function summaryOf(rec) {
    const t = transformOf(rec.object);
    return {
      id: rec.id,
      propKey: rec.propKey,
      label: rec.label,
      attached: !!rec.attach,
      bone: rec.attach ? shortBoneName(rec.attach.bone.name) : null,
      position: t.position.map((v) => +v.toFixed(4)),
      /** 局部 Euler XYZ（弧度）：面板的 转X/转Y/转Z 读它 */
      rotation: t.rotation.map((v) => +v.toFixed(5)),
      rotationY: +t.rotationY.toFixed(5),
      scale: +t.scale.toFixed(4),
    };
  }

  const list = () => [...records.values()].map(summaryOf);

  /**
   * 导出成场景文件的 prop 主体。
   * @param {object} o { subjectIdOf } subjectIdOf(hips) → 该骨架在场景文件里的 rig 主体 id
   *   （挂点必须写主体 id：物体挂在第几副骨架上，套用时才知道对哪一副）
   */
  function snapshot({ subjectIdOf = null } = {}) {
    return [...records.values()].map((rec) => {
      const t = transformOf(rec.object);
      const subject = {
        kind: 'prop',
        id: rec.id,
        label: rec.label,
        propKey: rec.propKey,
        transform: {
          position: t.position.map((v) => +v.toFixed(6)),
          /* 三轴旋转的权威值（世界四元数）：只写 rotationY 会把倾斜存丢 ——
             「弓斜着握在手里」这类姿态的倾斜角才是主要信息。rotationY 保留给人读 / 老版本读 */
          quaternion: t.quaternion.map((v) => +v.toFixed(6)),
          rotationY: +t.rotationY.toFixed(6),
          scale: +t.scale.toFixed(6),
        },
        attach: null,
      };
      if (rec.attach) {
        subject.attach = {
          subject: subjectIdOf ? subjectIdOf(rec.attach.hips) : null,
          bone: shortBoneName(rec.attach.bone.name),
          position: rec.object.position.toArray().map((v) => +v.toFixed(6)),
          quaternion: rec.object.quaternion.toArray().map((v) => +v.toFixed(6)),
          /* 骨骼局部缩放一起存：手骨的世界矩阵是非均匀的（各轴列长差几十倍），
             只存位置 + 四元数套用时缩放落不回「世界 1 米」这一档 */
          scale: rec.object.scale.toArray().map((v) => +v.toFixed(6)),
          /* 整份局部矩阵才是权威：decompose 丢剪切，套用到另一副骨架时握点会漂 */
          matrix: rec.object.matrix.elements.map((v) => +v.toFixed(6)),
        };
      }
      return subject;
    });
  }

  /** 可挂载的骨骼短名（UI「挂到骨骼」下拉框；手指 / 眼骨按全项目同一套黑名单滤掉） */
  function boneListOf(hips) {
    if (!hips) return [];
    const out = [];
    hips.traverse((b) => {
      if (b.isBone && isPoseableBone(b.name)) out.push(shortBoneName(b.name));
    });
    return out;
  }

  // ── 注册表（GLB 道具清单） ──
  /**
   * 读取 GLB 道具注册表。
   * 拉不到（项目刚建 / 用户没放模型 / 构建产物里没这份文件）→ 只剩内置道具，
   * 这是**正常状态**不是错误；解析出坏条目要把逐条错误留着给 UI 看。
   *
   * `cacheBust: true`：给 URL 加时间戳强制重拉 —— 网页导入道具刚往注册表里追加了一条，
   * 用浏览器缓存里的旧 index.json 刷新下拉会看不到新道具（UI 因此要「刷新页面才能选」）。
   */
  async function loadRegistry({ cacheBust = false } = {}) {
    if (!fetchImpl2) {
      registryInfo = { loaded: false, errors: ['当前环境没有 fetch，GLB 道具不可用'] };
      return { ok: false, props: [], errors: registryInfo.errors };
    }
    const url = cacheBust
      ? `${registryUrl}${registryUrl.includes('?') ? '&' : '?'}t=${Date.now()}`
      : registryUrl;
    try {
      const res = await fetchImpl2(url);
      if (!res.ok) {
        registryInfo = { loaded: false, errors: [`注册表不可用：HTTP ${res.status}`] };
        return { ok: false, props: [], errors: registryInfo.errors };
      }
      const parsed = parsePropRegistry(await res.text());
      registry = { props: parsed.props };
      registryInfo = { loaded: true, errors: parsed.errors };
      return { ok: parsed.ok, props: parsed.props, errors: parsed.errors };
    } catch (err) {
      registry = { props: [] };
      registryInfo = { loaded: false, errors: [`注册表读取失败：${err?.message ?? err}`] };
      return { ok: false, props: [], errors: registryInfo.errors };
    }
  }

  /** 截图 / 导出参考图时整组隐藏（道具属于画面内容，截图时要一起出去） */
  function setGroupVisible(on) {
    group.visible = !!on;
    return !!on;
  }

  /** 卸载：清道具 + 清 GLB 模板缓存（模板的几何只有这里释放） */
  function dispose() {
    clearAll();
    for (const template of glbTemplates.values()) disposeObject(template);
    glbTemplates.clear();
    group.parent?.remove(group);
  }

  return {
    group,
    addProp,
    removeProp,
    clearAll,
    attachToBone,
    /** 长柄道具握进手里（拳头中心 + 柄轴 + 掌心净空）；非手骨挂点退回普通挂载 */
    attachGrip,
    /** 换姿势之后重新把手握进道具：握点 / 净空 / 拉弓量照当前骨骼位置重算，手指照握姿重新合上 */
    refreshGrips,
    detach,
    /** 删/换素体前摘掉挂在其骨骼上的物体（防止物体跟着被 dispose 的骨架消失） */
    dropAttachedTo,
    setTransform,
    /** 重新贴地（旋转 / 缩放改变了包围盒之后） */
    groundProp,
    /** 拉弓形变（内置道具认了 dynamicParts 才生效） */
    setBowDraw,
    /** 沿飞行方向推道具（脚本道具通道：脱手点每帧现量，travel=0 = 挂回骨骼） */
    flyProp,
    /** 现在的拉弓量（0 = 弦绷直） */
    bowDraw: (id) => records.get(id)?.draw ?? 0,
    /** 现在是否贴着地面（面板改角度后决定要不要放回地面） */
    isGrounded,
    list,
    snapshot,
    boneListOf,
    loadRegistry,
    setGroupVisible,
    dispose,
    /** 默认挂点偏移（UI 挂到骨骼时用） */
    defaultAttachLocal,
    options: () => listPropOptions(registry),
    objectOf: (id) => records.get(id)?.object ?? null,
    /** 场上全部道具根节点（导出参考图时取景要把它们算进包围盒，否则长武器会被裁掉） */
    objects: () => group.children.slice(),
    has: (id) => records.has(id),
    get count() {
      return records.size;
    },
    get registry() {
      return registry;
    },
    get registryInfo() {
      return registryInfo;
    },
  };
}



