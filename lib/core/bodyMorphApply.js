/**
 * 区域形变（src/core/bodyMorph.js）→ 真实蒙皮网格的应用层。
 *
 * bodyMorph.js 是纯函数（绑定姿态顶点进 / 顶点出），它不认识 three，也不认识 DOM。
 * 要让 UI 滑杆实时改身体，得有人负责这几件事，一件都不能省：
 *  1. **缓存绑定姿态顶点**：每次形变都从原样重算，绝不在上一次结果上叠加
 *     （浮点误差会累积，拖十次滑杆身体就漂了）；
 *  2. **锚点取绑定姿态、不取当前姿态**：蒙皮 shader 的变换链是
 *     `bindMatrix · (bone.matrixWorld · boneInverses[i]) · bindMatrixInverse · position`，
 *     而 `boneInverses[i]` 就是「绑定时该骨世界矩阵」的逆 —— FK / IK 改的是
 *     `bone.matrixWorld`，动不到它 → 摆好姿势再拖滑杆，锚点依然对；
 *  3. **形变后重算法线与包围球**：轮廓壳按法线外推（inverted hull），射线拾取按包围球粗筛，
 *     不重算就是「身体变了、轮廓与点击热区还是旧的」；
 *  4. **重量穿模胶囊半径**：`hips.userData.bodyRadii` 来自网格表面半径，身体变粗了半径必须
 *     跟着变，否则「腰变细了但检测仍按粗腰」→ 解穿把不该推的地方推走；
 *  5. **把脚拉回地面**：腿加长是把脚往下推（骨骼的髋不动）→ 脚陷进地里，故按包围盒最低点
 *     的位移给角色根节点补一个反向偏移（只动 root，不动 holder —— holder 是用户拖的走位）。
 *
 * 单位口径有两套，混用会让整具身体差 100 倍（锚点落在体外 → 滑杆几乎不动、指标显示 1.8「cm」）：
 *  · 形变 / 指标：**几何空间单位数 / 米**，由 `mesh.bindMatrix` 定（见 geometryUnitsPerMeter）。
 *    ybot 的顶点本身就是米且 bindMatrix 是单位阵 → 1；厘米制 GLB 的 bindMatrix 带 0.01 → 100。
 *  · bodyRadii：**骨骼局部空间**的单位 / 米 = `char.unitComp`（与 character.js 同一口径）。
 */

import * as THREE from 'three';
import {
  createMorphContext,
  isIdentityMorph,
  measureMetrics,
  morphPositions,
  normalizeMorph,
} from './bodyMorph.js';
import { measureSurfaceRadii } from '../pose/bodyRadii.js';

/** 骨短名：`mixamorig:Hips` / `mixamorigHips` → `Hips`（与 bodyRadii.js 同一口径） */
export const BONE_SHORT_RE = /^mixamorig\d*[:._-]*/i;
export function boneShortName(name) {
  return String(name ?? '').replace(BONE_SHORT_RE, '');
}

/**
 * 绑定姿态关节表（几何空间单位）：`{ 骨骼短名: [x, y, z] }`。
 * 关节 = 骨原点；回几何空间 = `bindMatrix⁻¹ · boneInverses[i]⁻¹ · 原点`。
 * @param {THREE.SkinnedMesh} mesh 蒙皮网格（需已 bind 骨架）
 * @returns {Record<string, number[]>}
 */
export function bindJointsInGeometrySpace(mesh) {
  const joints = {};
  const skeleton = mesh?.skeleton;
  if (!skeleton?.bones?.length) return joints;
  const invBind = new THREE.Matrix4().copy(mesh.bindMatrix ?? new THREE.Matrix4()).invert();
  const m = new THREE.Matrix4();
  const v = new THREE.Vector3();
  for (let i = 0; i < skeleton.bones.length; i++) {
    const bone = skeleton.bones[i];
    const inv = skeleton.boneInverses?.[i];
    if (!bone || !inv) continue;
    const short = boneShortName(bone.name);
    /* 同名多骨取第一根：锚点只要一条轴（与 bodyRadii「同名取较大半径」是两套口径，各自合理） */
    if (!short || joints[short]) continue;
    m.copy(inv).invert();
    v.setFromMatrixPosition(m).applyMatrix4(invBind);
    joints[short] = [v.x, v.y, v.z];
  }
  return joints;
}

