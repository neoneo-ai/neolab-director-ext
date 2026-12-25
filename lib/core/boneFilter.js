/**
 * 骨骼黑名单与最小可摆骨骼集 —— 全项目的单一来源
 *
 * 浏览器端（src/pose/poseController.js 挂手柄）与 Node 脚本（scripts/lib/glbProbe.mjs
 * 体检、scripts/importMixamo.mjs 导入校验）必须用同一套判定，否则「导入时说把手合规、
 * 进应用发现超上限被截断」这类不一致就会出现。因此本模块只允许纯字符串逻辑：
 * 不 import three、不碰 DOM，Node 与浏览器都能直接用。
 */

/** 对应参考实现 FKBoneFilter.ts：黑名单过滤掉不需要手动摆的骨骼
 *  （追加的手指 / 眼骨：Mixamo 规范素体比程序化骨架多 40 根手指骨 + 眼骨，
 *    预设与 IK 链都不操作它们，挂手柄只会让视口凭空多出一堆红球） */
export const FK_BONE_BLACKLIST = [
  'toe_end',
  'toe',
  'def',
  'end',
  'headtop',
  'thumb',
  'index',
  'middle',
  'ring',
  'pinky',
  'eye',
  'twist',
];

/** 骨骼是否允许手动姿势（黑名单按小写子串匹配，与 Mixamo / 程序化命名都兼容） */
export function isPoseableBone(boneName) {
  const n = String(boneName).toLowerCase();
  return !FK_BONE_BLACKLIST.some((s) => n.includes(s));
}

/** 可摆把手数量上限：本项目姿态系统（预设 / IK 链 / 撤销面板）按此设计 */
export const MAX_POSEABLE_BONES = 24;

/** 导入外部素体所需的最小骨骼集（缺一个就没法摆姿势 / 跑 IK） */
export const CORE_BONE_KEYS = [
  'Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head',
  'LeftShoulder', 'LeftArm', 'LeftForeArm', 'LeftHand',
  'RightShoulder', 'RightArm', 'RightForeArm', 'RightHand',
  'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'LeftToeBase',
  'RightUpLeg', 'RightLeg', 'RightFoot', 'RightToeBase',
];
