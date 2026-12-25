/**
 * 蒙皮网格 → 每根骨骼的「真实表面半径」（米）—— 穿模检测的胶囊半径来源。
 *
 * 为什么需要它：胶囊半径过去只取 rig.js 的 segThickness，那是**骨骼段**的粗细；
 * 而人偶看得见的是包在骨骼外面的身体网格 —— Y Bot 骨盆网格的横向半径 ~0.13m，
 * Hips 骨胶囊只有 0.07m，于是「手指插进骨盆」在画面上是真的、在检测上差着 6cm 看不见。
 * 做法：把蒙皮顶点按权重变换到该骨的**局部空间**，量它到「骨段轴（骨原点 → 子骨原点）」
 * 的垂直距离，取 P90 作为该骨的表面半径。绑定空间测量 → 与姿态无关 → 加载时算一次，
 * 缓存进 hips.userData.bodyRadii，姿势/导入/动画只查表。
 *
 * 单位：蒙皮顶点与骨骼绑定矩阵同处一个空间（Mixamo GLB 是厘米、根缩放 0.01），
 * 故必须乘 unitScale（= unitComp，通常 0.01）才得到米；程序化骨架本身就是米 → 1。
 */
import * as THREE from 'three';
import { pointSegDistance, chainAnchors, ATTACH_EMBED_M } from './selfIntersection.js';

/** 表面半径分位：取 P90。取最大值会被权重泄漏撑爆（骨盆网格上有 1 个顶点挂在 Neck 上） */
export const SURFACE_QUANTILE = 0.9;
/** 蒙皮权重门槛：低于此的权重是泄漏，不参与该骨的表面测量 */
export const SURFACE_MIN_WEIGHT = 0.25;
/** 单骨表面半径上限（米）：防权重泄漏把某根骨测成 30cm 的胖子 */
export const SURFACE_MAX_M = 0.22;
/** 下限：手指等细骨至少 12mm，避免测出 2mm 的针（真网格分辨率不够时会发生） */
export const SURFACE_MIN_M = 0.012;

/** 分位数（原地排序副本） */
function quantile(values, q) {
  const n = values.length;
  if (!n) return 0;
  const s = Float32Array.from(values).sort();
  const i = Math.min(n - 1, Math.max(0, Math.round(q * (n - 1))));
  return s[i];
}

/** 轮廓壳共用同一份几何，量一次就够 */
const isHull = (o) => o.name === '__outline__' || String(o.name).startsWith('__outline__');

/**
 * 量一个网格贡献给各骨骼的表面样本（骨局部向量的模长 / 到骨段轴的垂直距离在下一步算）。
 * 蒙皮网格按 skinWeight/skinIndex 分给 4 根骨；非蒙皮网格（程序化骨架）整体归父骨。
 */
function collectSamples(root, samples) {
  const v = new THREE.Vector3();
  const push = (bone, x, y, z) => {
    let arr = samples.get(bone);
    if (!arr) {
      arr = [];
      samples.set(bone, arr);
    }
    arr.push(x, y, z);
  };

  root.traverse((mesh) => {
    if (!mesh.isMesh || isHull(mesh)) return;
    const geom = mesh.geometry;
    const pos = geom?.attributes?.position;
    if (!pos) return;

    if ((mesh.skeleton ?? mesh.skin) && geom.attributes.skinWeight && geom.attributes.skinIndex) {
      const skin = mesh.skeleton ?? mesh.skin;
      const sw = geom.attributes.skinWeight;
      const si = geom.attributes.skinIndex;
      const bind = mesh.bindMatrix;
      const inverses = skin.boneInverses;
      const bones = skin.bones;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        for (let k = 0; k < 4; k++) {
          const w = sw.getComponent(i, k);
          if (w < SURFACE_MIN_WEIGHT) continue;
          const bi = si.getComponent(i, k);
          const bone = bones[bi];
          if (!bone || !inverses[bi]) continue;
          // 绑定空间 → 该骨局部空间（与 skinning_vertex 的同一条变换链）
          v.set(x, y, z).applyMatrix4(bind).applyMatrix4(inverses[bi]);
          push(bone, v.x, v.y, v.z);
        }
      }
      return;
    }

    // 非蒙皮：网格挂在某根骨下面（程序化骨架的圆柱段 / 关节球 / 骨盆盒）
    const parent = mesh.parent;
    if (!parent?.isBone) return;
    const m = mesh.matrix;
    for (let i = 0; i < pos.count; i++) {
      v.set(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(m);
      push(parent, v.x, v.y, v.z);
    }
  });
  return samples;
}

/**
 * 骨架（任意 THREE 层级 + 其可见/蒙皮网格）→ { 骨短名: 表面半径（米） }。
 * 同名多骨（少数骨架有重名）取**较大值** —— 宁可粗一点，不要漏报。
 * @param {THREE.Object3D} root 角色根（含骨骼与网格），需先 updateMatrixWorld(true)
 * @param {object} o { unitScale, quantile, minM, maxM }
 * @returns {Record<string, number>}
 */
