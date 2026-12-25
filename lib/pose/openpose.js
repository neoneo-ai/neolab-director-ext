/**
 * OpenPose ↔ Mixamo 骨架转换。
 *
 * 导入：OpenPose JSON（2D/3D 关键点）→ 骨骼旋转
 * 导出：当前骨架世界坐标 → OpenPose BODY_25 JSON
 *
 * 支持的关键点布局（按数组长度自动识别）：
 *  - 25 关键点（75/100 值）：BODY_25
 *      0:Nose 1:Neck 2:RShoulder 3:RElbow 4:RWrist 5:LShoulder 6:LElbow 7:LWrist
 *      8:MidHip 9:RHip 10:RKnee 11:RAnkle 12:LHip 13:LKnee 14:LAnkle
 *      15:REye 16:LEye 17:REar 18:LEar 19-24:脚趾/脚跟
 *  - 18 关键点（54/72 值）：OpenPose COCO 模型输出序
 *      0:Nose 1:Neck 2:RShoulder 3:RElbow 4:RWrist 5:LShoulder 6:LElbow 7:LWrist
 *      8:RHip 9:RKnee 10:RAnkle 11:LHip 12:LKnee 13:LAnkle
 *      14:REye 15:LEye 16:REar 17:LEar
 *  - 17 关键点（51/68 值）：MSCOCO 官方序
 *      0:Nose 1:LEye 2:REye 3:LEar 4:REar 5:LShoulder 6:RShoulder 7:LElbow
 *      8:RElbow 9:LWrist 10:RWrist 11:LHip 12:RHip 13:LKnee 14:RKnee
 *      15:LAnkle 16:RAnkle
 *
 * 2D → 3D 策略（深度抬升 depth lifting）：
 *  2D 关键点只有 X/Y，直接当 3D 用会让骨骼长度对不上（投影缩短），
 *  导致方向匹配算出乱转。这里沿骨架链逐关节求解 Z：
 *    已知父关节 3D 位置 P 与子关节 2D 目标 (tx,ty)，骨骼长度 L，
 *    令子关节 XY = (tx,ty)，解 (cz-pz)² = L² - |(tx-px,ty-py)|²
 *  得到保持骨长的 3D 目标链，再做逐骨方向匹配旋转，姿态即可复现。
 *
 * 3D 关键点通路（pose_keypoints_3d 长度 ≥ 68 → importFrom3D）：
 *  关键点已是世界坐标，跳过深度抬升，直接逐骨匹配方向。两条必备约定：
 *   1. 根锚定 —— MediaPipe WorldLandmarks 等估计器把整份点以**髋中心为原点**
 *      （髋在 0,0,0），骨架的髋却在离地 1m 处。直接把点当绝对坐标用，「髋→颈」
 *      方向就变成指向地板，脊柱整个倒扣。importFrom3D 以 MidHip 为锚把整份点
 *      平移到骨架髋上（只平移，方向与骨长比例不变）。
 *   2. 只消费方向 —— 尺度不影响姿态，所以估计器的米制偏差（MediaPipe 躯干偏短
 *      约 20%）不会毁掉姿态；接地与走位由 groundPose 负责。
 *  逐图自检与误差量化见 `npm run pose:eval` / `npm run pose:diag`。
 */

import * as THREE from 'three';

// ── BODY_25 关键点索引（内部统一表示）──
export const OP = {
  Nose: 0, Neck: 1,
  RShoulder: 2, RElbow: 3, RWrist: 4,
  LShoulder: 5, LElbow: 6, LWrist: 7,
  MidHip: 8, RHip: 9, RKnee: 10, RAnkle: 11,
  LHip: 12, LKnee: 13, LAnkle: 14,
  REye: 15, LEye: 16, REar: 17, LEar: 18,
  LBigToe: 19, LSmallToe: 20, LHeel: 21,
  RBigToe: 22, RSmallToe: 23, RHeel: 24,
};

/** 3D 通路里需要做横向尺度归一的关节（只有脚会被单目估计压窄到中线） */
const LEG_LATERAL = new Set([OP.RAnkle, OP.LAnkle]);

// ── 默认选项 ──
export const DEFAULT_OPTIONS = {
  /** 翻转 Y 轴（2D 图像坐标 Y-down → 世界坐标 Y-up）；缺省按数据维度自动判断 */
  flipY: undefined,
  /** 关键点置信度阈值 */
  confidenceThreshold: 0.05,
  /** 多人时选择第几个人物 */
  personIndex: 0,
  /** 2D 导入后是否把整体下沉到贴地（跪/卧姿态必需；3D 导入不受影响） */
  ground: true,
  /** 手动指定姿态朝向（度）；缺省按腿部屈膝方向自动对齐 */
  yaw: undefined,
};

// 2D 目标距离超过骨长此倍数 → 视为坏关键点，截断该链
const MAX_STRETCH = 1.9;

// ── 深度方向先验（解决「跪姿变坐姿」）──
// 单目 2D 关键点只有 X/Y，深度 Z 靠「投影缩短」反推，其符号本身不可观测。
// 骨骼的解剖学构型给出了唯一合理朝向：
//   · 髋→膝（大腿）：膝只能向后弯，大腿朝前伸/抬起 → 深度补向身体正面
//   · 膝→踝（小腿）：膝关节单向，小腿只会折向身体背面 → 深度补向背面
//   · 肩→肘 / 肘→腕：手臂的常态是向前伸/抱物，两段都朝身体正面
// 若两段都朝正面（旧行为），跪姿就变成「大腿与小腿一起朝镜头摊开」= 坐在地上。
const FRONT = 1;
const BACK = -1;

