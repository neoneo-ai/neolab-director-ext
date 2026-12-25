import * as THREE from 'three';

/**
 * 程序化人体骨架（Mixamo 命名，对应 ArtCraft 的 mixamo GLB 角色）。
 * 用 THREE.Bone 层级搭建，每个骨骼挂可见网格段 → 无需外部模型资源。
 *
 * 体型（素体比例）由 BODY_SHAPES 参数表驱动：
 *   neutral 全部乘子为 1 → 与旧版数值逐位一致（老场景/老测试不受影响）
 *   male / female 只改比例，不改骨骼层级与命名
 */

const bone = (name, x, y, z) => {
  const b = new THREE.Bone();
  b.name = name;
  b.position.set(x, y, z);
  return b;
};

/**
 * 体型参数表（相对 neutral 的比例乘子）
 *  · shoulderW 肩宽     · hipW 骨盆宽      · torsoLen 躯干长
 *  · legLen 腿长        · armLen 前臂+手长 · shoulderLen 肩到肘长
 *  · armT 上臂粗        · legT 腿粗        · torsoT 躯干厚
 *  · headR 头围         · handSize 手掌    · footSize 脚长
 */
export const BODY_SHAPES = {
  neutral: {
    shoulderW: 1, hipW: 1, torsoLen: 1, legLen: 1, armLen: 1, shoulderLen: 1,
    armT: 1, legT: 1, torsoT: 1, headR: 1, handSize: 1, footSize: 1,
  },
  /* 男性：宽肩窄盆、四肢更粗、躯干与腿更长 */
  male: {
    shoulderW: 1.28, hipW: 0.92, torsoLen: 1.05, legLen: 1.06, armLen: 1.05,
    shoulderLen: 1.1, armT: 1.2, legT: 1.18, torsoT: 1.15, headR: 1.06,
    handSize: 1.12, footSize: 1.1,
  },
  /* 女性：窄肩宽盆、盆部更丰满、四肢纤细、整体略矮 */
  female: {
    shoulderW: 0.84, hipW: 1.2, torsoLen: 0.95, legLen: 0.98, armLen: 0.94,
    shoulderLen: 0.9, armT: 0.85, legT: 0.94, torsoT: 0.92, headR: 0.94,
    handSize: 0.85, footSize: 0.9,
  },
};

/** 取体型参数（未知键回退 neutral） */
export function bodyShape(shape = 'neutral') {
  return { ...BODY_SHAPES.neutral, ...(BODY_SHAPES[shape] ?? {}) };
}

/**
 * 各骨骼段的粗细（米，按部位取用体型乘子）。
 * 导出原因：src/pose/selfIntersection.js 拿它当自交胶囊的半径 —— 胶囊贴合姿势身体
 * 实际用的这层几何，穿模阈值才不是凭空来的。
 */
export function segThickness(name, S) {
  if (name.includes('Hips')) return 0.07 * S.torsoT;
  if (name.includes('Spine2')) return 0.07 * S.torsoT;
  if (name.includes('Spine')) return 0.06 * S.torsoT;
  if (name.includes('Neck')) return 0.04 * S.headR;
  if (name.includes('Shoulder')) return 0.05 * S.armT;
  if (name.includes('ForeArm')) return 0.04 * S.armT;
  if (name.includes('Arm')) return 0.045 * S.armT;
  if (name.includes('UpLeg')) return 0.065 * S.legT;
  if (name.includes('Leg')) return 0.05 * S.legT;
  if (name.includes('Foot')) return 0.045 * S.legT;
  return 0.035;
}

/**
 * 构建骨架并返回根骨骼（髋骨）。
 * 骨骼层级：Hips → Spine → Spine1 → Spine2 → Neck → Head，另有四肢链。
 * @param {string} shape neutral | male | female
 */
export function createRig(shape = 'neutral') {
  const S = bodyShape(shape);

  /* 髋高 = 髋下沉 0.06 + 大腿 0.44 + 小腿 0.42 + 踝到趾 0.06（腿长乘子联动）*/
  const hipY = 0.06 + (0.44 + 0.42 + 0.06) * S.legLen + 0.02;

  const hips = bone('mixamorigHips', 0, hipY, 0);
  hips.userData.shape = shape; // 网格层据此复用同一套体型
  const spine = bone('mixamorigSpine', 0, 0.1 * S.torsoLen, 0);
  const spine1 = bone('mixamorigSpine1', 0, 0.12 * S.torsoLen, 0);
  const chest = bone('mixamorigSpine2', 0, 0.12 * S.torsoLen, 0);
  const neck = bone('mixamorigNeck', 0, 0.16 * S.torsoLen, 0);
  const head = bone('mixamorigHead', 0, 0.08 * S.torsoLen, 0);

  hips.add(spine);
  spine.add(spine1);
  spine1.add(chest);
  chest.add(neck);
  neck.add(head);

  /** side: 1 = Left, -1 = Right */
  function buildArm(side) {
    const s = side > 0 ? 'Left' : 'Right';
    const shoulder = bone(`mixamorig${s}Shoulder`, 0.06 * S.shoulderW * side, 0.1 * S.torsoLen, 0);
    const upper = bone(`mixamorig${s}Arm`, 0.12 * S.shoulderLen * side, -0.02, 0);
    const fore = bone(`mixamorig${s}ForeArm`, 0.26 * S.armLen * side, 0, 0);
    const hand = bone(`mixamorig${s}Hand`, 0.24 * S.armLen * side, 0, 0);
    chest.add(shoulder);
    shoulder.add(upper);
    upper.add(fore);
    fore.add(hand);
  }

  function buildLeg(side) {
    const s = side > 0 ? 'Left' : 'Right';
    const up = bone(`mixamorig${s}UpLeg`, 0.09 * S.hipW * side, -0.06, 0);
    const low = bone(`mixamorig${s}Leg`, 0, -0.44 * S.legLen, 0);
    const foot = bone(`mixamorig${s}Foot`, 0, -0.42 * S.legLen, 0);
    const toe = bone(`mixamorig${s}ToeBase`, 0, -0.06 * S.legLen, 0.13 * S.footSize);
    hips.add(up);
    up.add(low);
    low.add(foot);
    foot.add(toe);
  }

  buildArm(1);
  buildArm(-1);
  buildLeg(1);
  buildLeg(-1);

  return hips;
}