export function measureSurfaceRadii(root, { unitScale = 1, quantile: q = SURFACE_QUANTILE, minM = SURFACE_MIN_M, maxM = SURFACE_MAX_M } = {}) {
  const radii = {};
  if (!root) return radii;
  root.updateMatrixWorld(true);
  const samples = collectSamples(root, new Map());

  for (const [bone, arr] of samples) {
    const short = String(bone.name).replace(/^mixamorig\d*[:._\-]*/i, '');
    if (!short) continue;
    const childBone = (bone.children ?? []).find((c) => c.isBone);
    /* 有子骨 → 骨段轴（骨原点 → 子骨原点），量「到线段的距离」= 胶囊要覆盖的半径；
       末端骨（头 / 掌 / 趾）→ 取网格重心方向为轴，量「到射线的垂直距离」= 这坨几何的粗细
       （直接量到原点的距离会把头算成 20cm 的球：头顶的顶点离原点就是 20cm）。 */
    let axis = null;
    let ray = false;
    if (childBone) {
      axis = [childBone.position.x, childBone.position.y, childBone.position.z];
    } else {
      let mx = 0;
      let my = 0;
      let mz = 0;
      for (let i = 0; i < arr.length; i += 3) {
        mx += arr[i];
        my += arr[i + 1];
        mz += arr[i + 2];
      }
      const l = Math.hypot(mx, my, mz);
      if (l > 1e-6) {
        axis = [mx / l, my / l, mz / l];
        ray = true;
      }
    }
    const zero = [0, 0, 0];
    const dists = [];
    for (let i = 0; i < arr.length; i += 3) {
      const p = [arr[i], arr[i + 1], arr[i + 2]];
      if (ray) {
        const t = p[0] * axis[0] + p[1] * axis[1] + p[2] * axis[2];
        dists.push(Math.hypot(p[0] - t * axis[0], p[1] - t * axis[1], p[2] - t * axis[2]));
      } else if (axis) {
        dists.push(pointSegDistance(p, zero, axis));
      } else {
        dists.push(Math.hypot(p[0], p[1], p[2]));
      }
    }
    const r = Math.min(maxM, Math.max(minM, quantile(dists, q) * unitScale));
    if (!(radii[short] > r)) radii[short] = r;
  }
  return radii;
}

/* ── 网格级真相：按当前姿态把蒙皮顶点蒙到世界上，量它扎进别的胶囊多深 ────────────
   胶囊检测是「骨骼段 + 表面半径」的近似，量出来的是近似；上面这条量的是**看得见的网格**
   本身扎进去多少 —— 用它验证近似够不够（骨盆 0.18m 的表面配 0.07m 的旧胶囊时，
   检测报 0 而网格扎进去 50mm，就是用户实拍那句「画面上看得见、检测里看不见」）。
   成本：7k 顶点 × 二十来个胶囊 ≈ 十几万次点-线段距离，浏览器里单次几毫秒，只在体检时跑。 */

/** 骨短名 → 该骨所属的「可推动手臂链」（含手指） */
export const ARM_CHAIN_RE = /^(Left|Right)(Arm|ForeArm|Hand|Finger|Thumb|Index|Middle|Ring|Pinky)/;
/** 骨短名 → 腿链 */
export const LEG_CHAIN_RE = /^(Left|Right)(UpLeg|Leg|Foot|Toe)/;

/**
 * 蒙皮网格 → 真实穿模深度（米）。
 * @param {THREE.Object3D} root 角色根（含骨骼 + 蒙皮网格），需先 updateMatrixWorld(true)
 * @param {Array} capsules 检测用胶囊（buildCapsules 产物，米制世界坐标）
 * @param {object} o { sourceKey: 短名→是否参与（哪些身体部位算「扎进去的那一方」）,
 *                     targetKey: 胶囊→是否算「被扎的那一方」, stride: 顶点抽样步长,
 *                     pairSkip: (源短名, 胶囊, 世界点) → true 表示这组不算（解剖贴合区） }
 * @returns {{ maxDepthCm: number, hits: [{key, depthCm}], verts: number }}
 */