// ── 复用临时对象，避免每次导入分配 ──
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3();
const _parentQ = new THREE.Quaternion();
const _localQ = new THREE.Quaternion();
const _identQ = new THREE.Quaternion();

// ════════════════════════════════════════════════════════════
// 工具函数
// ════════════════════════════════════════════════════════════

function extractKeypoint(arr, idx, is3D) {
  const stride = is3D ? 4 : 3;
  const base = idx * stride;
  if (base + stride - 1 >= arr.length) return null;
  const kp = {
    x: arr[base],
    y: arr[base + 1],
    score: is3D ? arr[base + 3] : arr[base + 2],
  };
  if (is3D) kp.z = arr[base + 2];
  return kp;
}

function kpValid(kp, threshold) {
  return !!kp && kp.score >= threshold && isFinite(kp.x) && isFinite(kp.y);
}

export function findBone(hips, shortName) {
  let found = null;
  hips.traverse((b) => {
    if (!b.isBone) return;
    if (b.name.replace('mixamorig', '') === shortName) found = b;
  });
  return found;
}

/** 收集脊柱链骨骼（Hips 之后 → Neck 之前） */
function collectSpineBones(hips, neck) {
  const bones = [];
  let cur = hips;
  while (cur && cur !== neck) {
    if (cur !== hips && cur.isBone) bones.push(cur);
    let next = null;
    for (const c of cur.children) {
      if (!c.isBone) continue;
      if (c === neck) { next = c; break; }
      if (!next) next = c;
    }
    cur = next;
  }
  return bones;
}

/** 计算把 dirFrom 转到 dirTo 的四元数（两向量须已归一化） */
export function rotationBetween(dirFrom, dirTo) {
  const dot = THREE.MathUtils.clamp(dirFrom.dot(dirTo), -1, 1);
  if (dot > 0.9999) return new THREE.Quaternion();
  if (dot < -0.9999) {
    const perp = Math.abs(dirFrom.x) < 0.9 ? _v1.set(1, 0, 0) : _v1.set(0, 1, 0);
    const axis = new THREE.Vector3().crossVectors(dirFrom, perp).normalize();
    return new THREE.Quaternion().setFromAxisAngle(axis, Math.PI);
  }
  const axis = new THREE.Vector3().crossVectors(dirFrom, dirTo);
  if (axis.lengthSq() < 1e-10) return new THREE.Quaternion();
  axis.normalize();
  return new THREE.Quaternion().setFromAxisAngle(axis, Math.acos(dot));
}

/** 在骨骼 local 空间施加世界空间旋转增量 */
export function applyWorldRotToLocal(bone, worldDelta) {
  if (bone.parent) {
    bone.parent.getWorldQuaternion(_parentQ);
    _localQ.copy(_parentQ).invert().multiply(worldDelta).multiply(_parentQ);
  } else {
    _localQ.copy(worldDelta);
  }
  bone.quaternion.premultiply(_localQ);
}

// ════════════════════════════════════════════════════════════
// 解析：多种关键点布局 → 统一 BODY_25 索引
// ════════════════════════════════════════════════════════════

/** OpenPose COCO-18 序 → BODY_25 索引 */
const OP18_TO_BODY25 = [0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18];
/** MSCOCO-17 序 → BODY_25 索引 */
const COCO17_TO_BODY25 = [0, 15, 16, 17, 18, 5, 2, 6, 3, 7, 4, 12, 9, 13, 10, 14, 11];

function parseOpenPose(input, personIndex) {
  let data;
  if (typeof input === 'string') {
    try { data = JSON.parse(input); } catch (e) { return { error: 'JSON 解析失败: ' + e.message }; }
  } else {
    data = input;
  }
  if (!data.people?.length) return { error: '未找到 people 数组' };

  const person = data.people[Math.min(personIndex, data.people.length - 1)];
  if (!person) return { error: `人物索引 ${personIndex} 不存在` };

  let arr, is3D = false;
  if (person.pose_keypoints_3d?.length >= 68) {
    arr = person.pose_keypoints_3d;
    is3D = true;
  } else if (person.pose_keypoints_2d?.length >= 51) {
    arr = person.pose_keypoints_2d;
  } else {
    return { error: '未找到有效的 pose_keypoints_2d / pose_keypoints_3d' };
  }

  const stride = is3D ? 4 : 3;
  const count = Math.floor(arr.length / stride);
  let layout;
  if (count >= 25) layout = 'body25';
  else if (count >= 18) layout = 'op18';
  else layout = 'coco17';

  const raw = [];
  for (let i = 0; i < count; i++) raw.push(extractKeypoint(arr, i, is3D));

  // 统一映射到 BODY_25 索引
  const kps = new Array(25).fill(null);
  if (layout === 'body25') {
    for (let i = 0; i < 25; i++) kps[i] = raw[i] || null;
  } else if (layout === 'op18') {
    for (let i = 0; i < 18; i++) kps[OP18_TO_BODY25[i]] = raw[i] || null;
    // 合成 MidHip
    if (kps[OP.RHip] && kps[OP.LHip]) {
      const r = kps[OP.RHip], l = kps[OP.LHip];
      kps[OP.MidHip] = { x: (r.x + l.x) / 2, y: (r.y + l.y) / 2, z: ((r.z || 0) + (l.z || 0)) / 2, score: Math.min(r.score, l.score) };
    }
  } else {
    for (let i = 0; i < 17; i++) kps[COCO17_TO_BODY25[i]] = raw[i] || null;
    if (kps[OP.RHip] && kps[OP.LHip]) {
      const r = kps[OP.RHip], l = kps[OP.LHip];
      kps[OP.MidHip] = { x: (r.x + l.x) / 2, y: (r.y + l.y) / 2, z: ((r.z || 0) + (l.z || 0)) / 2, score: Math.min(r.score, l.score) };
    }
  }

  return { keypoints: kps, is3D };
}

