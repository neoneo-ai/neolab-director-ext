/**
 * HMR2.0（SMPL 24 关节）→ Mixamo 骨架的**直接重定向**（不经过 BODY_25）。
 *
 * 为什么不用 BODY_25：那 25 个点是「OpenPose 导入」这条旧通道的中间格式，
 * 丢了锁骨（SMPL 13/14）、手掌（22/23）和头细节；SMPL 的 24 个实测关节正好对得上
 * Mixamo 的 Spine / Shoulder / Hand / Foot 链，直接用精度更高。
 *
 * 做法（复用 openpose.js 的 3D 通路工具，保证行为一致）：
 *   1. **根锚定**：SMPL 原点在骨盆，骨架的髋站在地面上方 ~1m → 整份关节平移到骨架髋上
 *      （只消费方向，平移不改方向）；
 *   2. **身体朝向**：用左右髋（横轴）× 骨盆→上背（纵轴）求 front，绕世界 Y 把 Hips 转到
 *      目标 yaw —— 侧身 / 背对照片的重建也能对上朝向；
 *   3. **逐段 aim**：每根骨骼把「父→子」的世界方向转到目标关节对的方向
 *      （Hips→Spine→Spine1→Spine2→Neck→Head、Shoulder→Arm→ForeArm→Hand、UpLeg→Leg→Foot）；
 *   4. **接地**：复用 openpose.groundPose（与旧通路同一条判据）。
 *
 * 坐标约定：SMPL 关节必须已经是项目约定（+x 人物左 / +y 上 / +z 前，米）。
 * scripts/hmr2glb.py 已把 4D-Humans 的相机系（x 左 / y 下 / z 后）乘 (1,−1,−1) 换好。
 */
import * as THREE from 'three';

import { applyWorldRotToLocal, findBone, rotationBetween, groundPose } from './openpose.js';
import { relaxedHandBones } from './handPoses.js';

/** SMPL 24 关节名（顺序 = smplx J_regressor 输出；与 scripts/hmr2glb.py 的 SMPL24_NAMES 同值） */
export const SMPL24_NAMES = [
  'pelvis', 'L_Hip', 'R_Hip', 'Spine1', 'L_Knee', 'R_Knee', 'Spine2', 'L_Ankle', 'R_Ankle',
  'Spine3', 'L_Foot', 'R_Foot', 'Neck', 'L_Collar', 'R_Collar', 'Head', 'L_Shoulder',
  'R_Shoulder', 'L_Elbow', 'R_Elbow', 'L_Wrist', 'R_Wrist', 'L_Hand', 'R_Hand',
];

/** 脊柱：Mixamo 的「腰 / 中背 / 上背 / 颈」对 SMPL 的 Spine2 / Spine3 / Neck / Head */
export const RETARGET_SPINE = [
  { bone: 'Spine', target: 'Spine2' },
  { bone: 'Spine1', target: 'Spine3' },
  { bone: 'Spine2', target: 'Neck' },
  { bone: 'Neck', target: 'Head' },
];

/** 四肢：锁骨 / 上臂 / 前臂 / 手 + 大腿 / 小腿 / 脚 */
export const RETARGET_LIMBS = [
  { shoulder: 'LeftShoulder', shoulderTarget: 'L_Shoulder', arm: 'LeftArm', elbow: 'L_Elbow',
    fore: 'LeftForeArm', wrist: 'L_Wrist', hand: 'LeftHand', handTarget: 'L_Hand',
    upLeg: 'LeftUpLeg', knee: 'L_Knee', leg: 'LeftLeg', ankle: 'L_Ankle', foot: 'LeftFoot', footTarget: 'L_Foot' },
  { shoulder: 'RightShoulder', shoulderTarget: 'R_Shoulder', arm: 'RightArm', elbow: 'R_Elbow',
    fore: 'RightForeArm', wrist: 'R_Wrist', hand: 'RightHand', handTarget: 'R_Hand',
    upLeg: 'RightUpLeg', knee: 'R_Knee', leg: 'RightLeg', ankle: 'R_Ankle', foot: 'RightFoot', footTarget: 'R_Foot' },
];

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _yAxis = new THREE.Vector3(0, 1, 0);

/**
 * 多人分配：把「照片里的 N 个人」按**画面左右**分给「场上的 M 个素体」。
 *
 * 为什么按 x 排序：场景相机在 +z 看向原点（EXPORT_VIEWS.front = [0,0,1]），
 * 所以世界 +x 对应画面右侧；照片里 bbox 中心 x 越大也在画面右侧 —— 两边同序就自然对上。
 * 人数不等时按 `min(N, M)` 截断（多出来的人不套、空着的素体不动）。
 *
 * @param {Array<{bbox?: number[]}>} people 后端 meta.people
 * @param {Array<{x: number}>} targets 场上素体（x = holder.position.x）
 * @returns {Array<{ personIndex: number, targetIndex: number }>} 按画面左→右的顺序
 */