/** 不支持形变的身体（程序化骨架 / 缺关键骨）：把原因带出去，UI 必须显示而不是禁用按钮了事 */
function unsupportedBodyMorph(reason) {
  return {
    supported: false,
    reason,
    key: null,
    ctx: null,
    baseMetrics: null,
    metrics: null,
    morph: {},
    soleLiftM: 0,
    apply() {
      return { ok: false, error: reason, morph: {}, metrics: null, notes: [], stats: null, soleLiftM: 0 };
    },
    state() {
      return { supported: false, reason, key: null, morph: {}, metrics: null, baseMetrics: null, soleLiftM: 0 };
    },
    dispose() {},
  };
}

/** 一批几何的最低点（几何空间单位）= 脚底 */
function lowestY(targets) {
  let minY = Infinity;
  for (const t of targets) {
    const a = t.geometry.attributes.position.array;
    for (let i = 1; i + 2 < a.length; i += 3) if (a[i] < minY) minY = a[i];
  }
  return Number.isFinite(minY) ? minY : 0;
}

/**
 * 几何空间单位数 / 米（形变锚点与乘子表的口径）。
 *
 * 这里有两套单位，混用会让整具身体差 100 倍（锚点全落在体外 → 滑杆几乎不动、指标 1.8cm）：
 *  · **几何空间**（顶点原样所在的坐标，`bindJointsInGeometrySpace` 也换算到这里）：
 *    由 `mesh.bindMatrix` 决定 —— bindMatrix 是「几何 → 蒙皮」的变换，蒙皮空间是世界米。
 *    ybot 的顶点本身就是米（身高 1.81 单位）且 bindMatrix 是单位阵 → 1；
 *    厘米制 GLB 的 bindMatrix 带 0.01 → 100。
 *  · **骨骼局部空间**：骨骼局部平移是厘米（Armature 缩放 0.01），所以
 *    `char.unitComp = 1/骨骼世界缩放`（ybot = 100）量的是这一套，bodyRadii 用它。
 *
 * @param {THREE.SkinnedMesh|null} mesh 锚点网格
 * @param {number} fallback 拿不到 bindMatrix 时的兜底
 */
export function geometryUnitsPerMeter(mesh, fallback = 1) {
  const m = mesh?.bindMatrix;
  if (!m) return fallback;
  const s = new THREE.Vector3();
  m.decompose(new THREE.Vector3(), new THREE.Quaternion(), s);
  const scale = Math.abs(s.x) || Math.abs(s.y) || Math.abs(s.z);
  return Number.isFinite(scale) && scale > 0 ? 1 / scale : fallback;
}


/**
 * 给一具角色建形变运行时（每个实例一份；切素体 / 删角色时随实例销毁）。
 * @param {object} char loadCharacter() / prepareGltf() 的产物
 * @returns {object} runtime：{ supported, reason, ctx, baseMetrics, metrics, morph,
 *                              apply(morphIn), state(), dispose() }
 */