// ════════════════════════════════════════════════════════════
// 2D 目标 → 世界坐标 XY（自动缩放 + 以髋中心锚定）
// ════════════════════════════════════════════════════════════

function computeJoints2D(kps, opts, hips) {
  const thr = opts.confidenceThreshold;
  const rawLH = kps[OP.LHip], rawRH = kps[OP.RHip];
  const anchorKp = kps[OP.MidHip] || (rawLH && rawRH ? { x: (rawLH.x + rawRH.x) / 2, y: (rawLH.y + rawRH.y) / 2, score: 1 } : null);

  if (!anchorKp || (!kpValid(rawLH, thr) && !kpValid(rawRH, thr))) {
    return { error: '髋部关键点置信度不足（需要 LHip + RHip）' };
  }

  hips.getWorldPosition(_v1);
  const hipsWorld = _v1.clone();

  // 自动缩放：髋→颈 高度比（2D 投影可能缩短，取多个参考里较稳的一个）
  let scale = 1;
  const neckKp = kps[OP.Neck];
  if (kpValid(neckKp, thr)) {
    const srcH = Math.hypot(neckKp.x - anchorKp.x, neckKp.y - anchorKp.y);
    if (srcH > 1) {
      const neckB = findBone(hips, 'Neck');
      if (neckB) {
        neckB.getWorldPosition(_v2);
        const worldH = _v2.distanceTo(hipsWorld);
        if (worldH > 1e-4) scale = worldH / srcH;
      }
    }
  }

  const flipY = opts.flipY === undefined ? true : opts.flipY;
  const toXY = (kp) => {
    if (!kpValid(kp, thr)) return null;
    return {
      x: (kp.x - anchorKp.x) * scale + hipsWorld.x,
      y: (flipY ? -(kp.y - anchorKp.y) : (kp.y - anchorKp.y)) * scale + hipsWorld.y,
    };
  };

  const xy = {};
  for (const [name, idx] of [
    ['Nose', OP.Nose], ['Neck', OP.Neck],
    ['RShoulder', OP.RShoulder], ['RElbow', OP.RElbow], ['RWrist', OP.RWrist],
    ['LShoulder', OP.LShoulder], ['LElbow', OP.LElbow], ['LWrist', OP.LWrist],
    ['RHip', OP.RHip], ['RKnee', OP.RKnee], ['RAnkle', OP.RAnkle],
    ['LHip', OP.LHip], ['LKnee', OP.LKnee], ['LAnkle', OP.LAnkle],
  ]) {
    const v = toXY(kps[idx]);
    if (v) xy[name] = v;
  }

  return { xy, scale };
}

// ════════════════════════════════════════════════════════════
// 深度抬升：2D 目标链 → 保持骨长的 3D 目标链
// ════════════════════════════════════════════════════════════

/** 身体正面方向（世界）：骨盆上方向 × 髋右向量，跟随角色朝向（背对镜头时自动反向） */
const _f1 = new THREE.Vector3();
const _f2 = new THREE.Vector3();
const _f3 = new THREE.Vector3();
function bodyFrontAxis(hips) {
  const neck = findBone(hips, 'Neck');
  const lu = findBone(hips, 'LeftUpLeg');
  const ru = findBone(hips, 'RightUpLeg');
  if (!neck || !lu || !ru) return new THREE.Vector3(0, 0, 1);
  hips.getWorldPosition(_f1);
  neck.getWorldPosition(_f2);
  const up = _f2.sub(_f1).normalize();
  lu.getWorldPosition(_f1);
  ru.getWorldPosition(_f3);
  const right = _f3.sub(_f1).normalize(); // 左髋 → 右髋 = 角色右侧
  const front = new THREE.Vector3().crossVectors(up, right);
  if (front.lengthSq() < 1e-8) return new THREE.Vector3(0, 0, 1);
  return front.normalize();
}

/**
 * @param {THREE.Vector3} anchor 链根关节的当前世界位置
 * @param {Array<{xy:{x,y}, len:number, zSign?:number}>} items 逐关节的 2D 目标、骨骼长度与深度方向
 * @param {THREE.Vector3} front 身体正面方向（单位向量）
 * @returns {THREE.Vector3[]} 与 items 对齐的 3D 目标（坏关键点处截断）
 */
function liftChain(anchor, items, front) {
  const out = [];
  const prev = anchor.clone();
  for (const item of items) {
    if (!item.xy) break;
    const dx = item.xy.x - prev.x;
    const dy = item.xy.y - prev.y;
    const m = Math.hypot(dx, dy);
    const L = item.len;
    if (m > L * MAX_STRETCH) break; // 2D 距离远超骨长 → 坏关键点
    const p = new THREE.Vector3(prev.x + dx, prev.y + dy, prev.z);
    if (m < L) {
      // 投影缩短 → 这根骨在深度方向有分量：沿身体前后方向补足到骨长
      const depth = Math.sqrt(L * L - m * m) * (item.zSign ?? FRONT);
      p.addScaledVector(front, depth);
    } else {
      // 投影变长（关键点噪声）→ 按骨长等比缩回，深度保持
      const k = L / m;
      p.x = prev.x + dx * k;
      p.y = prev.y + dy * k;
    }
    out.push(p);
    prev.copy(p);
  }
  return out;
}

