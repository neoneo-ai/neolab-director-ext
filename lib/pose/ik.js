import * as THREE from 'three';
import { clampBone } from './jointLimits.js';

/**
 * CCD IK 求解：末端 → 目标，每轮从靠末端骨骼往根转。
 *
 * 关键点：
 *  · 旋转轴 = (骨→末端) × (骨→目标)。绕 u×v 正向旋转 u 才能把 u 转向 v；
 *    写成反序（v×u）会让 CCD 朝反方向发散（表现为末端越拖越远、根骨猛转）。
 *  · 世界空间增量四元数换算回 local 后 premultiply，
 *    转完立刻 updateMatrixWorld 再算下一根骨。
 */

export const CCD_ITERATIONS = 8; // 迭代轮数
export const CCD_MAX_STEP = 0.4; // 每根骨每轮最大转动 (rad)，防抽搐
export const CCD_TOLERANCE = 0.005; // 5mm 内视为收敛

/**
 * IK 路由表：被拖骨骼类型 → { 末端骨骼, 链根骨骼 }。
 * 链由「末端 → 链根」沿父子关系动态回溯得到，避免手写链名出错。
 */
export const IK_ROUTES = {
  Hand: { eff: 'Hand', root: 'Arm' },
  ForeArm: { eff: 'Hand', root: 'Arm' },
  Arm: { eff: 'Hand', root: 'Arm' },
  Shoulder: { eff: 'Hand', root: 'Arm' },
  Foot: { eff: 'Foot', root: 'UpLeg' },
  Leg: { eff: 'Foot', root: 'UpLeg' },
  UpLeg: { eff: 'Foot', root: 'UpLeg' },
  ToeBase: { eff: 'Foot', root: 'UpLeg' },
};

/** 复用向量，避免每帧分配 */
const _stepQ = new THREE.Quaternion(); // CCD 单步旋转
const _parentQ = new THREE.Quaternion(); // 父级世界朝向
const _localQ = new THREE.Quaternion(); // 换算后的 local 增量
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _axis = new THREE.Vector3();
const _effWorld = new THREE.Vector3();
const _boneWorld = new THREE.Vector3();

/**
 * 世界空间增量四元数 → 骨骼 local（premultiply）
 */
export function applyWorldDelta(bone, worldDelta) {
  bone.parent.getWorldQuaternion(_parentQ);
  _localQ.copy(_parentQ).invert().multiply(worldDelta).multiply(_parentQ);
  bone.quaternion.premultiply(_localQ);
}

/**
 * CCD 求解主循环。
 * @param {THREE.Bone[]} chain  IK 链（根 → 末端 顺序）
 * @param {THREE.Bone} effector 末端效应器
 * @param {THREE.Vector3} target  目标世界坐标
 * @param {THREE.Object3D} root  骨架根（用于 updateMatrixWorld）
 */
export function solveCCD(chain, effector, target, root) {
  if (!chain.length || !effector) return;

  for (let iter = 0; iter < CCD_ITERATIONS; iter++) {
    effector.getWorldPosition(_effWorld);
    if (_effWorld.distanceTo(target) < CCD_TOLERANCE) break;

    // 从末端骨骼往根转
    for (let i = chain.length - 1; i >= 0; i--) {
      const b = chain[i];
      b.getWorldPosition(_boneWorld);
      _v1.copy(target).sub(_boneWorld); // 骨→目标
      _v2.copy(_effWorld).sub(_boneWorld); // 骨→末端
      const l1 = _v1.length();
      const l2 = _v2.length();
      if (l1 < 1e-6 || l2 < 1e-6) continue;
      _v1.divideScalar(l1);
      _v2.divideScalar(l2);
      const dot = THREE.MathUtils.clamp(_v1.dot(_v2), -1, 1);
      const angle = Math.acos(dot);
      if (angle < 1e-4) continue;

      // 旋转轴 = u × v（u = 骨→末端, v = 骨→目标）
      _axis.copy(_v2).cross(_v1);
      if (_axis.lengthSq() < 1e-10) continue; // 共线，无需转
      _axis.normalize();

      // 限制单步角度
      const step = Math.min(angle, CCD_MAX_STEP);
      _stepQ.setFromAxisAngle(_axis, step);

      applyWorldDelta(b, _stepQ);
      /* 解剖限幅：CCD 不懂关节限制，转完立刻按绑定姿态拉回可行域（无 bindQ 的骨架跳过） */
      clampBone(b, b.userData?.bindQ);
      root.updateMatrixWorld(true);

      effector.getWorldPosition(_effWorld);
    }
  }
}