export function assignPeopleToTargets(people, targets) {
  const list = Array.isArray(people) ? people : [];
  const tgts = Array.isArray(targets) ? targets : [];
  if (!list.length || !tgts.length) return [];
  const centerX = (p, i) => (Array.isArray(p?.bbox) && p.bbox.length >= 3
    ? (p.bbox[0] + p.bbox[2]) / 2
    : i);
  const peopleOrder = list
    .map((p, i) => ({ i, cx: centerX(p, i) }))
    .sort((a, b) => a.cx - b.cx);
  const targetOrder = tgts
    .map((t, i) => ({ i, x: Number.isFinite(t?.x) ? t.x : i }))
    .sort((a, b) => a.x - b.x);
  const n = Math.min(peopleOrder.length, targetOrder.length);
  const out = [];
  for (let k = 0; k < n; k++) {
    out.push({ personIndex: peopleOrder[k].i, targetIndex: targetOrder[k].i });
  }
  return out;
}

/** 关节访问：数组按 SMPL24 顺序，对象按名字 */
function makeAccessor(joints24) {
  if (Array.isArray(joints24)) {
    const map = new Map(SMPL24_NAMES.map((n, i) => [n, i]));
    return (name) => {
      const i = map.get(name);
      const row = i === undefined ? null : joints24[i];
      if (!Array.isArray(row) || row.length < 3) return null;
      return new THREE.Vector3(row[0], row[1], row[2]);
    };
  }
  return (name) => {
    const row = joints24?.[name];
    if (!Array.isArray(row) || row.length < 3) return null;
    return new THREE.Vector3(row[0], row[1], row[2]);
  };
}

/** 骨骼当前的「父→子」世界方向；末端骨骼没有子骨骼时用局部 +Y（Mixamo 骨骼沿 +Y 长） */
function worldDir(bone, childBone) {
  if (childBone) {
    bone.getWorldPosition(_v1);
    childBone.getWorldPosition(_v2);
    return _v3.copy(_v2).sub(_v1).normalize();
  }
  bone.getWorldQuaternion(_q1);
  return _v3.set(0, 1, 0).applyQuaternion(_q1).normalize();
}

/** 把 bone（与其子 childBone）的世界方向对准 boneWorld → targetWorld */
function aimAt(bone, childBone, targetWorld) {
  if (!bone || !targetWorld) return false;
  bone.getWorldPosition(_v1);
  const cur = worldDir(bone, childBone).clone();
  const tgt = _v4.copy(targetWorld).sub(_v1);
  if (tgt.lengthSq() < 1e-10 || cur.lengthSq() < 1e-10) return false;
  tgt.normalize();
  const delta = rotationBetween(cur, tgt);
  _q1.identity();
  if (delta.angleTo(_q1) < 1e-4) return false;
  applyWorldRotToLocal(bone, delta);
  return true;
}

/** 直接子骨骼（末端手 / 脚靠它取方向时可能为 null） */
function firstBoneChild(bone) {
  if (!bone) return null;
  for (const c of bone.children) if (c.isBone) return c;
  return null;
}

/**
 * SMPL 24 关节 → 当前骨架（原地改骨骼旋转，不改根位置）。
 * @param {THREE.Bone} hips 髋骨（与 openpose.js 的 hips 参数同一约定）
 * @param {number[][]|Record<string, number[]>} joints24 24×3（米，项目坐标）或按名字的对象
 * @param {object} [opts]
 * @param {boolean} [opts.ground=true] 结束时贴地（与 3D 导入一致）
 * @param {boolean} [opts.yaw=true]    按骨盆朝向对齐身体 yaw
 * @returns {{ ok: boolean, applied: number, bones: string[], groundShift: number, yawDeg: number,
 *            error?: string }}
 */