/** 旋转 bone，使其子关节指向 target3D */
function aimBone(bone, childBone, target3D, hips) {
  bone.getWorldPosition(_v1);
  childBone.getWorldPosition(_v2);
  const cur = _v3.copy(_v2).sub(_v1);
  if (cur.lengthSq() < 1e-10) return false;
  cur.normalize();
  const tgt = _v4.copy(target3D).sub(_v1);
  if (tgt.lengthSq() < 1e-10) return false;
  tgt.normalize();
  const delta = rotationBetween(cur, tgt);
  if (delta.angleTo(_identQ) < 1e-4) return false;
  applyWorldRotToLocal(bone, delta);
  hips.updateMatrixWorld(true);
  return true;
}

/**
 * 骨骼世界长度 = 父关节到本关节的距离（旋转不变）。
 * 注意：外部 GLB 素体的 local 偏移是建模单位（如厘米），
 * 必须乘父级世界缩放换算成米，否则与 2D 目标的世界米制偏移量纲不一致。
 */
function boneLen(bone) {
  if (!bone) return 0;
  bone.parent?.getWorldScale(_v1);
  const s = bone.parent ? _v1.x : 1;
  return bone.position.length() * (s || 1);
}

/**
 * 把整个骨架绕世界 Y 旋转（用于姿态朝向对齐 / 手动 yaw）
 * @returns {number} 实际角度（弧度）
 */
const _yAxis = new THREE.Vector3(0, 1, 0);
const _rotQ = new THREE.Quaternion();
function rotateHipsY(hips, angle) {
  if (!isFinite(angle) || Math.abs(angle) < 1e-4) return 0;
  _rotQ.setFromAxisAngle(_yAxis, angle);
  applyWorldRotToLocal(hips, _rotQ);
  hips.updateMatrixWorld(true);
  return angle;
}


/**
 * 腿部矢状面校正 —— 解决「跪姿被判成盘腿」以及「左右腿交叉」。
 *
 * 单目重建常把「小腿向身后折叠」估成「小腿向两侧摊开」：
 * 两者在画面上几乎一样，但前者是跪、后者是盘腿，而且两条腿都朝同侧时
 * 就会交叉到一起（右腿压到左腿前面）。
 * 人体跪 / 蹲时双腿基本落在矢状面（前后方向）内，因此这里把腿的
 * 「侧向分量」剥掉：大腿改为朝前下、小腿改为朝后（保留各自的垂直分量、
 * 骨长与数据里的前/后符号），左右腿便各归各位、不再交叉。
 * 膝盖基本伸直、或腿本来就在矢状面内时不处理。
 *
 * 注意：拉大腿会把整条腿（连同脚）绕髋转一圈。若这条腿的小腿不需要校正，
 * 踝就会被顺带拽到中线去 —— 所以只用大腿校正时，必须按原始踝目标把脚
 * 重新瞄回来（`ankleTargets`，2D 通路不传即维持原行为）。
 * @param {Record<string, THREE.Vector3>} [ankleTargets] 3D 通路的世界坐标踝目标
 * @returns {number} 校正的腿数
 */
function straightenLegsToSagittal(hips, front, ankleTargets) {
  const fwd = new THREE.Vector3(front.x, 0, front.z);
  if (fwd.lengthSq() < 1e-8) return 0;
  fwd.normalize();
  const back = fwd.clone().negate();

  /* 骨盆横轴：矢状面校正只该动「前后」。目标点若跟着身体朝向一起偏斜，
     双腿会被排到身体中线上去（走路 / 单膝跪最明显：一只脚贴到裆下）。
     所以往前后拉的同时，把横向锁回该侧髋的横向位置。 */
  const latAxis = new THREE.Vector3();
  const luB = findBone(hips, 'LeftUpLeg');
  const ruB = findBone(hips, 'RightUpLeg');
  let hasLat = false;
  if (luB && ruB) {
    luB.getWorldPosition(_v1);
    ruB.getWorldPosition(_v2);
    latAxis.copy(_v1).sub(_v2);
    hasLat = latAxis.lengthSq() > 1e-8;
    if (hasLat) latAxis.normalize();
  }
  const lockLateral = (target, ref) => {
    if (!hasLat) return target;
    target.addScaledVector(latAxis, ref.dot(latAxis) - target.dot(latAxis));
    return target;
  };

  /* 水平面内与「前后」正交的侧向分量大小 */
  const lateralOf = (v) => Math.abs(v.x * fwd.z - v.z * fwd.x);

  let fixed = 0;
  for (const side of ['Left', 'Right']) {
    const upLeg = findBone(hips, `${side}UpLeg`);
    const leg = findBone(hips, `${side}Leg`);
    const foot = findBone(hips, `${side}Foot`);
    if (!upLeg || !leg || !foot) continue;

    upLeg.getWorldPosition(_v1);
    const hip = _v1.clone();
    leg.getWorldPosition(_v1);
    const knee0 = _v1.clone();
    foot.getWorldPosition(_v1);
    const ankle0 = _v1.clone();

    const thigh = knee0.clone().sub(hip);
    const shin = ankle0.clone().sub(knee0);
    const thighLen = thigh.length();
    const shinLen = shin.length();
    if (thighLen < 1e-6 || shinLen < 1e-6) continue;
    if (thigh.angleTo(shin) < Math.PI / 6) continue; // 膝盖基本伸直 → 不处理

    const tHoriz = Math.hypot(thigh.x, thigh.z);
    const sHoriz = Math.hypot(shin.x, shin.z);
    const needThigh = tHoriz > 0.1 * thighLen && lateralOf(thigh) > 0.3 * tHoriz;
    const needShin = sHoriz > 0.1 * shinLen && lateralOf(shin) > 0.3 * sHoriz;
    if (!needThigh && !needShin) continue;

    /* 大腿：保留垂直分量，水平分量沿前后符号方向拉正（膝盖落到髋正前/正后） */
    if (needThigh) {
      const dy = knee0.y - hip.y;
      const horiz = Math.sqrt(Math.max(0, thighLen * thighLen - dy * dy));
      const dir = thigh.x * fwd.x + thigh.z * fwd.z >= 0 ? fwd : back;
      const kneeT = hip.clone().addScaledVector(dir, horiz);
      kneeT.y = knee0.y;
      aimBone(upLeg, leg, lockLateral(kneeT, hip), hips);
    }

    /* 只校正了大腿：整条腿（连同脚）被绕髋转走了，按原始踝目标把脚瞄回来。
       不补这一步，双脚会被并到身体中线（走路 / 单膝跪最明显）。 */
    const ankleTarget = ankleTargets && ankleTargets[`${side[0]}Ankle`];
    if (needThigh && !needShin && ankleTarget) aimBone(leg, foot, ankleTarget, hips);

    /* 小腿：同理，方向沿用数据里的前后符号（跪姿多为朝后） */
    if (needShin) {
      leg.getWorldPosition(_v1);
      const knee1 = _v1.clone();
      const dy = ankle0.y - knee0.y;
      const horiz = Math.sqrt(Math.max(0, shinLen * shinLen - dy * dy));
      const dir = shin.x * fwd.x + shin.z * fwd.z >= 0 ? fwd : back;
      const ankleT = knee1.clone().addScaledVector(dir, horiz);
      ankleT.y = knee1.y + dy;
      aimBone(leg, foot, lockLateral(ankleT, knee1), hips);
    }
    fixed++;
  }
  return fixed;
}