export function meshPenetrationDepth(root, capsules, { sourceKey = () => true, targetKey = () => true, stride = 1, pairSkip = null } = {}) {

  const out = { maxDepthCm: 0, hits: [], verts: 0 };
  if (!root || !capsules?.length) return out;
  root.updateMatrixWorld(true);
  const targets = capsules.filter((c) => targetKey(c));
  if (!targets.length) return out;
  const best = new Map(targets.map((c) => [c.key, 0]));

  const v = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const acc = new THREE.Vector3();

  root.traverse((mesh) => {
    if (!mesh.isMesh || isHull(mesh)) return;
    const geom = mesh.geometry;
    const pos = geom?.attributes?.position;
    if (!pos?.count) return;
    const skin = (mesh.skeleton ?? mesh.skin) && geom.attributes.skinWeight && geom.attributes.skinIndex
      ? (mesh.skeleton ?? mesh.skin)
      : null;
    const sw = skin ? geom.attributes.skinWeight : null;
    const si = skin ? geom.attributes.skinIndex : null;
    const bones = skin?.bones;
    const bind = mesh.bindMatrix;
    const unbind = mesh.bindMatrixInverse;
    const world = mesh.matrixWorld;

    for (let i = 0; i < pos.count; i += stride) {
      // 主权重骨：决定这个顶点属于哪个身体部位
      let bone = null;
      if (skin) {
        let bw = -1;
        let bi = -1;
        for (let k = 0; k < 4; k++) {
          const w = sw.getComponent(i, k);
          if (w > bw) {
            bw = w;
            bi = si.getComponent(i, k);
          }
        }
        bone = bones?.[bi] ?? null;
      } else if (mesh.parent?.isBone) {
        bone = mesh.parent;
      }
      if (!bone) continue;
      const short = String(bone.name).replace(/^mixamorig\d*[:._\-]*/i, '');
      if (!sourceKey(short, bone)) continue;

      // 蒙皮（与 THREE 同一套链）：bind → Σ w·(boneWorld·boneInverse) → unbind → 网格世界
      v.set(pos.getX(i), pos.getY(i), pos.getZ(i));
      acc.set(0, 0, 0);
      if (skin) {
        v.applyMatrix4(bind);
        for (let k = 0; k < 4; k++) {
          const w = sw.getComponent(i, k);
          if (!(w > 0)) continue;
          const j = si.getComponent(i, k);
          const b = bones[j];
          const inv = skin.boneInverses[j];
          if (!b || !inv) continue;
          tmp.copy(v).applyMatrix4(inv).applyMatrix4(b.matrixWorld).multiplyScalar(w);
          acc.add(tmp);
        }
        acc.applyMatrix4(unbind).applyMatrix4(world);
      } else {
        acc.copy(v).applyMatrix4(world);
      }
      out.verts++;

      const p = [acc.x, acc.y, acc.z];
      for (const c of targets) {
        if (pairSkip && pairSkip(short, c, p)) continue;
        const depth = c.r - pointSegDistance(p, c.a, c.b);
        if (depth > best.get(c.key)) best.set(c.key, depth);
      }

    }
  });

  const hits = [...best]
    .filter(([, d]) => d > 0)
    .map(([key, d]) => ({ key, depthCm: +(d * 100).toFixed(1) }))
    .sort((x, y) => y.depthCm - x.depthCm);
  out.hits = hits.slice(0, 5);
  out.maxDepthCm = hits.length ? hits[0].depthCm : 0;
  return out;
}

/**
 * 网格级「看得见」的穿模：蒙皮顶点扎进别的胶囊多深，扣掉解剖贴合区。
 *
 * 为什么不能只看胶囊检测：胶囊是「骨骼段 + 表面半径」的近似，近似会漏 ——
 * 画面上的手指扎进大腿、前臂扎进骨盆，检测报 0 而网格扎进去几厘米，
 * 就是用户那句「画面上看得见、检测里看不见」。这里量的是网格本身。
 *
 * 扣掉的贴合区：手臂根（肩）扎在胸腔里、大腿根扎在骨盆里、颈根扎在躯干里 ——
 * 这些地方的蒙皮表面本来就包在对方体内（量的时候 9cm 深），画面上并不穿模。
 *
 * @param {THREE.Object3D} root 角色根（含骨骼 + 蒙皮网格）
 * @param {Array} capsules detectSelfIntersection 的胶囊
 * @param {object} o { parentOf: detectSelfIntersection 的父子表, attachM: 贴合区半径（米）,
 *                     sourceKey / targetKey: 只看某一层（如「手臂 × 身体」）, stride }
 * @returns {{ maxDepthCm: number, hits: [{key, depthCm}], verts: number }}
 */
export function visibleMeshPenetration(root, capsules, { parentOf = {}, attachM = ATTACH_EMBED_M, sourceKey = () => true, targetKey = () => true, stride = 2 } = {}) {
  const anchors = chainAnchors(capsules, parentOf);
  /* 源链根关节 → 其父链（贴合区豁免：源链顶点落在这段里 + 目标胶囊属于父链 → 贴合） */
  const chainOfKey = {};
  for (const c of capsules) chainOfKey[c.key] = c.chain;
  const skip = (short, capsule, p) => {
    const srcChain = chainOfKey[short];
    /* 同一条肢体链内部（手臂根在自己肩膀胶囊里、手指互贴）：解剖本来就连在一起，不算穿模 */
    if (srcChain && capsule.chain === srcChain) return true;
    const a = srcChain ? anchors[srcChain] : null;
    if (a) {
      const near = Math.hypot(p[0] - a.joint[0], p[1] - a.joint[1], p[2] - a.joint[2]);
      if (near <= attachM && (capsule.chain === a.parentChain || capsule.key === a.parentChain)) return true;
    }
    const tgtChain = capsule.chain;
    const b = tgtChain ? anchors[tgtChain] : null;
    if (b) {
      const near = Math.hypot(p[0] - b.joint[0], p[1] - b.joint[1], p[2] - b.joint[2]);
      if (near <= attachM && (srcChain === b.parentChain || srcChain === b.key)) return true;
    }
    return false;
  };
  return meshPenetrationDepth(root, capsules, { sourceKey, targetKey, stride, pairSkip: skip });
}