/** 关节补球（肩 / 肘 / 髋 / 膝）：肢体段是刚性圆柱，弯曲时接缝处会露骨 */
const JOINT_SPHERES = {
  LeftShoulder: (S) => 0.062 * S.armT,
  RightShoulder: (S) => 0.062 * S.armT,
  LeftForeArm: (S) => 0.046 * S.armT,
  RightForeArm: (S) => 0.046 * S.armT,
  LeftUpLeg: (S) => 0.072 * S.legT,
  RightUpLeg: (S) => 0.072 * S.legT,
  LeftLeg: (S) => 0.056 * S.legT,
  RightLeg: (S) => 0.056 * S.legT,
};

/**
 * 给骨架挂上可见网格段，让骨骼旋转在视觉上可见（人偶效果）。
 * @param {THREE.Bone} hips createRig() 的返回值
 * @param {string} [shape] 省略时读取 hips.userData.shape
 */
export function attachBodyMesh(hips, shape = hips?.userData?.shape ?? 'neutral') {
  const S = bodyShape(shape);
  const bodyMat = new THREE.MeshStandardMaterial({
    color: 0xdcdcdc,
    roughness: 0.65,
  });

  function addShape(parent, geo, pos) {
    const mesh = new THREE.Mesh(geo, bodyMat);
    if (pos) mesh.position.copy(pos);
    parent.add(mesh);
    return mesh;
  }

  hips.traverse((b) => {
    if (!b.isBone) return;
    const name = b.name;
    const short = name.replace(/^mixamorig/i, '');
    const child = b.children.find((c) => c.isBone);

    // 躯干加粗（骨盆 / 胸腔）：男性宽胸窄盆，女性窄胸宽盆
    if (short === 'Hips') {
      addShape(b, new THREE.BoxGeometry(0.24 * S.hipW, 0.15, 0.13 * S.torsoT), new THREE.Vector3(0, -0.01, 0));
    } else if (short === 'Spine2') {
      addShape(b, new THREE.BoxGeometry(0.26 * S.shoulderW, 0.16, 0.13 * S.torsoT), new THREE.Vector3(0, 0.04, 0));
    }

    // 关节补球：贴关节原点，弯曲时遮住相邻圆柱段之间的棱角
    const jointR = JOINT_SPHERES[short];
    if (jointR) addShape(b, new THREE.SphereGeometry(jointR(S), 16, 12), null);

    if (child) {
      // 圆柱段：从本骨骼指向第一个子骨骼（沿子骨骼局部偏移方向）
      const offset = child.position.clone();
      const len = offset.length();
      if (len > 1e-4) {
        const t = segThickness(name, S);
        const geo = new THREE.CylinderGeometry(t, t, len, 14);
        const mesh = addShape(b, geo, offset.clone().multiplyScalar(0.5));
        mesh.quaternion.setFromUnitVectors(
          new THREE.Vector3(0, 1, 0),
          offset.clone().normalize(),
        );
      }
    } else {
      // 末端骨骼：头 = 球，手 / 脚趾 = 盒
      if (short === 'Head') {
        addShape(b, new THREE.SphereGeometry(0.105 * S.headR, 20, 16), new THREE.Vector3(0, 0.09 * S.headR, 0));
      } else if (short.includes('Hand')) {
        const side = short.includes('Left') ? 1 : -1;
        addShape(
          b,
          new THREE.BoxGeometry(0.1 * S.handSize, 0.05 * S.handSize, 0.08 * S.handSize),
          new THREE.Vector3(0.045 * S.handSize * side, 0, 0),
        );
      } else if (short === 'ToeBase') {
        addShape(
          b,
          new THREE.BoxGeometry(0.07 * S.footSize, 0.05 * S.footSize, 0.14 * S.footSize),
          new THREE.Vector3(0, -0.02 * S.footSize, 0.06 * S.footSize),
        );
      }
    }
  });

  return bodyMat;
}