/**
 * 接地修正：整体下沉骨架，让最低点贴到角色局部地面（y = 0）。
 * 2D 关键点不含根高度，髋高只能沿用站立姿态 —— 不修正的话跪姿/卧姿会
 * 悬在半空（膝离地半米），看起来就不像跪着。
 * 父级只有绕 Y 的旋转与均匀缩放，所以只需改 hips.position.y。
 *
 * 最低点取「骨骼位置 ∪ 身体网格体表」：脚趾盒、关节球这些可见体积是挂在
 * 骨骼下的网格，比骨骼原点低一截（男性 footSize 1.1 → 低 5cm）。只量骨骼的
 * 话，体型越厚陷地越深。蒙皮网格的几何包围盒是绑定姿态的（不含形变），
 * 量了反而是错的，所以只统计非蒙皮网格（程序化身体 / 轮廓壳）。
 * @returns {number} 实际下沉量（米）
 */
export function groundPose(hips) {
  hips.updateMatrixWorld(true);
  let minY = Infinity;
  hips.traverse((o) => {
    if (o.isBone) {
      o.getWorldPosition(_v1);
      if (_v1.y < minY) minY = _v1.y;
    } else if (o.isMesh && !o.isSkinnedMesh && o.geometry?.attributes?.position) {
      if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
      o.updateWorldMatrix(true, false);
      const bb = o.geometry.boundingBox;
      for (let i = 0; i < 8; i++) {
        _v3.set(
          i & 1 ? bb.max.x : bb.min.x,
          i & 2 ? bb.max.y : bb.min.y,
          i & 4 ? bb.max.z : bb.min.z,
        ).applyMatrix4(o.matrixWorld);
        if (_v3.y < minY) minY = _v3.y;
      }
    }
  });
  hips.parent?.getWorldScale(_v2);
  const scaleY = hips.parent ? _v2.y || 1 : 1;
  /* 身材形变（P1，见 core/bodyMorphApply.js）把绑定姿态顶点改了：脚底相对骨骼整体上下移动，
     骨骼原点不动（形变只动网格）。形变层把「脚底相对绑定姿态移动了多少米」写在
     userData.bodyMorphSoleDeltaM（负 = 腿变长、脚往下；单位 = 世界米，minY 也是世界米），
     并给 root 补了一个反向位移。这里把它并进 minY → 形变层补的那点位移被正好抵消：
     两者相加 = 「按形变后的身体接地」，既不重复补一次，也不会互相抵消把脚埋进地里。 */
  const morphSoleDelta = Number(hips.userData?.bodyMorphSoleDeltaM);
  if (Number.isFinite(morphSoleDelta) && isFinite(minY)) minY += morphSoleDelta;
  if (!isFinite(minY) || Math.abs(minY) < 0.01) return 0;
  hips.position.y -= minY / scaleY;

  hips.updateMatrixWorld(true);
  return -minY;
}


// ════════════════════════════════════════════════════════════
// 导入
// ════════════════════════════════════════════════════════════

/**
 * 导入 OpenPose 姿态到骨架。
 *
 * @param {THREE.Bone} hips  髋骨（骨架根）
 * @param {string|object} input  OpenPose JSON
 * @param {object} [options]  { flipY, confidenceThreshold, personIndex }
 * @returns {{ ok: boolean, error?: string, joints?: number, is3D?: boolean }}
 */