export function retargetSmpl24(hips, joints24, opts = {}) {
  if (!hips) {
    return { ok: false, applied: 0, bones: [], groundShift: 0, yawDeg: 0, error: '骨架未就绪' };
  }
  const J = makeAccessor(joints24);
  const pelvis = J('pelvis');
  const lHip = J('L_Hip');
  const rHip = J('R_Hip');
  const spine3 = J('Spine3');
  if (!pelvis || !lHip || !rHip || !spine3) {
    return {
      ok: false, applied: 0, bones: [], groundShift: 0, yawDeg: 0,
      error: 'SMPL 关节不足（需要 pelvis / L_Hip / R_Hip / Spine3）',
    };
  }

  hips.updateMatrixWorld(true);
  hips.getWorldPosition(_v1);
  /* 根锚定：SMPL 以骨盆为原点，骨架的髋在 ~1m 高处。只平移，不改方向。 */
  const offset = _v2.copy(_v1).sub(pelvis).clone();
  const at = (name) => {
    const p = J(name);
    return p ? p.add(offset) : null;
  };

  const bones = [];
  const mark = (name) => {
    const short = String(name).replace('mixamorig', '');
    if (!bones.includes(short)) bones.push(short);
  };

  /* 1. 身体朝向：left × up = front，绕世界 Y 转到目标 yaw */
  let yawDeg = 0;
  if (opts.yaw !== false) {
    /* 横轴必须水平（否则骨盆侧倾会污染 yaw）；纵轴**保留垂直分量** —— 叉积才有东西可叉 */
    const tLeft = lHip.clone().sub(rHip).setY(0).normalize();
    const tUp = spine3.clone().sub(pelvis);
    const tFront = new THREE.Vector3().crossVectors(tLeft, tUp).setY(0);
    const lu = findBone(hips, 'LeftUpLeg');
    const ru = findBone(hips, 'RightUpLeg');
    const neckB = findBone(hips, 'Neck');
    if (lu && ru && neckB && tFront.lengthSq() > 1e-8) {
      const hipW = hips.getWorldPosition(new THREE.Vector3());
      lu.getWorldPosition(_v1);
      ru.getWorldPosition(_v2);
      const bindLeft = _v1.clone().sub(_v2).setY(0).normalize();
      neckB.getWorldPosition(_v3);
      const bindUp = _v3.clone().sub(hipW);
      const bindFront = new THREE.Vector3().crossVectors(bindLeft, bindUp).setY(0);
      if (bindFront.lengthSq() > 1e-8) {
        tFront.normalize();
        bindFront.normalize();
        const cos = THREE.MathUtils.clamp(bindFront.dot(tFront), -1, 1);
        const sign = Math.sign(bindFront.clone().cross(tFront).y) || 1;
        const angle = Math.acos(cos) * sign;
        if (Math.abs(angle) > 1e-3) {
          _q1.setFromAxisAngle(_yAxis, angle);
          applyWorldRotToLocal(hips, _q1);
          hips.updateMatrixWorld(true);
          yawDeg = +(angle * 180 / Math.PI).toFixed(1);
        }
      }
    }
  }

  /* 2. 脊柱：Hips→Spine→Spine1→Spine2→Neck 逐段对准目标关节 */
  const spine = RETARGET_SPINE
    .map((r) => ({ bone: findBone(hips, r.bone), target: at(r.target) }))
    .filter((r) => r.bone && r.target);
  if (spine.length) {
    /* 腰椎段（Hips → Spine）：转它等于转整个身体，但躯干前倾主要就体现在这一段；
       转完再 aim 四肢，腿会被拉回目标方向（与 importFrom3D 的做法一致） */
    const spineRoot = findBone(hips, 'Spine');
    if (aimAt(hips, spineRoot, spine[0].target)) mark('Hips');
    hips.updateMatrixWorld(true);
    for (let i = 0; i < spine.length; i++) {
      const { bone, target } = spine[i];
      const child = spine[i + 1]?.bone ?? firstBoneChild(bone);
      if (aimAt(bone, child, target)) mark(bone.name);
      hips.updateMatrixWorld(true);
    }
  }

  /* 3. 四肢：锁骨 → 上臂 → 前臂 → 手 / 大腿 → 小腿 → 脚 */
  for (const L of RETARGET_LIMBS) {
    const shoulder = findBone(hips, L.shoulder);
    const arm = findBone(hips, L.arm);
    const fore = findBone(hips, L.fore);
    const hand = findBone(hips, L.hand);
    const upLeg = findBone(hips, L.upLeg);
    const leg = findBone(hips, L.leg);
    const foot = findBone(hips, L.foot);

    if (aimAt(shoulder, arm, at(L.shoulderTarget))) mark(L.shoulder);
    if (aimAt(arm, fore, at(L.elbow))) mark(L.arm);
    if (aimAt(fore, hand, at(L.wrist))) mark(L.fore);
    if (aimAt(hand, firstBoneChild(hand), at(L.handTarget))) mark(L.hand);
    hips.updateMatrixWorld(true);

    if (aimAt(upLeg, leg, at(L.knee))) mark(L.upLeg);
    if (aimAt(leg, foot, at(L.ankle))) mark(L.leg);
    if (aimAt(foot, firstBoneChild(foot), at(L.footTarget))) mark(L.foot);
    hips.updateMatrixWorld(true);
  }

  /* 3b. 手：SMPL24 没有手指 —— 不补这一层，手停在绑定摊开扇形（大拇指外张、手指僵直）。
     先给自然垂手（微屈 + 拇指内收）；照片/视频里真实手势以后有手关键点时再覆盖。 */
  for (const [name, deg] of Object.entries(relaxedHandBones('both'))) {
    const bone = findBone(hips, name);
    if (!bone) continue;
    bone.rotation.set(
      THREE.MathUtils.degToRad(deg[0] || 0),
      THREE.MathUtils.degToRad(deg[1] || 0),
      THREE.MathUtils.degToRad(deg[2] || 0),
    );
    mark(name);
  }
  hips.updateMatrixWorld(true);

  /* 4. 接地（与 openpose.js 同一条判据：取身体表面最低点） */
  const groundShift = opts.ground === false ? 0 : groundPose(hips);

  return { ok: true, applied: bones.length, bones, groundShift, yawDeg };
}