export function createBodyMorphRuntime(char) {
  /* bodyRadii 的口径（骨骼局部单位 → 米），与 character.js 一致：1/unitComp */
  const unitComp = Number(char?.unitComp);
  const radiiUnitScale = Number.isFinite(unitComp) && unitComp > 0 ? 1 / unitComp : 1;

  const meshes = (char?.skinnedMeshes ?? []).filter(
    (m) => m?.isSkinnedMesh && m.skeleton?.bones?.length
      && m.geometry?.attributes?.position && m.geometry.attributes.skinWeight,
  );
  if (!char || !meshes.length) {
    return unsupportedBodyMorph('这具身体没有可用的蒙皮网格（程序化骨架暂不支持身材形变）');
  }


  /* 轮廓壳与蒙皮网格共用同一份几何 → 按几何去重，只写一次（写两次会把形变叠两遍） */
  const targets = [];
  const seen = new Set();
  for (const mesh of meshes) {
    const g = mesh.geometry;
    if (seen.has(g.uuid)) continue;
    seen.add(g.uuid);
    targets.push({ geometry: g, original: Float32Array.from(g.attributes.position.array) });
  }

  const primary = targets.reduce(
    (a, b) => (b.geometry.attributes.position.count > a.geometry.attributes.position.count ? b : a),
    targets[0],
  );
  const anchorMesh = meshes.find((m) => m.geometry === primary.geometry) ?? meshes[0];
  /* 形变锚点用「几何空间单位数/米」（由 bindMatrix 定），不是 char.unitComp —— 见 geometryUnitsPerMeter */
  const unitScale = geometryUnitsPerMeter(anchorMesh, 1);
  const { ok, ctx, error } = createMorphContext(bindJointsInGeometrySpace(anchorMesh), { unitScale });
  if (!ok) return unsupportedBodyMorph(error);

  const baseMetrics = measureMetrics(ctx, primary.original, {});
  const baseSoleM = lowestY(targets) / unitScale;
  const rootBaseY = char.root?.position?.y ?? 0;


  let morph = {};
  let metrics = baseMetrics;
  let soleLiftM = 0;
  let disposed = false;

  /** 形变并落到网格上；返回 { ok, error, morph, metrics, notes, stats, soleLiftM } */
  function apply(morphIn) {
    if (disposed) {
      return { ok: false, error: '形变运行时已销毁', morph, metrics, notes: [], stats: null, soleLiftM };
    }
    const { morph: next, notes } = normalizeMorph(morphIn);
    const identity = isIdentityMorph(next);
    const stats = { maxDispM: 0, clamped: 0 };

    for (const t of targets) {
      const attr = t.geometry.attributes.position;
      if (identity) attr.array.set(t.original);
      else attr.array.set(morphPositions(t.original, ctx, next, stats));
      attr.needsUpdate = true;
      t.geometry.computeVertexNormals();
      /* 拾取按包围球粗筛：身体变长变粗后旧球会把新范围外的点击筛掉 */
      t.geometry.computeBoundingSphere();
    }

    metrics = measureMetrics(ctx, primary.geometry.attributes.position.array, next);
    morph = next;

    /* 脚底回地：包围盒最低点在形变后掉多少，角色根节点就抬多少（米） */
    const soleM = lowestY(targets) / unitScale;
    soleLiftM = baseSoleM - soleM;
    if (char.root?.position) char.root.position.y = rootBaseY + soleLiftM;
    /* 接地口径交给 groundPose：把「脚底相对绑定姿态移动了多少米」交给它（负 = 往下），
       它下一次接地时会连着我刚补的这点位移一起算 → 姿势 / 导入姿态后脚不会埋进地里 */
    if (char.hips) char.hips.userData.bodyMorphSoleDeltaM = soleM - baseSoleM;


    /* 穿模胶囊半径跟着身体走（与 character.js 加载时同一口径：骨骼局部单位 → 米） */
    if (char.hips) {
      char.hips.userData.bodyRadii = measureSurfaceRadii(char.root ?? char.hips, { unitScale: radiiUnitScale });
    }


    return { ok: true, error: null, morph, metrics, notes, stats, soleLiftM };
  }

  return {
    supported: true,
    reason: null,
    key: char.cfg?.key ?? null,
    ctx,
    baseMetrics,
    get metrics() {
      return metrics;
    },
    get morph() {
      return morph;
    },
    get soleLiftM() {
      return soleLiftM;
    },
    apply,
    state() {
      return {
        supported: true,
        reason: null,
        key: char.cfg?.key ?? null,
        morph,
        metrics,
        baseMetrics,
        soleLiftM,
        verts: primary.geometry.attributes.position.count,
      };
    },
    dispose() {
      disposed = true;
      targets.length = 0;
    },
  };
}