export function importOpenPosePose(hips, input, options = {}) {
  const opts = { ...DEFAULT_OPTIONS, ...options };

  const parsed = parseOpenPose(input, opts.personIndex);
  if (parsed.error) return parsed;

  if (parsed.is3D) {
    // 3D 关键点：直接用位置做方向匹配（不做深度抬升）
    return importFrom3D(hips, parsed.keypoints, opts);
  }

  const res = computeJoints2D(parsed.keypoints, opts, hips);
  if (res.error) return res;
  const { xy } = res;

  hips.updateMatrixWorld(true);

  /* 身体正面方向：决定「投影缩短」的深度补给哪一侧（脊柱前倾不改变骨盆朝向，故先取） */
  const front = bodyFrontAxis(hips);

  // ── 脊柱：髋→颈 方向，均分到脊柱链 ──
  const neckB = findBone(hips, 'Neck');
  if (xy.Neck && neckB) {
    hips.getWorldPosition(_v1);
    neckB.getWorldPosition(_v2);
    const bindDir = _v3.copy(_v2).sub(_v1);
    if (bindDir.lengthSq() > 1e-10) {
      bindDir.normalize();
      const spineLen = _v2.distanceTo(_v1);
      const neckTargets = liftChain(_v1.clone(), [{ xy: xy.Neck, len: spineLen, zSign: FRONT }], front);
      if (neckTargets.length) {
        const tgtDir = _v4.copy(neckTargets[0]).sub(_v1);
        if (tgtDir.lengthSq() > 1e-10) {
          tgtDir.normalize();
          const totalRot = rotationBetween(bindDir, tgtDir);
          const spineBones = collectSpineBones(hips, neckB);
          const n = spineBones.length;
          if (n > 0 && totalRot.angleTo(_identQ) > 1e-4) {
            const perBone = new THREE.Quaternion().identity().slerp(totalRot, 1 / n);
            for (const sb of spineBones) applyWorldRotToLocal(sb, perBone);
            hips.updateMatrixWorld(true);
          }
        }
      }
    }
    // 头部：颈→鼻 方向
    const headB = findBone(hips, 'Head');
    if (xy.Nose && headB) {
      neckB.getWorldPosition(_v1);
      const headLen = boneLen(headB);
      const noseTargets = liftChain(_v1.clone(), [{ xy: xy.Nose, len: headLen, zSign: FRONT }], front);
      if (noseTargets.length) aimBone(neckB, headB, noseTargets[0], hips);
    }
  }

  // ── 四肢链：深度抬升后逐骨方向匹配 ──
  // midZ/tipZ 见 FRONT/BACK 注释：腿的小腿只能向后折，手臂两段朝前
  const chains = [
    { root: 'LeftUpLeg', mid: 'LeftLeg', tip: 'LeftFoot', midXY: 'LKnee', tipXY: 'LAnkle', midZ: FRONT, tipZ: BACK },
    { root: 'RightUpLeg', mid: 'RightLeg', tip: 'RightFoot', midXY: 'RKnee', tipXY: 'RAnkle', midZ: FRONT, tipZ: BACK },
    { root: 'LeftArm', mid: 'LeftForeArm', tip: 'LeftHand', midXY: 'LElbow', tipXY: 'LWrist', midZ: FRONT, tipZ: FRONT },
    { root: 'RightArm', mid: 'RightForeArm', tip: 'RightHand', midXY: 'RElbow', tipXY: 'RWrist', midZ: FRONT, tipZ: FRONT },
  ];

  let applied = 0;
  for (const c of chains) {
    const root = findBone(hips, c.root);
    const mid = findBone(hips, c.mid);
    const tip = findBone(hips, c.tip);
    if (!root || !mid) continue;

    root.getWorldPosition(_v1);
    const targets = liftChain(_v1.clone(), [
      { xy: xy[c.midXY], len: boneLen(mid), zSign: c.midZ },
      { xy: xy[c.tipXY], len: boneLen(tip), zSign: c.tipZ },
    ], front);
    if (targets.length > 0 && aimBone(root, mid, targets[0], hips)) applied++;
    if (targets.length > 1 && tip && aimBone(mid, tip, targets[1], hips)) applied++;
  }

  let count = 0;
  for (const k of Object.keys(xy)) if (xy[k]) count++;

  /* 腿部校正：把「向两侧摊开的腿」拉回矢状面（大腿朝前下、小腿朝后），
     左右腿各归各位不再交叉；options.yaw（度）可整体旋转覆盖 */
  const yawRad = typeof opts.yaw === 'number'
    ? rotateHipsY(hips, THREE.MathUtils.degToRad(opts.yaw))
    : 0;
  const legsFixed = straightenLegsToSagittal(hips, bodyFrontAxis(hips));

  /* 接地：2D 数据没有根高度，跪/卧姿态需要整体下沉才不会悬空 */
  const groundShift = opts.ground === false ? 0 : groundPose(hips);

  return {
    ok: true, joints: count, is3D: false, applied, groundShift, legsFixed,
    yaw: +(yawRad * 180 / Math.PI).toFixed(1),
  };
}

/**
 * 腿部横向尺度 —— 单目 3D 估计的**纵向**基本准确，左右方向却常被压窄
 * （实测 MediaPipe 的髋宽只有骨架的 0.3~0.7 倍，横向压缩是各向异性的）。
 * 3D 通路只平移不缩放时，「骨架髋」与「关键点髋」就错位：踝明明与髋同宽，
 * 相对骨架髋却成了内收 —— 整条腿被拽到中线，视觉上就是「双脚并拢」。
 * 这里把**踝**相对髋中点的骨盆横轴分量按髋宽比放大回来（膝不动：
 * 膝一旦跟着放大，整条腿会外翻，方向角误差跟着涨）。
 * 只放大不缩小：squat / lunge 这种真实的宽站不能被压窄。
 * @returns {{scale:number, axis:THREE.Vector3|null, origin:THREE.Vector3|null}}
 */
const LATERAL_SCALE_MAX = 2.5;
function legLateralFrame(hips, kps, thr) {
  const out = { scale: 1, axis: null, origin: null };
  const lh = kps[OP.LHip];
  const rh = kps[OP.RHip];
  if (!kpValid(lh, thr) || !kpValid(rh, thr)) return out;
  const kpsHalf = Math.abs(lh.x - rh.x) / 2;
  if (!(kpsHalf > 1e-4)) return out;

  const lu = findBone(hips, 'LeftUpLeg');
  const ru = findBone(hips, 'RightUpLeg');
  if (!lu || !ru) return out;
  lu.getWorldPosition(_v1);
  ru.getWorldPosition(_v2);
  const axis = _v1.clone().sub(_v2);
  const skelHalf = axis.length() / 2;
  if (!(skelHalf > 1e-4)) return out;

  out.scale = THREE.MathUtils.clamp(skelHalf / kpsHalf, 1, LATERAL_SCALE_MAX);
  if (out.scale <= 1.0001) {
    out.scale = 1;
    return out;
  }
  out.axis = axis.normalize();
  lu.getWorldPosition(_v1);
  ru.getWorldPosition(_v2);
  out.origin = _v1.clone().add(_v2).multiplyScalar(0.5);
  return out;
}

/** 3D 关键点：目标即世界坐标，直接逐骨方向匹配 */
function importFrom3D(hips, kps, opts) {
  const thr = opts.confidenceThreshold;
  hips.updateMatrixWorld(true);
  hips.getWorldPosition(_v1);
  const hipsWorld = _v1.clone();

  /* 根锚定：估计器（MediaPipe / 多数 3D 模型）输出的世界点以**髋中心为原点**，
     而骨架的髋在场景里是站在地面上方 1m 处。直接当绝对坐标用，脊柱方向就变成
     「从髋指向地板」。这里把整份关键点平移，使关键点的髋与骨架的髋重合 ——
     3D 通路只消费关节**方向**，平移不改方向，尺度也不影响姿态。 */
  const anchor = kps[OP.MidHip];
  const rootOffset = new THREE.Vector3();
  if (kpValid(anchor, thr)) {
    rootOffset.set(anchor.x, opts.flipY ? -anchor.y : anchor.y, anchor.z || 0);
    rootOffset.sub(hipsWorld).negate();
  }

  const toVec = (idx) => {
    const kp = kps[idx];
    if (!kpValid(kp, thr)) return null;
    const v = new THREE.Vector3(kp.x, opts.flipY ? -kp.y : kp.y, kp.z || 0).add(rootOffset);
    /* 腿的横向分量按骨架髋宽归一（见 legLateralFrame） */
    if (lateral.origin && LEG_LATERAL.has(idx)) {
      const along = v.clone().sub(lateral.origin).dot(lateral.axis);
      v.addScaledVector(lateral.axis, along * (lateral.scale - 1));
    }
    return v;
  };

  const lateral = legLateralFrame(hips, kps, thr);
  const joints = {};
  for (const [name, idx] of [
    ['Nose', OP.Nose], ['Neck', OP.Neck],
    ['RElbow', OP.RElbow], ['RWrist', OP.RWrist],
    ['LElbow', OP.LElbow], ['LWrist', OP.LWrist],
    ['RKnee', OP.RKnee], ['RAnkle', OP.RAnkle],
    ['LKnee', OP.LKnee], ['LAnkle', OP.LAnkle],
  ]) {
    const v = toVec(idx);
    if (v) joints[name] = v;
  }
  if (!joints.LKnee && !joints.RKnee && !joints.Neck) {
    return { error: '3D 关键点不足' };
  }

  hips.updateMatrixWorld(true);

  const neckB = findBone(hips, 'Neck');
  if (joints.Neck && neckB) {
    hips.getWorldPosition(_v1);
    neckB.getWorldPosition(_v2);
    const bindDir = _v3.copy(_v2).sub(_v1).normalize();
    const tgtDir = _v4.copy(joints.Neck).sub(_v1).normalize();
    const totalRot = rotationBetween(bindDir, tgtDir);
    const spineBones = collectSpineBones(hips, neckB);
    const n = spineBones.length;
    if (n > 0 && totalRot.angleTo(_identQ) > 1e-4) {
      const perBone = new THREE.Quaternion().identity().slerp(totalRot, 1 / n);
      for (const sb of spineBones) applyWorldRotToLocal(sb, perBone);
      hips.updateMatrixWorld(true);
    }
  }

  const chains = [
    { root: 'LeftUpLeg', mid: 'LeftLeg', tip: 'LeftFoot', midT: 'LKnee', tipT: 'LAnkle' },
    { root: 'RightUpLeg', mid: 'RightLeg', tip: 'RightFoot', midT: 'RKnee', tipT: 'RAnkle' },
    { root: 'LeftArm', mid: 'LeftForeArm', tip: 'LeftHand', midT: 'LElbow', tipT: 'LWrist' },
    { root: 'RightArm', mid: 'RightForeArm', tip: 'RightHand', midT: 'RElbow', tipT: 'RWrist' },
  ];
  for (const c of chains) {
    const root = findBone(hips, c.root);
    const mid = findBone(hips, c.mid);
    const tip = findBone(hips, c.tip);
    if (!root || !mid) continue;
    if (joints[c.midT]) aimBone(root, mid, joints[c.midT], hips);
    if (joints[c.tipT] && tip) aimBone(mid, tip, joints[c.tipT], hips);
  }

  /* 单目 3D 估计同样会把「跪」估成「坐」（腿在水平面内摊开），
     所以 3D 分支也做腿部矢状面校正 + 接地，行为与 2D 一致 */
  const yawRad = typeof opts.yaw === 'number'
    ? rotateHipsY(hips, THREE.MathUtils.degToRad(opts.yaw))
    : 0;
  const legsFixed = straightenLegsToSagittal(hips, bodyFrontAxis(hips), joints);
  const groundShift = opts.ground === false ? 0 : groundPose(hips);

  let count = 0;
  for (const k of Object.keys(joints)) if (joints[k]) count++;
  return {
    ok: true, joints: count, is3D: true, groundShift, legsFixed,
    lateralScale: +lateral.scale.toFixed(2),
    yaw: +(yawRad * 180 / Math.PI).toFixed(1),
  };
}

// ════════════════════════════════════════════════════════════
// 导出：骨架 → OpenPose BODY_25 JSON
// ════════════════════════════════════════════════════════════

/**
 * 收集 BODY_25 关键点的世界坐标（索引与 OP 一致，缺失为 null）。
 * 导出 JSON 与绘制骨架图共用这一份映射，避免两处各写一遍。
 * @param {THREE.Bone} hips
 * @returns {Array<{x:number,y:number,z:number}|null>}
 */
export function collectBody25(hips) {
  hips.updateMatrixWorld(true);
  const pos = (shortName) => {
    const b = findBone(hips, shortName);
    if (!b) return null;
    b.getWorldPosition(_v1);
    return { x: _v1.x, y: _v1.y, z: _v1.z };
  };

  const hipsPos = pos('Hips');
  return [
    pos('Head') || pos('Neck'), // 0 Nose
    pos('Neck'),                // 1
    pos('RightShoulder') || pos('RightArm'), // 2
    pos('RightForeArm'),        // 3
    pos('RightHand'),           // 4
    pos('LeftShoulder') || pos('LeftArm'),   // 5
    pos('LeftForeArm'),         // 6
    pos('LeftHand'),            // 7
    hipsPos,                    // 8 MidHip
    pos('RightUpLeg'),          // 9
    pos('RightLeg'),            // 10
    pos('RightFoot'),           // 11
    pos('LeftUpLeg'),           // 12
    pos('LeftLeg'),             // 13
    pos('LeftFoot'),            // 14
    null, null, null, null,     // 15-18 眼/耳
    null, null, null, null, null, null, // 19-24 脚趾/脚跟
  ];
}

/**
 * 收集一只手 21 个关节的世界坐标（OpenPose 手序：0 腕，1-4 拇指，5-8 食指、
 * 9-12 中指、13-16 无名指、17-20 小指；每指 MCP / PIP / DIP / TIP）。
 *
 * 骨架没有指骨（程序化素体、部分 GLB）时返回 null —— 调用方据此不写 hand_keypoints。
 * @param {THREE.Bone} hips
 * @param {'Left'|'Right'} side
 * @returns {Array<{x:number,y:number,z:number}|null>|null}
 */
export function collectHand21(hips, side = 'Right') {
  hips.updateMatrixWorld(true);
  const pos = (shortName) => {
    const b = findBone(hips, shortName);
    if (!b) return null;
    b.getWorldPosition(_v1);
    return { x: _v1.x, y: _v1.y, z: _v1.z };
  };
  const wrist = pos(`${side}Hand`);
  if (!wrist) return null;
  const pts = [wrist];
  for (const finger of ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky']) {
    for (const n of [1, 2, 3, 4]) pts.push(pos(`${side}Hand${finger}${n}`));
  }
  return pts;
}

/**
 * @param {THREE.Bone} hips
 * @param {object} [options]  { include3D = true, hands = true }
 *   hands=true 时附加 hand_keypoints_2d / hand_keypoints_3d（序 Right → Left，字段 hand_order 自述）；
 *   骨架没有指骨就一对都不写 —— 空数组会让读端以为「手在原点」
 * @returns {string}
 */
export function exportOpenPosePose(hips, options = {}) {
  const include3D = options.include3D !== false;
  const withHands = options.hands !== false;
  const pts = collectBody25(hips);

  const s = 1.0;
  const flat2d = pts.map((p) => (p ? [p.x, p.y, s] : [0, 0, 0])).flat();
  const flat3d = pts.map((p) => (p ? [p.x, p.y, p.z, s] : [0, 0, 0, 0])).flat();

  const person = { pose_keypoints_2d: flat2d };
  if (include3D) person.pose_keypoints_3d = flat3d;
  if (withHands) {
    const sides = ['Right', 'Left'];
    const hands = sides.map((side) => collectHand21(hips, side));
    if (hands.some(Boolean)) {
      person.hand_keypoints_2d = hands.flatMap((h) => (h
        ? h.map((p) => (p ? [p.x, p.y, s] : [0, 0, 0])).flat()
        : new Array(21 * 3).fill(0)));
      if (include3D) {
        person.hand_keypoints_3d = hands.flatMap((h) => (h
          ? h.map((p) => (p ? [p.x, p.y, p.z, s] : [0, 0, 0, 0])).flat()
          : new Array(21 * 4).fill(0)));
      }
      person.hand_order = sides;
    }
  }

  return JSON.stringify({ version: 1, people: [person] }, null, 2);
}

