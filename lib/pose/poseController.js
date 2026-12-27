import * as THREE from 'three';
import {
  createTransformControls,
  onDragging,
  disposeTransformControls,
} from '../core/transformControlsCompat.js';
import { boneToJSON, applyBoneTree, findHipBone } from './serialization.js';
import {
  poseMerge,
  uniqueBoneKeys,
  rigFingerprint,
  bindFingerprint,
  maxPoseDelta,
  validateRigPayload,
  quatNorm,
  shortBoneName,
  scaleBoneOffsets,
} from './boneCodec.js';

import { buildRigSubject, normalizeVec3, parseSceneFile, rigSubjectsOf } from './sceneFile.js';
import { applyWorldDelta, solveCCD, IK_ROUTES } from './ik.js';
import { clampRecords, clampBone, summarizeClamp } from './jointLimits.js';
import { applyHandEulers, handParamsFromEulers, HAND_FINGERS, HAND_SIDES, FINGER_CHAINS, sidesOf, fingerBoneNames, hasFingerBones, relaxedHandBones } from './handPoses.js';
import { detectSelfIntersection, segSegDistance, summarizePenetration, planPenetrationPush, penetrationSeverity, PUSH_MARGIN_M, PUSH_MAX_ROUNDS, PENETRATION_WARN_M } from './selfIntersection.js';
import { visibleMeshPenetration, ARM_CHAIN_RE } from './bodyRadii.js';

/** 网格级「看得见」的穿模报警线（cm）：胶囊近似说没问题、网格却扎进去这么多，就要说出来 */
const MESH_WARN_CM = 2;


import { createHistory } from './history.js';
import { PRESETS } from './presets.js';
import { importOpenPosePose, exportOpenPosePose, groundPose, applyWorldRotToLocal } from './openpose.js';
import { isPoseableBone } from '../core/boneFilter.js';

const FK_SPHERE_NAME = '__FKHelperSphere__';

/* 指针离球心 ≤ 此像素才算「抓住关节球」（外圈留给 gizmo 环）。
   射线只打在小球表面上：手指 / 脚趾级别的手柄在屏幕上只有几个像素，纯射线拾取
   等于「必须正好点中红点」—— 拾取一律补屏幕容差，离球心这么远以内都算抓住。 */
const HANDLE_GRAB_PX = 26;
/** 点在身上（没压到关节球）时，最近关节在这么多像素内 → 这一拖当作拖那个关节；更远 = 拖整个人。
    脊柱链的相邻手柄在屏幕上只有 ~25px 间距，取 72 会把全身罩成「拖关节」，人物永远拖不动。 */
const BODY_JOINT_PX = 34;
/** 关节手柄颜色：默认绿（与 UI 主色同系），选中黄，拖拽中橙 */
const HANDLE_COLOR = 0x21d07a;
const HANDLE_COLOR_SELECTED = 0xffd23f;
const HANDLE_COLOR_DRAG = 0xff9f1c;
/** 手柄尺寸 = **世界尺寸**（随人体一起缩放的「显示比例」，posemy.art 的做法）：
      目标半径 = 该处身体表面半径 × HANDLE_BODY_FRAC（球贴在关节上，不罩住关节），
      再被 HANDLE_BONE_FRAC × 骨长 封顶 —— 躯干横截面半径 0.14~0.18m 而脊柱相邻骨只隔 ~7cm，
      不封顶就会糊成一坨绿饼。半径表来自 hips.userData.bodyRadii（角色加载 / 身材形变后实测）。
      上下限只兜「表外骨骼 + 身材形变拉爆」的极端；远视角另有屏幕下限兜底，不至于点不到。 */
const HANDLE_R_BASE_M = 0.09;
/** 半径表下限：只兜「表外骨骼 / 身材形变拉爆」的极端。旧值 0.045 会把瘦素体（woman / ch07 /
    bodyMPFB 的手臂·小臂·手·颈实测 0.037~0.041m）一律抬平 → 全身小骨一个尺寸，
    分级消失；可摆骨的实测半径最低 0.0376，所以下限收到 0.035。 */
const HANDLE_R_MIN_M = 0.035;
const HANDLE_R_MAX_M = 0.175;
/** 世界半径上限（米）：骨长封顶对长骨不设防 —— 股骨 0.4m / 肱骨 0.26m 的 0.3× = 0.12m / 0.078m，
 *   于是大腿根（实测 0.108m）、上胸（0.192m）、肩（0.117m）这三处直接吃身体粗细那一项，
 *   绿点长成 12~19cm 直径的球压在腹股沟和胸廓上，比躯干的一半还粗。
 *   这条只裁粗的那一头（探针 npm run handle:probe 逐骨读数）：膝 0.038 / 小臂 0.023 / 头 0.016
 *   这些本来就在上限以下，尺寸与分级一个不动；上限作用在显示缩放之前，人物 2× 时绿点照样 2×。 */
const HANDLE_R_WORLD_MAX_M = 0.042;
const HANDLE_BODY_FRAC = 0.55; // 手柄半径 = 该处身体半径 × 0.55
const HANDLE_BONE_FRAC = 0.3; // 手柄半径 ≤ 骨长 × 0.3（脊柱链不糊成饼）
const HANDLE_GEO_R_M = 0.018; // 球几何半径（米，× unitComp）
const HANDLE_SCREEN_MIN_M_PER_M = 0.012; // 远视角兜底：世界半径 ≥ 相机距离 × 0.012（只兜「半径表里没有的骨」）
/** 球几何局部缩放系数的安全边界（球是骨骼子级，骨自带缩放时 k 会超出旧 0.3~12 区间） */
const HANDLE_K_MIN = 0.05;
const HANDLE_K_MAX = 400;
/** 拖身体走位（与拖道具同一套手感）：屏幕死区 / 每像素弧度（同 propPick.js 的 Alt 转朝向）
    / 每像素缩放系数与边界 / 位移上限（米） */
const BODY_DRAG_SLOP_PX = 5;
const BODY_YAW_PER_PX = 0.012;
const BODY_SCALE_PER_PX = 0.005;
const BODY_SCALE_MIN = 0.25;
const BODY_SCALE_MAX = 4;
const BODY_MOVE_LIMIT_M = 12;
const UP_WORLD = new THREE.Vector3(0, 1, 0);
/** 骨短名：`mixamorig:Hips` / `mixamorigHips` → `Hips`（与 bodyRadii.js 同一口径） */
const BONE_SHORT_RE = /^mixamorig\d*[:._-]*/i;

// 旋转吸附步进
const SNAP_DEG = 15;

/** 解穿复用的临时向量（避免每轮分配） */
const _penTarget = new THREE.Vector3();
const _penHandPos = new THREE.Vector3();


// ════════════════════════════════════════════════════════════
// 「任意一副骨架」的导出 / 导入
//
// UI 只有一个「当前角色」控制器，而场景文件 v2 要一次导出场上全部素体
// （多人照片 = N 副骨架）。构造 PoseController 会往场景里挂关节球 / gizmo / 事件监听，
// 为导出第 2、3 副骨架去 new 控制器是灾难 —— 故核心逻辑放这里，类方法只是薄封装。
// ════════════════════════════════════════════════════════════

/** 四元数单位化 + 零值兜底：float32 取出的 q 常有 1e-16 级误差，不归一会污染指纹 */
export function normalizeQuaternion(q) {
  const [x, y, z, w] = q;
  const len = Math.sqrt(x * x + y * y + z * z + w * w);
  if (len < 1e-8) return [0, 0, 0, 1];
  return [x / len, y / len, z / len, w / len];
}

/**
 * 收集 hips 子树的骨骼 —— 顺序与 boneToJSON 绑定树**必须一致**（自己 → 仅 isBone 子节点）。
 * 不能用 hips.traverse()：骨骼下还挂着关节球 / 蒙皮网格等非骨骼子节点，
 * 顺序与绑定树错位 → 差值算到别的骨头上（控制器里的老注释，同样适用于脚本侧导出）。
 */
export function collectPoseBones(hips) {
  if (!hips) return [];
  const bones = [];
  const walk = (node) => {
    bones.push(node);
    node.children.filter((c) => c.isBone).forEach(walk);
  };
  walk(hips);
  return bones;
}

/** 姿态展平 → { bones, records }（q 单位化 + 零值兜底，保证指纹稳定） */
export function flattenPoseTree(hips) {
  const bones = collectPoseBones(hips);
  if (!bones.length) return { bones, records: [] };
  hips.updateMatrixWorld(true);
  const keys = uniqueBoneKeys(bones.map((b) => b.name));
  return {
    bones,
    records: bones.map((b, i) => ({ key: keys[i], p: b.position.toArray(), q: normalizeQuaternion(b.quaternion) })),
  };
}

/** 姿态展平 → { key, p, q } 记录数组 */
export const flattenPoseRecords = (hips) => flattenPoseTree(hips).records;

/**
 * 绑定姿态（boneToJSON 的树）→ 与 pose 同 key 序的记录。
 * 文件只带骨名/骨骼数（无绑定四元数）时按单位四元数兜底：
 * 此时差值退化成绝对值，导入仍可用，但要靠 rigMatch 警告告诉用户骨架对不上。
 * @param {object|null} data   boneToJSON 树，或 { rig:{boneCount,shortNames}, bones }
 * @param {Array} poseRecords  当前姿态记录（决定 key 顺序）
 */
export function flattenBindRecords(data, poseRecords) {
  const poseMap = new Map(poseRecords.map((r) => [r.key, r]));
  const out = [];
  const push = (key, p, q) => {
    const pose = poseMap.get(key);
    out.push({
      key,
      p: p ?? pose?.p ?? [0, 0, 0],
      q: q ? normalizeQuaternion(q) : pose?.q ?? [0, 0, 0, 1],
    });
  };
  /* 逐节点取**局部**变换（与 boneToJSON 树的遍历序一一对应，绝不合成父级 —— 差值语义是局部的） */
  if (data && typeof data === 'object' && (data.name || Array.isArray(data.children))) {
    const nodes = [];
    const walk = (node) => {
      nodes.push(node);
      (node.children ?? []).forEach(walk);
    };
    walk(data);
    const keys = uniqueBoneKeys(nodes.map((n) => String(n.name ?? '')));
    nodes.forEach((n, i) => {
      const p = Array.isArray(n.position) && n.position.length === 3 ? n.position.slice() : null;
      const q = Array.isArray(n.quaternion) && n.quaternion.length === 4 ? n.quaternion : null;
      push(keys[i], p, q);
    });
    if (out.length) return out;
  }
  /* 退化路径：文件只带骨名 / 骨骼数（没有绑定四元数）→ 用当前姿态的 p + 单位四元数兜底 */
  const metaRig = data?.rig ?? {};
  const names = Array.isArray(metaRig.shortNames) ? metaRig.shortNames : null;
  if (names?.length) {
    names.forEach((nm) => push(uniqueBoneKeys([nm])[0], null, null));
    return out;
  }
  if (Number.isFinite(metaRig.boneCount)) {
    poseRecords.slice(0, metaRig.boneCount).forEach((r) => push(r.key, null, null));
    return out;
  }
  return poseRecords.map((r) => ({ key: r.key, p: r.p.slice(), q: r.q.slice() }));
}

/**
 * 把展平记录（{ key, p, q }）写回骨骼树 —— 按**短名**找骨头，绝不按数组下标写。
 *
 * poseMerge 出来的记录顺序跟着「绑定姿态」的 key 序，场上的骨骼序是「当前姿态」的序，
 * 两者跨素体迁移时并不相同：按下标写会把 A 骨的角度写到 B 骨上（姿态全歪），
 * 而 applyBoneTree 要的是 boneToJSON 那棵嵌套树（{position,quaternion,children}），
 * 传记录数组进去直接崩在 fromArray(undefined)。
 */
export function applyPoseRecords(bones, records) {
  const keys = uniqueBoneKeys(bones.map((b) => b.name));
  const boneByKey = new Map();
  keys.forEach((k, i) => {
    if (!boneByKey.has(k)) boneByKey.set(k, bones[i]);
  });
  const missing = [];
  let applied = 0;
  for (const rec of records ?? []) {
    const bone = boneByKey.get(rec.key);
    if (!bone) {
      missing.push(rec.key);
      continue;
    }
    if (Array.isArray(rec.p) && rec.p.length === 3) bone.position.fromArray(rec.p);
    if (Array.isArray(rec.q) && rec.q.length === 4) bone.quaternion.fromArray(quatNorm(rec.q));
    applied += 1;
  }
  return { applied, missing };
}

/**
 * 导出一副骨架 → 场景文件 v2 的 rig 主体。**任意** hips 都能导，不需要控制器。
 * @param {object} o { hips, bindPose, rig, meta, root, derived, absolute }
 */

export function exportRigSubject({ hips, bindPose = null, rig = null, meta = {}, root = null, derived = null, absolute = false } = {}) {
  const pose = flattenPoseRecords(hips);
  const bind = flattenBindRecords(bindPose, pose);
  return buildRigSubject({
    bind,
    pose,
    rig: rig ?? {},
    meta,
    root: root
      ? {
          position: normalizeVec3(root.position),
          rotationY: root.rotationY ?? 0,
          groundShift: root.groundShift ?? 0,
        }
      : null,
    derived,
    absolute,
  });
}

/**
 * 把一个 rig 主体灌进**任意**一副骨架：骨架指纹校验 → poseMerge 叠加 → round-trip 自检 → 接地。
 *
 * 与控制器.applySubject 同一套规矩（自检不干净就如实报，绝不假装成功），
 * 差别只有两处：① 不依赖 this —— 场上第 2、3 副骨架也能套；② 不搬 holder（走位归调用方管）。
 * @param {object} o { hips, bindPose, subject, ground, strict, unitComp }
 * @returns {{ ok, applied, missing, rigMatch, bindMatch, selfCheck, errors, warnings, groundShift }}
 */
export function importRigSubject({ hips, bindPose = null, subject = null, ground = true, strict = false, unitComp = null } = {}) {
  const errors = [];
  const warnings = [];
  const result = (ok, extra) => ({
    ok,
    applied: 0,
    missing: [],
    rigMatch: null,
    bindMatch: null,
    selfCheck: null,
    errors,
    warnings,
    groundShift: 0,
    offsetScale: 1,
    ...extra,
  });
  const hip = findHipBone(hips);
  if (!hip) return result(false, { errors: [...errors, '骨架不可用：找不到 Hips 骨骼'] });
  if (!subject || subject.kind !== 'rig') return result(false, { errors: [...errors, 'rig 主体缺失'] });

  const payload = validateRigPayload({ bones: subject.bones, rig: subject.rig });
  errors.push(...payload.errors);
  warnings.push(...payload.warnings);
  if (errors.length) return result(false);

  const pose = flattenPoseRecords(hips);
  const bind = flattenBindRecords(bindPose ?? subject, pose);
  /* 指纹只比 key 序列：数值精度与绑定姿态差异都交给 bindMatch 单独说明 */
  const rigMatch = subject.rig?.rigFingerprint ? rigFingerprint(pose) === subject.rig.rigFingerprint : null;
  const bindMatch = subject.rig?.bindFingerprint ? bindFingerprint(bind) === subject.rig.bindFingerprint : null;
  if (rigMatch === false) {
    /* strict：骨架结构对不上就整副拒绝（批量生成脚本用），否则按短名交集迁移并说清楚 */
    if (strict) {
      return result(false, {
        rigMatch: false,
        bindMatch,
        errors: [...errors, `骨架结构指纹不匹配：文件 ${subject.rig.rigFingerprint} → 当前 ${rigFingerprint(pose)}`],
      });
    }
    warnings.push('骨架指纹不同：跨素体迁移，按短名交集套用');
  }
  else if (rigMatch === null) warnings.push('文件无骨架指纹：按短名交集匹配');
  if (bindMatch === false) warnings.push('绑定姿态与导出时不同：素体资源换过，相对角度语义已变');

  /* ── 位移换单位（跨单位基座的生死线）──
     文件里的 p 在**源骨架自己的局部单位**里：Mixamo GLB 根缩放 0.01（unitComp 100 → p 是厘米），
     SMPL / MPFB 通路的米制素体根缩放 1（unitComp 1 → p 是米）。原样写 = 髋骨落 33.95 米，
     场上看不见人、预览被机位框成黑。目标单位优先用调用方给的（= 该素体加载时算好的 unitComp），
     没给就从当前骨架的世界缩放现算 —— 含显示缩放，物理位移自洽。
     源单位只认文件里写下的 rig.unitComp：没写就按原样套，旧文件不许被凭空换算 100 倍。 */
  const liveUnitComp = Number.isFinite(unitComp) && unitComp > 0
    ? unitComp
    : 1 / (hips.getWorldScale(new THREE.Vector3()).x || 1);
  const fileUnitComp = Number.isFinite(subject.rig?.unitComp) && subject.rig.unitComp > 0 ? subject.rig.unitComp : null;
  let bones = subject.bones ?? {};
  let offsetScale = 1;
  if (fileUnitComp) {
    const factor = liveUnitComp / fileUnitComp;
    if (Math.abs(factor - 1) > 1e-9) {
      bones = scaleBoneOffsets(bones, factor);
      offsetScale = factor;
      warnings.push(`基座位移单位换算 ×${Number(factor.toFixed(6))}（文件 unitComp ${fileUnitComp} → 当前基座 ${Number(liveUnitComp.toFixed(6))}）`);
    }
  } else {
    warnings.push('文件无 rig.unitComp 记录：位移按文件原单位套用');
  }

  const { records, missing } = poseMerge(bind, bones);
  /* 按短名写回（记录是扁平 key 序，不是 boneToJSON 树 —— 别拿 applyBoneTree 灌它） */
  const applied = applyPoseRecords(collectPoseBones(hips), records);
  if (applied.missing.length) warnings.push(`骨架里没有这些骨骼，已跳过：${applied.missing.join(', ')}`);
  hips.updateMatrixWorld(true);

  const pose2 = flattenPoseRecords(hips);
  const selfCheck = maxPoseDelta(records, pose2);
  if (selfCheck.angle > 1e-5) warnings.push(`套完自检不干净：最大角度偏差 ${selfCheck.angle.toFixed(6)} 弧度`);

  let groundShift = 0;
  if (ground) {
    groundShift = groundPose(hip);
    hips.updateMatrixWorld(true);
  }
  return result(true, {
    applied: Object.keys(subject.bones ?? {}).length,
    missing,
    rigMatch,
    bindMatch,
    selfCheck,
    groundShift,
    offsetScale,
  });
}

/**
 * FK / IK 姿势控制器。
 *
 * 对应 ArtCraft 的 engine/KinHelpers/FKHelper.ts，
 * 并在其基础上补齐了末端 CCD IK 拖拽、撤销重做、预设等能力。
 */
export class PoseController {
  constructor({
    scene,
    camera,
    renderer,
    orbit,
    hips,
    root = null,
    unitComp = 1,
    onModeChange = null,
    /* 拖拽姿势结束（FK/IK/测试 simDrag）：上层可在此自动记录关键帧（AutoKey） */
    onPoseEdited = null,
    /* 姿态体检出问题的统一警告通道：关节越界 / 自身穿模（只报不解，UI 出 toast） */
    /* 姿势写完之后（预设 / 场景套用 / 拖拽 / 撤销重做）：上层重算「道具握在手里」的握点、净空与手势 */
    onPoseApplied = null,
    onPoseWarning = null,
    onPoseClamped = null,
    /* 点击到「其他角色」时回调：由上层切换活动实例 */
    onPickOther = null,
    onActivateOther = null,
    /* 初始绑定姿态：切走再切回来时，「重置」仍回到 T-Pose */
    bindPose = null,
    /* 人物位移目标（角色 holder）：平移 gizmo 拖它来实现走位 */
    moveTarget = null,
    /* 场景文件导出时写进 rig 段的素体身份：{ characterKey, shape } */
    fileContext = null,
    /* 这一帧的 pointerdown 是不是归道具 / 场景 gizmo。道具的射线拾取在容器捕获阶段
       比 window 捕获更晚，必须反过来问它「这个点你有没有命中」。不传 = 人物优先。 */
    canBodyDrag = null,
    /* 拖完整个人（走位 / 转朝向 / 缩放）的回调：写回实例、接地位移 */
    onBodyMoved = null,
  }) {
    this.scene = scene;
    this.camera = camera;
    this.renderer = renderer;
    this.orbit = orbit;
    this.hips = hips;
    /* 角色根节点：用于收集「点击人像进入姿势模式」的可拾取网格 */
    this.root = root || hips;
    /* 模式切换回调：点击人像进入姿势模式时，UI 需要同步按钮 / 状态胶囊 */
    this.onModeChange = onModeChange;
    this.onPoseEdited = onPoseEdited;
    this.onPoseApplied = onPoseApplied;
    this.onPickOther = onPickOther;
    this.onActivateOther = onActivateOther;
    /* 人物位移 gizmo：拖动 holder 平移整个角色 */
    this.moveTarget = moveTarget;
    this.fileContext = fileContext;
    /* 最近一次接地位移：写进 rig 主体的 root.groundShift，方便复算 */
    this.lastGroundShift = 0;

    /* ── 关节手柄大小 / 拖身体走位状态 ── */
    /** 身体表面半径表（米，骨短名 → 半径），随骨架一起挂在 hips.userData.bodyRadii */
    this.bodyRadii = hips?.userData?.bodyRadii ?? null;
    /** 道具优先门：问 main.js 这一帧该不该让位给道具 / gizmo */
    this.canBodyDrag = canBodyDrag;
    this.onBodyMoved = onBodyMoved;
    /** 按住了身体、还没决定拖什么：越过死区才兑现（拖关节 / 拖整个人），没越过就是普通点击 */
    this.pending = { active: false, x0: 0, y0: 0, point: new THREE.Vector3(), sphere: null };
    /** 拖完整个人的状态：走位平面 / 抓取点偏移 / 起始位置与朝向 / 起始缩放 / 屏幕位移 */
    this.bodyDrag = {
      active: false,
      mode: 'xz',
      plane: new THREE.Plane(),
      grab: new THREE.Vector3(),
      offset: new THREE.Vector3(),
      start: new THREE.Vector3(),
      pos: new THREE.Vector3(),
      yaw0: 0,
      scale0: 1,
      x0: 0,
      y0: 0,
      moved: 0,
    };
    this._bdHit = new THREE.Vector3();
    this._bdPos = new THREE.Vector3();
    /* 走位地板（Y 下限）：纯色档 = 0（脚不陷棚地面）；HDRI 全景档由上层放开
       （全景地板深度随图而定，见 setMoveFloorY），拖绿箭头才不会被顶死在半空 */
    this.moveFloorY = 0;
    this._moveStart = new THREE.Vector3();
    this._holderStart = new THREE.Vector3();
    /* 关节球挂在骨骼下，半径会连乘骨骼世界缩放；外部 GLB 素体根缩放 0.01，
       不换算的话关节球世界半径只有 0.18mm，射线拾取必然失效 */
    this.unitComp = unitComp > 0 ? unitComp : 1;

    this.poseMode = false;
    this.selectedSphere = null;
    this.hoveredSphere = null;
    this.ignoreNextClick = false;
    this.downPos = null;

    this.raycaster = new THREE.Raycaster();
    this.handleSpheres = [];

    // —— 复用向量 ——
    this._worldPos = new THREE.Vector3();
    this._pickPos = new THREE.Vector3();
    this._v1 = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._v3 = new THREE.Vector3();
    this._q1 = new THREE.Quaternion();
    this._q2 = new THREE.Quaternion();
    this._q3 = new THREE.Quaternion();
    this._target = new THREE.Vector3();

    // —— 拖拽状态 ——
    this.drag = {
      active: false,
      bone: null, // 被拖骨骼
      mode: 'fk', // 'fk' = 轨迹球自转, 'ik' = CCD IK
      chain: [], // IK 链（根 → 末端）
      effector: null, // IK 末端骨骼
      plane: new THREE.Plane(),
      offset: new THREE.Vector3(),
      last: { x: 0, y: 0 },
      moved: false, // 是否真的动过（决定要不要记撤销点）
      startPose: '',
    };

    this.snapEnabled = false;
    this.history = createHistory(() => this.capturePose());
    this.bindPose = bindPose || boneToJSON(hips);
    this._stampBindQuats(); // IK / 拖拽的解剖限幅基线（相对绑定姿态）

    this._buildHandles();
    this._collectPickables();
    this._buildTransformControls();
    this._buildMoveGizmo();
    this._bindEvents();
    this.setHandlesVisible(false);
  }

  /** 给每个可摆骨骼挂一个红色小球：射线拾取手柄 + 视觉提示 */
  _buildHandles() {
    const geo = new THREE.SphereGeometry(0.018 * this.unitComp, 16, 16);
    this.handleGeo = geo;
    this.hips.traverse((b) => {
      if (!b.isBone || !this.isPoseable(b.name)) return;
      const mat = new THREE.MeshBasicMaterial({
        color: HANDLE_COLOR,
        depthTest: false,
        transparent: true,
        opacity: 1,
      });
      const sphere = new THREE.Mesh(geo, mat);
      sphere.name = FK_SPHERE_NAME;
      sphere.renderOrder = 999;
      sphere.userData.sizeK = this._handleSizeK(b); // 身体粗细比例（调试 / 比例判定口径）
      sphere.userData.worldR = this._handleWorldR(b); // 目标世界半径（米）—— 随人体一起缩放
      sphere.userData.bone = b; // 半径表刷新（setBodyRadii）与调试口径都要认得这根骨
      sphere.userData.boneName = b.name;
      b.add(sphere); // 挂在骨骼上 → 随骨骼世界坐标定位（与 ArtCraft 一致）
      /* 骨骼子球的 matrixWorld 要等到第一次 render 才刷新；拾取（射线）发生在
         同一 tick 时会用到单位矩阵 → 关节球变成 1.8m 巨球，命中判定全错 */
      sphere.updateMatrixWorld(true);
      this.handleSpheres.push(sphere);
    });
    this.updateHandleScale();
  }

  /** 该骨在半径表里的表面半径（米）；表里没有 / 值为 0 → 0 */
  _bodyRadiusOf(bone) {
    const radii = this.bodyRadii;
    if (!radii || !bone) return 0;
    const short = bone.name.replace(BONE_SHORT_RE, '');
    const r = radii[short] ?? radii[bone.name];
    if (r > 0) return r;
    /* 表里没有这根骨（soldier 的 Neck 实测如此：网格上没有一个顶点权重 ≥0.25 挂在它身上，
       bodyRadii 的采样门槛收不到样本）：继承父骨的表面半径 —— 关节球本来就落在父骨体内，
       父骨粗细就是这处的真实比例；骨长封顶照常生效（Neck 骨长 0.1439 → 0.3× = 0.0432m），
       不会因此吹成大球。比「基准 0.0495m」更贴身体。 */
    const parent = bone.parent;
    if (parent?.isBone) {
      const ps = parent.name.replace(BONE_SHORT_RE, '');
      const pr = radii[ps] ?? radii[parent.name];
      if (pr > 0) return pr;
    }
    return 0;
  }

  /** 该骨手柄的「身体粗细系数」= 该处表面半径 ÷ 基准（没有半径表时退回 1 = 基准大小）。
      只用来表征比例；真正的世界尺寸见 _handleWorldR。 */
  _handleSizeK(bone) {
    const r = this._bodyRadiusOf(bone);
    if (!r) return 1;
    return Math.min(Math.max(r, HANDLE_R_MIN_M), HANDLE_R_MAX_M) / HANDLE_R_BASE_M;
  }

  /** 该骨手柄的目标**世界半径**（米）：身体粗细 × 贴关节系数，骨长封顶，最后过世界半径上限。
      骨长 = 到子骨的距离（没有子骨就用「父骨 → 本骨」那一段），兜底 0.12m。 */
  _handleWorldR(bone) {
    const r = this._bodyRadiusOf(bone);
    if (!r) return Math.min(HANDLE_R_BASE_M * HANDLE_BODY_FRAC, HANDLE_R_WORLD_MAX_M); // 无半径表 → 基准大小
    const len = this._boneChainLen(bone);
    return Math.min(
      HANDLE_BODY_FRAC * Math.min(Math.max(r, HANDLE_R_MIN_M), HANDLE_R_MAX_M),
      HANDLE_BONE_FRAC * len,
      HANDLE_R_WORLD_MAX_M,
    );
  }

  /** 骨骼链上的一节长度，**换算成米**（骨骼局部位置用的是 Rig 自己的单位，cm Rig 上 10 = 10cm）：
      本骨到子骨 / 父骨到本骨，取大的那个；兜底 0.12m。 */
  _boneChainLen(bone) {
    let len = 0;
    for (const c of bone.children) {
      if (c.isBone) len = Math.max(len, c.position.length()); // 子骨位置在本骨局部系里
    }
    if (bone.parent && bone.parent.isBone) len = Math.max(len, bone.position.length());
    const meters = len / (this.unitComp || 1);
    return meters > 0.01 ? meters : 0.12;
  }

  /** 换素体 / 换体型后刷新手柄大小：半径表由上层重算好塞回来（体型 morph 只改网格顶点，
      骨骼不变，靠顶点重算的半径表才知道这具身体各处有多粗） */
  setBodyRadii(radii) {
    this.bodyRadii = radii ?? null;
    for (const s of this.handleSpheres) {
      s.userData.sizeK = this._handleSizeK(s.userData.bone);
      s.userData.worldR = this._handleWorldR(s.userData.bone);
    }
    this.updateHandleScale();
  }

  /**
   * 收集可点击的黏土网格：非姿势模式下点击人像直接进入姿势模式。
   * 排除关节球（__FKHelperSphere__）、轮廓壳（__outline__）与隐藏网格。
   */
  _collectPickables() {
    this.pickables = [];
    this.root.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      if (o.name === FK_SPHERE_NAME) return;
      if (o.material?.name === '__outline__') return;
      this.pickables.push(o);
    });
  }

  /** TransformControls：local 空间 + rotate 模式（与 ArtCraft FKHelper 完全一致） */
  _buildTransformControls() {
    const { controls: tc, helper } = createTransformControls({
      camera: this.camera,
      domElement: this.renderer.domElement,
      scene: this.scene,
    });
    tc.setSpace('local');
    tc.setMode('rotate');
    tc.setSize(0.5);
    helper.visible = false;
    this.tc = tc;
    /* r169+ 场景图节点是 helper，显隐与增删都作用在它身上 */
    this.tcHelper = helper;

    this._unsubscribeTcDragging = onDragging(tc, {
      onStart: () => {
        this.orbit.enabled = false;
        this.history.pushUndo(); // 拖拽开始 → 记录撤销点
      },
      onEnd: () => {
        this.orbit.enabled = true;
        this.ignoreNextClick = true; // 拖完 gizmo 后吞掉合成 click
      },
    });
  }

  /**
   * 人物位移 gizmo（红 X / 绿 Y / 蓝 Z 箭头）。
   * 挂在一个跟随髋骨的代理对象上：拖动时把世界位移同步到角色 holder，
   * 于是关节球 / 轮廓 / 模型整体一起走位，而不是只动髋骨。
   */
  _buildMoveGizmo() {
    if (!this.moveTarget) return;

    this.moveProxy = new THREE.Object3D();
    this.moveProxy.name = '__moveProxy__';
    this.scene.add(this.moveProxy);

    const { controls: mg, helper } = createTransformControls({
      camera: this.camera,
      domElement: this.renderer.domElement,
      scene: this.scene,
    });
    mg.setMode('translate');
    mg.setSpace('world');
    mg.setSize(1.15);
    mg.attach(this.moveProxy); // 先 attach 建立绑定
    mg.detach(); // 初始收起：卸载网格后箭头不可见也不可拾取（不会抢髋部点击）
    helper.visible = false;
    this.moveGizmo = mg;
    this.moveGizmoHelper = helper;
    this.moveGizmoShown = false;

    this._unsubscribeMoveDragging = onDragging(mg, {
      onStart: () => {
        this.orbit.enabled = false;
        /* 每次开始拖动：箭头对齐髋骨，记录起点；走位过程中收起绿点 */
        this.syncMoveProxy();
        this._moveStart.copy(this.moveProxy.position);
        this._holderStart.copy(this.moveTarget.position);
        this.setHandlesVisible(false);
      },
      onEnd: () => {
        this.orbit.enabled = true;
        this.ignoreNextClick = true; // 拖完箭头吞掉合成 click
        this.setHandlesVisible(this.poseMode); // 走位结束铺回绿点
      },
    });

    this._onMoveChange = () => {
      if (this.moveGizmo.dragging) this.applyMoveDelta(); // 只在拖动中生效
    };
    mg.addEventListener('objectChange', this._onMoveChange);
  }

  /** 把位移 gizmo 对齐到髋骨当前位置（进入姿势模式 / 开始拖动时调用） */
  syncMoveProxy() {
    if (!this.moveProxy) return;
    this.hips.getWorldPosition(this.moveProxy.position);
    this.moveProxy.quaternion.identity();
  }

  /**
   * 位移箭头显隐。
   * 默认隐藏：进入姿势模式只有一圈关节球，不再额外堆一副走位箭头；
   * 姿势模式下「再点一次人像」（含双击）才显示，点关节球开始摆姿势时自动收起。
   * 隐藏走 detach：TransformControls 的轴拾取不看 visible，
   * 只置 visible=false 的话箭头虽然看不见，仍会在髋部一片区域内抢点击。
   */
  showMoveGizmo(on = true) {
    if (!this.moveGizmo || !this.moveProxy) return;
    this.moveGizmoShown = !!on;
    if (on && this.poseMode) {
      this.syncMoveProxy(); // 显示时重新对齐髋骨
      this.moveGizmo.attach(this.moveProxy); // attach 内部置 visible = true
      this.moveGizmoHelper.visible = true;
    } else {
      this.moveGizmo.detach(); // visible = false + 卸载箭杆网格
      this.moveGizmoHelper.visible = false;
    }
  }

  /**
   * 把箭头位移应用到角色容器。
   * 钳制 Y ≥ moveFloorY（纯色档脚不陷进棚地面；HDRI 档地板由上层放开）；
   * 夹紧后让箭头跟回实际生效的位置，避免箭头与角色脱节。
   */
  applyMoveDelta() {
    if (!this.moveTarget || !this.moveProxy) return;
    const delta = this._v1.copy(this.moveProxy.position).sub(this._moveStart);
    const next = this._v2.copy(this._holderStart).add(delta);
    if (next.y < this.moveFloorY) next.y = this.moveFloorY;
    this.moveTarget.position.copy(next);

    const applied = this._v3.copy(this.moveTarget.position).sub(this._holderStart);
    this.moveProxy.position.copy(this._moveStart).add(applied);
  }

  /** 测试钩子：模拟拖动位移箭头（世界位移 dx/dy/dz）→ 角色走位 */
  simMoveDrag(dx = 0, dy = 0, dz = 0) {
    if (!this.moveGizmo || !this.moveTarget) return { ok: false };
    this.syncMoveProxy();
    this._moveStart.copy(this.moveProxy.position);
    this._holderStart.copy(this.moveTarget.position);
    this.moveProxy.position.x += dx;
    this.moveProxy.position.y += dy;
    this.moveProxy.position.z += dz;
    this.applyMoveDelta();
    return { ok: true, pos: this.moveTarget.position.toArray() };
  }

  /**
   * 走位地板（Y 下限）。
   * 纯色档传 0：脚不陷棚地面；HDRI 全景档传负值（如 -1.6）：
   * 全景「地板」只是环境球上的像素，深度随图而定，放开下限让用户把素人
   * 拖到画面里的落脚处（配合 HDRI 影子承接板贴影落地）。
   * @param {number} y
   */
  setMoveFloorY(y = 0) {
    this.moveFloorY = Number.isFinite(y) ? y : 0;
  }

  // ════════════════════════════════════════════════════════════
  // 拖身体 = 拖整件「道具」（人物走位 / 转朝向 / 缩放）
  // ════════════════════════════════════════════════════════════
  /** 指针事件 → 身体表面上的抓取点（世界坐标，米）。没点在身上返回 null。
      蒙皮网格的射线不可信（包围盒被贴图撑大 / 射线按绑定姿态的三角形算，
      穿着衣服扎进骨盆看不见，见 bodyRadii.js 的口径说明）→ 首选「真实体表胶囊」：
      与穿模检测同一套几何（骨段 + 量到的表面半径 + 皮肤余量），随当前姿态现算。 */
  pickBodyPoint(e) {
    this.raycaster.setFromCamera(this.ndcOf(e), this.camera);
    const cap = this._pickCapsulePoint();
    if (cap) return cap;
    if (!this.pickables?.length) return null;
    const hits = this.raycaster.intersectObjects(this.pickables, false);
    return hits.length ? hits[0].point.clone() : null;
  }

  /** 射线 ∩ 体表胶囊：取沿射线最近的那根胶囊命中点。press 一次一次算，不进逐帧。 */
  _pickCapsulePoint() {
    let capsules;
    try {
      this.hips.updateMatrixWorld(true);
      capsules = detectSelfIntersection(this.hips)?.capsules;
    } catch {
      return null;
    }
    if (!capsules?.length) return null;
    const ray = this.raycaster.ray;
    const o = [ray.origin.x, ray.origin.y, ray.origin.z];
    const L = 60; // 射线取成 60m 长的线段来比
    const q = [o[0] + ray.direction.x * L, o[1] + ray.direction.y * L, o[2] + ray.direction.z * L];
    let best = null;
    let bestT = Infinity;
    for (const c of capsules) {
      const near = segSegDistance(o, q, c.a, c.b);
      if (!(near.dist <= (c.r ?? 0))) continue;
      const t = near.s * L; // 沿射线走到命中点的距离
      if (t < bestT) {
        bestT = t;
        best = new THREE.Vector3(near.c1[0], near.c1[1], near.c1[2]);
      }
    }
    return best;
  }

  /**
   * 这一笔 pointerdown 落在哪：拖哪个关节（含屏幕容差，不必正好点中红点）/ 拖整整个人 / 没点到。
   */
  pickBodyTarget(e) {
    const point = this.pickBodyPoint(e);
    const hit = this.poseMode ? this.pickHandle(e) : null;
    if (hit && hit.dist <= HANDLE_GRAB_PX) return { kind: 'joint', sphere: hit.sphere, dist: hit.dist, point };
    if (!point) return null;
    if (this.poseMode && hit && hit.dist <= BODY_JOINT_PX) return { kind: 'joint', sphere: hit.sphere, dist: hit.dist, point };
    return { kind: 'body', sphere: null, dist: hit ? hit.dist : Infinity, point };
  }

  /**
   * 按住身体先进「待定」：越过死区才兑现成拖关节 / 拖整个人。
   * 没越过就是一次普通点击（选中人像 / 再点一次显示走位箭头 / 进入姿势模式）—— 与旧行为一致。
   */
  beginPendingDrag(e, target) {
    this.pending.active = true;
    this.pending.x0 = e.clientX;
    this.pending.y0 = e.clientY;
    this.pending.sphere = target?.sphere ?? null;
    if (target?.point) this.pending.point.copy(target.point);
    /* 姿势落地：挂着手上的道具照新骨骼位置重算握点 / 净空，手指照握姿重新合上 */
    this.onPoseApplied?.();
    return true;
  }

  cancelPendingDrag() {
    if (!this.pending.active) return false;
    this.pending.active = false;
    this.pending.sphere = null;
    return true;
  }

  /** 越过死区 → 兑现这一拖：优先兑现成拖那个关节，否则拖完整整个人 */
  resolvePendingDrag(e) {
    if (!this.pending.active) return false;
    const sphere = this.pending.sphere;
    const point = this.pending.point.clone();
    this.pending.active = false;
    this.pending.sphere = null;
    if (sphere && this.beginDrag(e, sphere)) {
      this.downPos = { x: e.clientX, y: e.clientY };
      return true;
    }
    return this.beginBodyDrag(e, point);
  }

  /** 开始拖完整整个人（与 propPick.beginDrag 同一套手感：Shift 高度 / Alt 朝向 / Ctrl 缩放） */
  beginBodyDrag(e, point) {
    if (!this.moveTarget) return false;
    const b = this.bodyDrag;
    b.active = true;
    b.x0 = e.clientX;
    b.y0 = e.clientY;
    b.moved = 0;
    b.start.copy(this.moveTarget.position);
    b.pos.copy(this.moveTarget.position);
    b.yaw0 = this.moveTarget.rotation.y;
    b.scale0 = this.moveTarget.scale.x || 1;
    b.mode = e.altKey ? 'yaw' : (e.ctrlKey || e.metaKey) ? 'scale' : e.shiftKey ? 'free' : 'xz';
    if (b.mode === 'free') {
      // 过抓取点、朝向相机的平面 → 人物贴着屏幕拖，不会拖进/拖出屏幕
      this.camera.getWorldDirection(this._bdHit);
      b.plane.setFromNormalAndCoplanarPoint(this._bdHit, point);
    } else if (b.mode === 'xz') {
      b.plane.setFromNormalAndCoplanarPoint(UP_WORLD, point);
    }
    b.offset.copy(this.moveTarget.position).sub(point);
    this.orbit.enabled = false; // 拖人时不转视角
    /* 移动过程中不铺绿点（参照 posemy.art：拖人时只留人物本身，姿态手柄让位） */
    this.setHandlesVisible(false);
    this.renderer.domElement.style.cursor = 'grabbing';
    return true;
  }

  /** 拖身体更新：走位 / 转朝向 / 缩放（与 propPick.applyDrag 同一套键位） */
  /** 高 Hz pointermove（125–1000Hz）逐事件消费是白烧（道具拖拽同口径合帧）：
   *  只记最后一个坐标、每帧消费一次；松手前 flushDragMove 补残留。
   *  updateDrag / updateBodyDrag 只读 clientX/Y，合成事件安全。 */
  queueDragMove(e) {
    this._dragMoveLast = { clientX: e.clientX, clientY: e.clientY };
    if (this._dragMoveRaf) return;
    this._dragMoveRaf = requestAnimationFrame(() => {
      this._dragMoveRaf = 0;
      this.flushDragMove();
    });
  }

  flushDragMove() {
    if (!this._dragMoveLast) return;
    const ev = this._dragMoveLast;
    this._dragMoveLast = null;
    if (this.drag.active) this.updateDrag(ev);
    else if (this.bodyDrag.active) this.updateBodyDrag(ev);
  }

  updateBodyDrag(e) {
    const b = this.bodyDrag;
    if (!b.active || !this.moveTarget) return null;
    b.moved = Math.max(b.moved, Math.hypot(e.clientX - b.x0, e.clientY - b.y0));
    if (b.moved <= BODY_DRAG_SLOP_PX) return null; // 死区内 = 还没有拖的意图
    const t = this.moveTarget;
    if (b.mode === 'yaw') {
      t.rotation.y = b.yaw0 + (e.clientX - b.x0) * BODY_YAW_PER_PX;
    } else if (b.mode === 'scale') {
      // 向上拖变大、向下拖变小（指数式：往回拖能精确回到原大小）
      const k = Math.min(
        Math.max(b.scale0 * Math.exp(-(e.clientY - b.y0) * BODY_SCALE_PER_PX), BODY_SCALE_MIN),
        BODY_SCALE_MAX,
      );
      t.scale.setScalar(k);
    } else {
      this.raycaster.setFromCamera(this.ndcOf(e), this.camera);
      if (!this.raycaster.ray.intersectPlane(b.plane, this._bdHit)) return null;
      this._bdPos.copy(this._bdHit).add(b.offset);
      /* 落地平面：与人物位移 gizmo 完全同一套规则（影棚钉在水平面 / HDRI 地面 + 接地余量） */
      let yFloor = this.moveFloorY;
      if (yFloor === null) {
        yFloor = 0;
      } else {
        if (this.groundOffset) yFloor += this.groundOffset;
        if (this.moveClearance) yFloor += this.moveClearance;
        if (this.groundMode === 'hdri') yFloor = Math.max(yFloor, -0.2);
      }
      /* 水平位移上限（相对按下那一刻）：拖出场景边界的常见误操作夹住 */
      let dx = this._bdPos.x - b.start.x;
      let dz = this._bdPos.z - b.start.z;
      const span = Math.hypot(dx, dz);
      if (span > BODY_MOVE_LIMIT_M) {
        const s = BODY_MOVE_LIMIT_M / span;
        dx *= s;
        dz *= s;
      }
      t.position.set(b.start.x + dx, Math.max(this._bdPos.y, yFloor), b.start.z + dz);
      this.lastGroundShift = Math.max(-5, Math.min(5, b.start.y - yFloor));
    }
    b.pos.copy(t.position);
    const info = this._bodyInfo(b.mode);
    this.onBodyMove?.(info);
    if (this.moveGizmoShown) this.syncMoveProxy();
    return info;
  }

  /** 拖身体结束：真拖过才记撤销 / 吞掉合成 click / 通知上层写回实例 */
  endBodyDrag() {
    const b = this.bodyDrag;
    if (!b.active) return null;
    b.active = false;
    this.orbit.enabled = true;
    this.setHandlesVisible(this.poseMode); // 松手铺回绿点
    this.renderer.domElement.style.cursor = this.hoveredSphere ? 'pointer' : '';
    if (b.moved <= BODY_DRAG_SLOP_PX) return null; // 没越过死区 = 普通点击，click 照走
    this.ignoreNextClick = true;
    const info = this._bodyInfo(b.mode);
    this.onBodyMoved?.(info);
    if (this.moveGizmoShown) this.syncMoveProxy();
    return info;
  }

  _bodyInfo(mode) {
    const t = this.moveTarget;
    return {
      mode,
      pos: [
        +t.position.x.toFixed(4),
        +t.position.y.toFixed(4),
        +t.position.z.toFixed(4),
      ],
      rot: +t.rotation.y.toFixed(5),
      scale: +t.scale.x.toFixed(4),
    };
  }

  // ════════════════════════════════════════════════════════════
  // 事件绑定
  // ════════════════════════════════════════════════════════════
  _bindEvents() {
    const dom = this.renderer.domElement;

    /* 记录全部监听器，切换角色时由 dispose() 精确解绑 */
    this._bound = [];
    const bind = (target, type, fn, capture) => {
      target.addEventListener(type, fn, capture);
      this._bound.push({ target, type, fn, capture });
    };

    bind(dom, 'pointerdown', (e) => {
      this.downPos = { x: e.clientX, y: e.clientY };
      // 拖拽由 window 捕获阶段的 beginDrag 统一接管（先于 OrbitControls）
    });

    bind(dom, 'click', (e) => {
      // 视角拖动后的合成 click 不算拾取
      if (this.downPos && Math.hypot(e.clientX - this.downPos.x, e.clientY - this.downPos.y) > 5) return;
      // 点在位移箭头 / 正在拖箭头：不作为场景点击处理
      if (this.moveGizmo?.axis || this.moveGizmo?.dragging) return;

      /* 姿势模式：关节球优先（手柄 depthTest=false，永远在最前） */
      if (this.poseMode) {
        if (this.ignoreNextClick) {
          this.ignoreNextClick = false;
          return;
        }
        /* 手柄在屏幕上只有十几像素，射线拾取「必须正好点中」→ 同一套屏幕容差拾取 */
        const hit = this.pickHandle(e);
        if (hit && hit.dist <= HANDLE_GRAB_PX) {
          this.selectSphere(hit.sphere);
          this.showMoveGizmo(false); // 要摆关节了 → 收起走位箭头
          return;
        }
      }

      /* 点到其他角色 → 交给上层切换活动实例（并进入姿势模式） */
      const other = this.onPickOther?.(e);
      if (other) {
        this.onActivateOther?.(other);
        return;
      }

      /* 未进入姿势模式：点击人像 = 直接进入姿势模式 */
      if (!this.poseMode) {
        if (this.pickCharacter(e)) this.setPoseMode(true);
        return;
      }

      /* 点空白处 = 退出姿势模式；再点人像（第二次点击 / 双击）= 显示走位箭头 */
      if (this.pickCharacter(e)) {
        this.deselect();
        this.showMoveGizmo(true);
      } else this.setPoseMode(false);
    });

    // —— (a) hover 预览：不用点下去就知道能点哪 ——
    bind(dom, 'pointermove', (e) => {
      if (this.drag.active || this.bodyDrag.active || this.pending.active) return; // 拖拽中不做 hover 检测
      if (this.tc.dragging || this.moveGizmo?.dragging) return;
      /* 压在任意 gizmo 轴上时让 gizmo 自己管光标 */
      if (this.tc.axis || this.moveGizmo?.axis) return;
      /* 选择模式：悬停任意人像（含其他角色）都给出手型光标 */
      if (!this.poseMode) {
        const hitSelf = this.pickCharacter(e);
        dom.style.cursor = hitSelf || this.onPickOther?.(e) ? 'pointer' : '';
        return;
      }
      /* 关节球用同一套容差拾取（含拖身体的预兆：压到人像就给手型，按住可拖走位） */
      const ph = this.pickHandle(e);
      const hit = ph && ph.dist <= HANDLE_GRAB_PX ? ph.sphere : null;
      /* 没压到关节球时，压在人像上同样可点（再点一次 = 显示走位箭头） */
      const cursor = hit || (this.pickCharacter(e) && !this.moveGizmoShown) ? 'pointer' : '';
      if (hit !== this.hoveredSphere || cursor !== dom.style.cursor) {
        this.hoveredSphere = hit;
        dom.style.cursor = cursor;
      }
    });

    // —— 事件接管：window 捕获阶段 ——
    // 关键：OrbitControls / TransformControls 都在 canvas 上以「冒泡阶段」监听
    // pointerdown。要在「拖骨骼 / 拖人物」时锁住视角，就必须在事件抵达 canvas 之前拦掉：
    //   · 压到关节球（含屏幕容差）→ 拖关节，stopPropagation() → 视角不转、gizmo 不抢
    //   · 压在身上 → 先进待定，越过死区兑现成「拖最近关节」或「拖完整整个人」（同拖道具手感）
    //   · 什么都没点到 → 不拦截 → 视角照常转，gizmo 照常拖
    // 道具优先：道具的射线拾取在容器捕获阶段（比 window 捕获晚），所以这里必须反问
    // canBodyDrag 一句，不能让「点在道具上拖道具」被人物吃掉（见 propPick.js 优先级）。
    bind(
      window,
      'pointerdown',
      (e) => {
        if (e.target !== dom) return; // 工具栏/面板上的点击不参与
        if (this.tc.dragging || this.drag.active) return;
        if (this.tc.axis || this.moveGizmo?.axis) return; // 正压在 gizmo 轴上 → 让给 gizmo
        if (this.bodyDrag.active || this.pending.active) return;
        if (this.canBodyDrag && !this.canBodyDrag(e)) return; // 归道具 / 场景 gizmo
        if (this.poseMode) {
          // 拖关节：射线命中手柄，或指针落在球心的屏幕容差内（不必正好点中红点）
          const hit = this.pickHandle(e);
          if (hit && hit.dist <= HANDLE_GRAB_PX) {
            if (!this.beginDrag(e, hit.sphere)) return;
            this.downPos = { x: e.clientX, y: e.clientY };
            e.stopPropagation(); // 抢在 OrbitControls 之前 → 拖骨骼时视角不转
            e.preventDefault();
            return;
          }
        }
        // 压在人像上：接管这一笔，越过死区 = 拖关节 / 拖完整整个人
        const target = this.pickBodyTarget(e);
        if (!target) return; // 没点到人 → 放行给 OrbitControls 转视角
        if (!this.poseMode) {
          // 选择模式点人物 = 进入姿势模式（与旧版一致）；点别人像交给上层切换实例
          const other = this.onPickOther?.(e);
          if (other) {
            this.onActivateOther?.(other);
            return;
          }
          if (!target.point) return;
          this.setPoseMode(true);
          this.ignoreNextClick = true; // 这一笔按在人物上：松手后的 click 不算场景点击
        }
        this.beginPendingDrag(e, target.kind === 'joint' ? target : { sphere: null, point: target.point });
        this.downPos = { x: e.clientX, y: e.clientY };
        e.stopPropagation(); // 抢在 OrbitControls 之前 → 拖人时视角不转
        e.preventDefault();
      },
      true,
    );

    // 拖拽中：window 捕获阶段接管 move/up，保证移出画布也不丢事件
    bind(
      window,
      'pointermove',
      (e) => {
        if (this.drag.active) {
          this.queueDragMove(e);
          e.stopPropagation();
          e.preventDefault();
          return;
        }
        if (this.pending.active) {
          if (Math.hypot(e.clientX - this.pending.x0, e.clientY - this.pending.y0) <= BODY_DRAG_SLOP_PX) return;
          if (this.resolvePendingDrag(e)) {
            e.stopPropagation();
            e.preventDefault();
          } else {
            this.cancelPendingDrag(); // 兑现不了（没有位移目标）→ 交回视角控制
          }
          return;
        }
        if (this.bodyDrag.active) {
          this.queueDragMove(e);
          e.stopPropagation();
          e.preventDefault();
        }
      },
      true,
    );

    const endPointerDrag = () => {
      const draggingJoint = this.drag.active;
      this.cancelPendingDrag(); // 没越过死区 = 一次普通点击，click 照走
      this.flushDragMove();     // 松手前把残留最后一笔消费掉，末帧才落位
      if (draggingJoint) this.endDrag();
      if (this.bodyDrag.active) this.endBodyDrag();
    };
    bind(window, 'pointerup', endPointerDrag, true);
    bind(window, 'pointercancel', endPointerDrag, true);
  }

  // ════════════════════════════════════════════════════════════
  // 选择 / 可见性
  // ════════════════════════════════════════════════════════════
  setHandlesVisible(v) {
    for (const s of this.handleSpheres) s.visible = v;
  }

  selectSphere(sphere) {
    for (const s of this.handleSpheres) {
      s.material.opacity = 0.2;
      s.material.color.setHex(HANDLE_COLOR);
    }
    sphere.material.opacity = 1;
    sphere.material.color.setHex(HANDLE_COLOR_SELECTED);
    this.selectedSphere = sphere;
    this.tc.attach(sphere.parent); // 父级即骨骼
    this.tcHelper.visible = true;
  }

  deselect() {
    for (const s of this.handleSpheres) {
      s.material.opacity = 1;
      s.material.color.setHex(HANDLE_COLOR);
    }
    this.selectedSphere = null;
    this.tc.detach();
    this.tcHelper.visible = false;
  }

  /** 骨骼是否允许手动姿势（黑名单过滤，规则与导入脚本共用 src/core/boneFilter.js） */
  isPoseable(boneName) {
    return isPoseableBone(boneName);
  }

  // ════════════════════════════════════════════════════════════
  // 拾取辅助
  // ════════════════════════════════════════════════════════════
  /** 指针事件 → NDC 坐标 */
  ndcOf(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
  }

  /** 点击检测：射线是否命中角色黏土网格（选择模式 → 进入姿势模式） */
  pickCharacter(e) {
    if (!this.pickables?.length) return false;
    this.raycaster.setFromCamera(this.ndcOf(e), this.camera);
    return this.raycaster.intersectObjects(this.pickables, false).length > 0;
  }

  /**
   * 命中检测：返回命中的关节球 + 指针到球心的屏幕距离 (px)。
   * 屏幕距离用于和 gizmo 环抢优先级（球心附近优先给 IK 拖拽，环上优先给 gizmo）。
   *
   * 射线只打在小球表面上：手柄在屏幕上通常只有 10-20px，手指级别更小，
   * 「必须正好点在红点上」根本拖不动。射线没打中时补一次屏幕投影 ——
   * 离最近球心 HANDLE_GRAB_PX 以内同样算抓住。
   */
  pickHandle(e) {
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.raycaster.setFromCamera(this.ndcOf(e), this.camera);
    const hits = this.raycaster.intersectObjects(this.handleSpheres, false);
    if (hits.length) {
      const sphere = hits[0].object;
      sphere.getWorldPosition(this._pickPos).project(this.camera);
      const cx = rect.left + (this._pickPos.x * 0.5 + 0.5) * rect.width;
      const cy = rect.top + (-this._pickPos.y * 0.5 + 0.5) * rect.height;
      return { sphere, dist: Math.hypot(e.clientX - cx, e.clientY - cy) };
    }
    return this.projectNearestHandle(e, rect);
  }

  /** 屏幕容差拾取：把所有可见关节球投影到屏幕上，取离指针最近的一个。
      只返回距离，够不够「抓住」由调用方拿 HANDLE_GRAB_PX / BODY_JOINT_PX 决定。
      手柄 ≤ 24 个，逐帧投影开销可忽略。 */
  projectNearestHandle(e, rect = this.renderer.domElement.getBoundingClientRect()) {
    let best = null;
    let bestDist = Infinity;
    for (const s of this.handleSpheres) {
      if (!s.visible) continue;
      s.getWorldPosition(this._pickPos).project(this.camera);
      if (this._pickPos.z > 1) continue; // 在相机背后
      const cx = rect.left + (this._pickPos.x * 0.5 + 0.5) * rect.width;
      const cy = rect.top + (-this._pickPos.y * 0.5 + 0.5) * rect.height;
      const dist = Math.hypot(e.clientX - cx, e.clientY - cy);
      if (dist < bestDist) {
        bestDist = dist;
        best = s;
      }
    }
    return best ? { sphere: best, dist: bestDist } : null;
  }

  /** 按短名找骨骼（去 mixamorig 前缀） */
  boneByShortName(short) {
    let found = null;
    this.hips.traverse((b) => {
      if (!b.isBone) return;
      if (b.name.replace('mixamorig', '') === short) found = b;
    });
    return found;
  }

  /** 直接跑一次 CCD（标定脚本 / 测试用）：与拖拽 IK 同一套逐骨限幅 */
  solveIK(chain, effector, target) {
    this._target.copy(target);
    solveCCD(chain, effector, this._target, this.hips);
    this.hips.updateMatrixWorld(true);
  }

  /**
   * 按短名写入**稀疏**姿态：{ LeftArm: { q: [x,y,z,w], p?: [x,y,z] } }。
   * 只动给到的骨骼，其余保持当前姿态 —— 标定脚本、测试与「半边身体」姿态写入都走这条口。
   * 写入后过一遍关节活动域（越界拉回），返回 { applied, missing, clampHits }。
   */
  applyRecords(byShort, { clamp = true } = {}) {
    let applied = 0;
    const missing = [];
    for (const [short, rec] of Object.entries(byShort ?? {})) {
      const bone = this.boneByShortName(short);
      if (!bone) {
        missing.push(short);
        continue;
      }
      if (Array.isArray(rec?.p) && rec.p.length === 3) bone.position.fromArray(rec.p);
      if (Array.isArray(rec?.q) && rec.q.length === 4) bone.quaternion.fromArray(quatNorm(rec.q));
      applied += 1;
    }
    this.hips.updateMatrixWorld(true);
    return { applied, missing, ...(clamp ? this.clampPoseLimits() : {}) };
  }

  /**
   * 依据被拖骨骼决定 IK 链；返回 { effector, chain } 或 null（走 FK 自转）。
   * chain 顺序为「根 → 末端」。
   */
  resolveIKRoute(bone) {
    const n = bone.name.replace('mixamorig', ''); // e.g. LeftFoot
    const side = n.startsWith('Left') ? 'Left' : 'Right';
    const kind = n.slice(side.length); // e.g. Foot
    const route = IK_ROUTES[kind];
    if (!route) return null;

    const effector = this.boneByShortName(side + route.eff);
    const root = this.boneByShortName(side + route.root);
    if (!effector || !root) return null;

    // 末端 → 链根 沿父链回溯（含链根本身）
    const chain = [];
    let cur = effector.parent;
    while (cur && cur !== this.hips) {
      if (cur.isBone) chain.push(cur);
      if (cur === root) break;
      cur = cur.parent;
    }
    if (!chain.length) return null;
    chain.reverse(); // → 根 → 末端
    return { effector, chain };
  }

  // ════════════════════════════════════════════════════════════
  // 拖拽：末端效应器 + CCD IK（解决「拖脚时腿不联动」）
  // ════════════════════════════════════════════════════════════
  /**
   * 拖拽开始：命中关节球 → 接管事件（不让 OrbitControls 转视角）
   */
  beginDrag(e, sphere) {
    if (!this.poseMode || this.tc.dragging || this.drag.active) return false;
    if (this.tc.axis) return false; // 正抓着 gizmo 轴 → 交给 gizmo
    if (!sphere) return false; // 没命中 → 放行给视角控制

    this.selectSphere(sphere);
    this.showMoveGizmo(false); // 拖关节 = 进入姿势模式，收起走位箭头
    const bone = sphere.parent;
    this.drag.active = true;
    this.drag.bone = bone;
    this.drag.last = { x: e.clientX, y: e.clientY };
    this.drag.offset.set(0, 0, 0);
    this.drag.moved = false;
    this.drag.startPose = this.capturePose(); // 拖动前姿态，真正动了才入撤销栈
    this.drag.limited = false; // 本次拖拽是否触发过活动域限幅（endDrag 汇总警告用）

    // 决定走 IK 还是 FK
    const route = this.resolveIKRoute(bone);
    if (route) {
      this.drag.mode = 'ik';
      this.drag.effector = route.effector;
      this.drag.chain = route.chain;
      // 过末端、朝向相机的拖拽平面 → 肢体不会被拖进/拖出屏幕
      route.effector.getWorldPosition(this._v1);
      this.camera.getWorldDirection(this._v2); // 相机朝向
      this.drag.plane.setFromNormalAndCoplanarPoint(this._v2, this._v1);
      // 鼠标射线与平面求交 → 目标点
      this.raycaster.setFromCamera(this.ndcOf(e), this.camera);
      if (this.raycaster.ray.intersectPlane(this.drag.plane, this._v3)) {
        this.drag.offset.copy(this._v1).sub(this._v3);
      }
    } else {
      this.drag.mode = 'fk';
      this.drag.effector = null;
      this.drag.chain = [];
    }

    this.orbit.enabled = false; // 拖骨骼时锁住视角
    this.renderer.domElement.style.cursor = 'grabbing';
    return true;
  }

  /** 首次产生位移时把拖动前的姿态压入撤销栈 */
  pushUndoIfMoved() {
    if (this.drag.moved) return;
    this.drag.moved = true;
    this.history.undoStack.push(this.drag.startPose);
    if (this.history.undoStack.length > 50) this.history.undoStack.shift();
    this.history.redoStack.length = 0;
  }

  /** 拖拽更新 */
  updateDrag(e) {
    if (!this.drag.active) return;
    const bone = this.drag.bone;
    if (!bone) return;
    const dx = e.clientX - this.drag.last.x;
    const dy = e.clientY - this.drag.last.y;
    this.drag.last = { x: e.clientX, y: e.clientY };

    if (dx === 0 && dy === 0) return;
    this.pushUndoIfMoved(); // 首次真实位移 → 记撤销点

    if (this.drag.mode === 'ik') {
      // 目标点 = 鼠标射线 ∩ 拖拽平面 + 抓取偏移
      this.raycaster.setFromCamera(this.ndcOf(e), this.camera);
      if (!this.raycaster.ray.intersectPlane(this.drag.plane, this._target)) return;
      this._target.add(this.drag.offset);
      solveCCD(this.drag.chain, this.drag.effector, this._target, this.hips);
      /* solveCCD 内部已逐骨限幅；这里复检一遍，把「本次是否越界」记进 drag 供 endDrag 汇总 */
      for (const b of this.drag.chain) {
        if (clampBone(b, b.userData?.bindQ)) this.drag.limited = true;
      }
      this.hips.updateMatrixWorld(true);
    } else {
      const SENS = 0.006; // 弧度/像素
      // 相机 up / right 轴（屏幕直觉：左右拖=水平转，上下拖=俯仰转）
      this._v1.set(0, 1, 0).applyQuaternion(this.camera.quaternion); // camera up
      this._v2.set(1, 0, 0).applyQuaternion(this.camera.quaternion); // camera right
      this._q1.setFromAxisAngle(this._v1, -dx * SENS); // yaw
      this._q2.setFromAxisAngle(this._v2, -dy * SENS); // pitch
      this._q3.copy(this._q1).multiply(this._q2); // 世界空间增量
      applyWorldDelta(bone, this._q3);
      /* FK 直拖同样受解剖限幅：肘拖到反折、膝拖到往后折，当场被拉回铰链可行域 */
      if (clampBone(bone, bone.userData?.bindQ)) this.drag.limited = true;
    }
  }

  /** 拖拽结束 */
  endDrag() {
    if (!this.drag.active) return;
    const limited = this.drag.limited === true;
    this.drag.active = false;
    this.drag.bone = null;
    this.drag.effector = null;
    this.drag.chain = [];
    this.drag.mode = 'fk';
    this.drag.limited = false;
    this.orbit.enabled = true;
    this.ignoreNextClick = true; // 拖完吞掉合成 click，避免误取消选择
    this.renderer.domElement.style.cursor = this.hoveredSphere ? 'pointer' : '';
    /* 拖完这一次的统一体检：越界限幅 + 自身穿模。
       手插进躯干/骨盆/大腿的（姿势时最常见的一眼可见穿模）当场沿体表推出并 CCD 重解 ——
       只动手臂；腿×腿 / 双手互穿这类没有可推末端的照旧只报，不动骨头。 */
    const pen = this.resolvePenetration({ report: false });
    this.lastPenetration = pen;
    const warnings = [];
    if (limited) warnings.push('关节活动域限幅：这次拖拽有越界，姿态已被拉回可行域');
    warnings.push(...this.penWarnings(pen));
    if (warnings.length) this.onPoseWarning?.(warnings.join(' ｜ '));


    this.onPoseEdited?.();
    this.onPoseApplied?.(); /* 拖完这一把：手里的道具照新姿势重新握 */
  }

  // ════════════════════════════════════════════════════════════
  // 模式 / 姿态存取
  // ════════════════════════════════════════════════════════════
  setPoseMode(on) {
    this.cancelPendingDrag(); // 模式切换打断「按住身体待拖走位」
    this.endBodyDrag();
    this.poseMode = on;
    if (on) {
      this.setHandlesVisible(true);
      /* 进入姿势模式：箭头对齐髋骨但默认隐藏（再点一次人像才显示） */
      this.syncMoveProxy();
      this.showMoveGizmo(false);
    } else {
      this.deselect();
      this.setHandlesVisible(false);
      this.showMoveGizmo(false);
    }
    this.renderer.domElement.style.cursor = '';
    this.onModeChange?.(this.poseMode);
    return this.poseMode;
  }

  togglePoseMode() {
    return this.setPoseMode(!this.poseMode);
  }

  /** 捕获当前姿态快照（字符串） */
  capturePose() {
    return JSON.stringify(boneToJSON(this.hips));
  }

  /** 用快照恢复姿态 */
  applyPose(snapshot) {
    applyBoneTree(this.hips, typeof snapshot === 'string' ? JSON.parse(snapshot) : snapshot);
  }

  /** 恢复初始绑定姿态 */
  resetPose() {
    applyBoneTree(this.hips, this.bindPose);
  }

  /**
   * 接地：整体下沉骨架到贴地（预设 / 关键点导入 / 脚本生成共用同一实现）。
   * 暴露成方法是因为脚本要在无头页面里调用，而 groundPose 不挂在 window 上。
   * @returns {number} 下沉量（米）
   */
  ground() {
    this.hips.updateMatrixWorld(true);
    this.lastGroundShift = groundPose(this.hips);
    return this.lastGroundShift;
  }

  /**
   * 按关节活动域把当前姿态拉回解剖可行域（套预设 / 导入 / 动画套用共用同一条入口）。
   *
   * 「命中即改形」的影响面已经 scripts/poseLimits.mjs 标定过：
   *  · 作者骨架（ybot + 程序化素体，T-Pose 轴向）· 全预设 · 全姿势库样本 = **0 命中**
   *    → 套用现有内容完全不变形，这条通道对既有作品零风险；
   *  · A-Pose 骨架（soldier / ch38 / ch07）会命中 → 属于**修正**：预设写在 ybot 的
   *    local 轴空间，直接套过去会出现 ±170° 大腿这类解剖上不存在的位置（FK 摆姿势自交的病灶）。
   * @returns {{ hits: Array, maxOverDeg: number, changed: boolean }}
   */
  clampPoseLimits() {
    const { records, bones } = this._flattenBones();
    const bind = flattenBindRecords(this.bindPose, records);
    const { records: limited, hits, maxOverDeg } = clampRecords(bind, records);
    if (hits.length) {
      bones.forEach((b, i) => {
        const q = limited[i]?.q;
        if (q) b.quaternion.fromArray(q);
      });
      this.hips.updateMatrixWorld(true);
      this.lastClamp = { hits, maxOverDeg };
      this.onPoseClamped?.(this.lastClamp);
    }
    return { hits, maxOverDeg, changed: hits.length > 0 };
  }

  /**
   * 自身穿模检测（只检测、只报告，不改姿态）。
   * 胶囊半径 = 角色加载时从蒙皮网格量出的**真实表面半径**（hips.userData.bodyRadii，见 bodyRadii.js）
   * + 皮肤余量；没有网格样本的程序化骨架退回 rig.js 的骨骼段粗细。
   * @param {number} threshold 米
   * @returns {{ count, maxOverlapCm, pairs, thresholdCm, summary }}
   */
  checkPenetration(threshold = PENETRATION_WARN_M) {
    this.hips.updateMatrixWorld(true);
    const { res } = detectSelfIntersection(this.hips, { threshold });
    return { ...res, summary: summarizePenetration(res) };
  }

  /**
   * 解穿：把手**沿体表推出**，再用与拖拽同一套 CCD + 逐骨限幅重解。
   *
   * 只解手臂链（Arm/ForeArm/Hand + 手指）的原因：手臂有自由末端，末端目标沿接触法线挪一点，
   * CCD 就能把整条链重解到体表外 —— 代价小、视觉直觉；双腿互穿、腿×躯干没有可推的末端，
   * 推大腿等于偷改站姿，所以只报告不动骨头（解完仍在 warnings 里给出来）。
   * 每轮取「该侧最深那对」的深度 + 余量作为推出距离，方向取该侧所有接触法线的合成方向；
   * 一轮没让穿模对数下降就**整体回滚**，不留下半吊子的变形姿态。
   *
   * @param {object} o { maxRounds, margin（米）, threshold（米）, report（是否发警告） }
   * @returns {{ count, maxOverlapCm, pairs, thresholdCm, summary, movedSides, rounds, reverted }}
   */
  resolvePenetration({ maxRounds = PUSH_MAX_ROUNDS, margin = PUSH_MARGIN_M, threshold = PENETRATION_WARN_M, report = true, withMesh = true } = {}) {

    const startPose = this.capturePose();
    const first = this.checkPenetration(threshold);
    const movedSides = [];
    let rounds = 0;
    let reverted = false;
    let last = first;

    for (let round = 0; round < maxRounds; round++) {
      if (!last.count) break;
      const { capsules, parentOf, res } = detectSelfIntersection(this.hips, { threshold });
      const plan = planPenetrationPush(capsules, res, { margin, parentOf });
      const sides = ['Left', 'Right'].filter((s) => plan[s]);
      if (!sides.length) break; // 本轮全是不该动的对（腿×腿 / 手×手）→ 交回报告
      const roundStart = this.capturePose();
      const sevBefore = penetrationSeverity(res);
      for (const side of sides) {
        const hand = this.boneByShortName(`${side}Hand`);
        const route = hand ? this.resolveIKRoute(hand) : null;
        if (!route) continue;
        const { dir, depth } = plan[side];
        _penTarget.fromArray(dir).multiplyScalar(depth).add(hand.getWorldPosition(_penHandPos));
        solveCCD(route.chain, route.effector, _penTarget, this.hips);

        movedSides.push(side);
      }
      rounds += 1;
      this.clampPoseLimits(); // 重解出来的姿态同样受活动域约束
      this.hips.updateMatrixWorld(true);
      const after = detectSelfIntersection(this.hips, { threshold });
      last = { ...after.res, summary: summarizePenetration(after.res) };
      /* 进步判据用「穿透总深度」而不是「对数」：手从骨盆里往外抽 9cm 的那一轮，
         对数常常一根没少（还是那几对），深度却砍掉一大截 —— 按对数判会把进展当失败扔掉。
         本轮没让穿透变浅就退回本轮之前，前面几轮的进展照单保留。 */
      if (penetrationSeverity(after.res) >= sevBefore) {
        this.applyPose(roundStart);
        this.hips.updateMatrixWorld(true);
        reverted = true;
        last = this.checkPenetration(threshold);
        break;
      }
    }

    /* 网格级真相：胶囊近似之外的「画面上看得见」的那层（扣掉肩/髋/颈根的解剖贴合区）。
       动画逐帧解穿走 mesh:false —— 每帧一次全网格扫描太贵，逐帧只需要胶囊判据。 */
    const mesh = withMesh ? this.measureMeshPenetration({ threshold }) : { maxDepthCm: 0, hits: [] };
    this.lastPenetration = { ...last, meshDepthCm: mesh.maxDepthCm, meshHits: mesh.hits };
    if (report && (movedSides.length || last.summary || mesh.maxDepthCm > MESH_WARN_CM)) {
      this.onPoseWarning?.(this.penWarnings(this.lastPenetration, { movedSides, rounds }).join(' ｜ '));
    }
    return { ...last, movedSides, rounds, reverted, meshDepthCm: mesh.maxDepthCm };
  }

  /**
   * 解穿结果 → 提示文案（拖拽 / 导入 / 预设 / 动画 共用一条口径）。
   * 网格级残留单独说：胶囊近似会漏（手指扎进大腿检测报 0 而网格扎进去几厘米），
   * 「检测干净」不等于「画面上不穿」，这句必须说给用户，别让 ta 以为软件瞎了。
   */
  penWarnings(pen, { movedSides = pen?.movedSides ?? [], rounds = pen?.rounds ?? 0 } = {}) {
    const out = [];
    if (movedSides.length) out.push(`自身穿模已解穿：${[...new Set(movedSides)].join(' + ')} 手沿体表推出 ${rounds} 轮`);
    if (pen?.summary) out.push(pen.summary);
    if ((pen?.meshDepthCm ?? 0) > MESH_WARN_CM) {
      const who = (pen.meshHits ?? []).slice(0, 2).map((h) => h.key).join(' / ');
      out.push(`网格实测仍扎入 ${pen.meshDepthCm}cm${who ? `（${who}）` : ''}：胶囊近似的盲区，需要手动挪一下`);
    }
    return out;
  }


  /**
   * 网格级穿模体检：蒙皮顶点真正扎进别的部位多深（胶囊检测的近似够不够，用它验证）。
   * 只在体检时跑（7k 顶点 × 二十来胶囊 ≈ 十几万次点-线段距离，浏览器里几毫秒）。
   * 默认只看「手臂 × 其它部位」这一层 —— 手臂是唯一能自动推出去的，也是实拍里最常见的一眼穿模；
   * 双腿互贴、手指互贴属于接触，不算这层的账（要全量就传 sourceKey/targetKey）。
   * @param {object} o { threshold, sourceKey, targetKey, stride }
   * @returns {{ maxDepthCm, hits, verts }}
   */
  measureMeshPenetration({ threshold = PENETRATION_WARN_M, sourceKey = null, targetKey = null, stride = 2 } = {}) {
    const { capsules, parentOf } = detectSelfIntersection(this.hips, { threshold });
    return visibleMeshPenetration(this.root, capsules, {
      parentOf,
      stride,
      sourceKey: sourceKey ?? ((short) => ARM_CHAIN_RE.test(short)),
      targetKey: targetKey ?? ((c) => !ARM_CHAIN_RE.test(String(c.key).split('#')[0])),
    });
  }

  /** 套用姿态预设 */
  applyPreset(key) {
    const preset = PRESETS[key];
    if (!preset) return false;
    const ok = this.applyPresetShape(preset) ? true : false;
    /* 预设是一整套姿势重灌（手指也被抹回绑定）：手里的道具要照新骨骼重新握、手指照握姿重新合上。
       放在这里而不是 applyPresetShape 里 —— 那条还被逐帧动作用（重握要跑净空检查，不必每帧算）。 */
    if (ok) this.onPoseApplied?.();
    return ok;
  }

  /**
   * 套用一个任意姿态形状（预设表同结构：bones 局部欧拉角 + hips 世界朝向 + ground 标记）。
   *
   * applyPreset 的入口只有预设 key，动作原语逐帧产出的形状不落在 PRESETS 里，
   * 但限幅 / 解穿 / 接地这套顺序必须和预设一模一样 —— 抽出来共用，别在调用方复刻一遍。
   * @param {object} preset { bones, hips?, ground?, label? }
   * @param {object} [opts] { history } false = 不记 undo（逐帧套用用，undo 表不该塞 200 条）
   */
  applyPresetShape(preset, { history = true } = {}) {
    if (!preset || typeof preset !== 'object') return false;
    if (history) this.history.pushUndo();
    applyBoneTree(this.hips, this.bindPose); // 先回到绑定姿态

    /* 新结构 { label, group, bones, hips?, ground? }；也兼容旧的扁平结构 */
    const bones = preset.bones ?? preset;
    const writeBone = (name, deg) => {
      if (!Array.isArray(deg)) return;
      const target = this.findBoneBySuffix(name);
      if (!target) return;
      target.rotation.set(
        THREE.MathUtils.degToRad(deg[0] || 0),
        THREE.MathUtils.degToRad(deg[1] || 0),
        THREE.MathUtils.degToRad(deg[2] || 0),
      );
    };
    for (const [name, deg] of Object.entries(bones)) writeBone(name, deg);
    /* 预设不写手指：补一层自然垂手垫底（微屈 + 拇指内收），别让手停在绑定的摊开扇形、
       大拇指张得过大。显式写了指骨的姿态（手势 / 动作原语）原样尊重，不覆盖。 */
    if (preset.relaxedHands !== false && !hasFingerBones(bones)) {
      const relaxed = relaxedHandBones('both');
      const presetNames = new Set(Object.keys(bones).map((n) => this.findBoneBySuffix(n)?.name));
      for (const [name, deg] of Object.entries(relaxed)) {
        const target = this.findBoneBySuffix(name);
        if (!target || presetNames.has(target.name)) continue;
        target.rotation.set(
          THREE.MathUtils.degToRad(deg[0] || 0),
          THREE.MathUtils.degToRad(deg[1] || 0),
          THREE.MathUtils.degToRad(deg[2] || 0),
        );
      }
    }

    /* 整体朝向：hips 的父级不带旋转，直接写局部欧拉 = 世界轴朝向 */
    if (Array.isArray(preset.hips)) {
      this.hips.rotation.set(
        THREE.MathUtils.degToRad(preset.hips[0] || 0),
        THREE.MathUtils.degToRad(preset.hips[1] || 0),
        THREE.MathUtils.degToRad(preset.hips[2] || 0),
      );
    }

    /* 锁骨跟随手臂：预设 / 原语只写 Arm，Shoulder 留在绑定 → 抬臂时肩头塌陷、肩线僵。
       没显式写 Shoulder 的姿态才自动跟随（库卡片的锁骨是烘过的，不走这里）。 */
    if (!Object.keys(bones).some((n) => /Shoulder$/.test(n))) this.followShoulders();

    /* 活动域限幅：预设写在 ybot 的 local 轴空间，套到 A-Pose 骨架上会出现解剖上
       不存在的关节位置（±170° 大腿、反折膝）—— 套用后立刻拉回可行域。
       作者骨架经标定门禁 0 命中，这一步对既有预设/库姿态是恒等的。
       限幅之后解穿：手插进躯干/骨盆/大腿的预设（抱臂、手背到腰后）沿体表推出并 CCD 重解；
       手臂没有自由末端解不掉的（双腿互穿、双手互穿）只报，不改骨头。 */
    const { hits } = this.clampPoseLimits();
    const pen = this.resolvePenetration({ report: false });
    this.lastPenetration = pen;
    const warns = [];
    if (hits.length) warns.push(`关节活动域限幅 ${hits.length} 根（最大越界 ${this.lastClamp?.maxOverDeg ?? 0}°）：姿态已拉回可行域`);
    warns.push(...this.penWarnings(pen));
    if (warns.length) this.onPoseWarning?.(`${preset?.label ?? '姿态'}：${warns.join(' ｜ ')}`);

    /* 接地：坐 / 跪 / 蹲的髋高与站立不同，不接地会悬空或穿地 */
    if (preset.ground !== false) {
      this.hips.updateMatrixWorld(true);
      this.lastGroundShift = groundPose(this.hips);
    }
    return true;
  }

  /**
   * 锁骨跟随手臂（预设 / 动作原语的肩部补正）。
   * 预设与原语只写 Arm，Shoulder 一直停在绑定 → 抬臂时整个肩头塌陷、肩线死板。
   * 这里把手臂的抬举（局部 Z）与前摆（局部 Y）按比例分一点给锁骨：
   *   抬臂跟 28%（封顶 26°）、垂臂只跟 7%（封顶 6°，站姿不至于压肩）；
   *   前摆跟 20%（封顶 16°）、后摆跟 9%（封顶 8°）。
   * 锁骨带着臂根起弧后，把上臂的世界朝向原样补回去 —— 手臂方向 / 肘手姿态不变，
   * 只是肩关节跟着抬/送，肩线有弧、腋下不折。显式写了 Shoulder 的姿态不调用。
   */
  followShoulders() {
    if (!this.hips) return;
    const { degToRad, radToDeg } = THREE.MathUtils;
    const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
    const pairs = [['Left', 'LeftShoulder', 'LeftArm'], ['Right', 'RightShoulder', 'RightArm']];
    this.hips.updateMatrixWorld(true);
    for (const [side, sk, ak] of pairs) {
      const sh = this.findBoneBySuffix(sk);
      const arm = this.findBoneBySuffix(ak);
      if (!sh || !arm) continue;
      const e = new THREE.Euler().setFromQuaternion(arm.quaternion, 'XYZ');
      const yDeg = radToDeg(e.y);
      const zDeg = radToDeg(e.z);
      /* 左右镜像口径：左臂 Z+ / Y- 抬举与前摆，右臂 Z- / Y+ */
      const fwdDeg = side === 'Left' ? -yDeg : yDeg;
      const upDeg = side === 'Left' ? zDeg : -zDeg;
      const followUp = upDeg >= 0 ? clamp(upDeg * 0.28, 0, 26) : clamp(upDeg * 0.07, -6, 0);
      const followFwd = fwdDeg >= 0 ? clamp(fwdDeg * 0.2, 0, 16) : clamp(fwdDeg * 0.09, -8, 0);
      if (Math.abs(followUp) + Math.abs(followFwd) < 0.4) continue;
      const dy = (side === 'Left' ? -1 : 1) * degToRad(followFwd);
      const dz = (side === 'Left' ? 1 : -1) * degToRad(followUp);
      const dq = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, dy, dz, 'XYZ'));
      const armQ0 = arm.getWorldQuaternion(new THREE.Quaternion());
      sh.quaternion.multiply(dq);
      this.hips.updateMatrixWorld(true);
      const armQ1 = arm.getWorldQuaternion(new THREE.Quaternion());
      applyWorldRotToLocal(arm, armQ0.multiply(armQ1.invert()));
      this.hips.updateMatrixWorld(true);
    }
  }

  /**
   * 手部姿态：手势 / 逐指参数 / 掌向 → 局部欧拉写进腕骨与指骨。
   *
   * 与 applyPresetShape 的三条差别（「手势不许毁掉身体姿态」的底线）：
   *  · 不回绑定姿态 —— 身体姿态保持原样，只有手骨换成手势的形状；
   *  · 不接地 —— 手不改髋高，接地会把整个上半身拉回另一件事；
   *  · 不解穿 —— 握拳时指尖与掌心属于「接触」，自动推手等于把手指弹飞；穿模只报告。
   * 限幅照旧跑（Hand 档已在 jointLimits 里放宽到掌向量程，指骨不在限幅表内）。
   * @param {object} shape { bones: {短名: [X,Y,Z]} }（handBoneEulers / gestureBoneEulers 的产物）
   * @param {object} opts { history = true, label = '手部姿态' }
   * @returns {{ applied: string[], missing: string[], hits, maxOverDeg, changed }}
   */
  applyHandPose(shape, { history = true, label = '手部姿态' } = {}) {
    const bones = shape?.bones;
    if (!bones || typeof bones !== 'object') return { applied: [], missing: [], hits: [], maxOverDeg: 0, changed: false };
    if (history) this.history.pushUndo();
    /* 绑定四元数从 bone.userData.bindQ 现读（构造期 _stampBindQuats 已定死）：
       写「相对绑定的局部角」而不是绝对角 —— A-Pose / SMPL 骨架的 Hand / 指骨绑定角不为单位值 */
    const { applied, missing } = applyHandEulers(this.hips, bones);
    const { hits, maxOverDeg } = this.clampPoseLimits();
    const pen = this.checkPenetration();
    this.lastPenetration = pen;
    const warns = [];
    if (hits.length) warns.push(`关节活动域限幅 ${hits.length} 根（最大越界 ${this.lastClamp?.maxOverDeg ?? 0}°）：已拉回可行域`);
    if (pen.summary) warns.push(pen.summary);
    if (missing.length) warns.push(`这副骨架没有 ${missing.length} 根手骨：${missing.slice(0, 3).join(', ')}${missing.length > 3 ? '…' : ''}`);
    if (warns.length) this.onPoseWarning?.(`${label}：${warns.join(' ｜ ')}`);
    return { applied, missing, hits, maxOverDeg, changed: applied.length > 0 };
  }

  /**
   * 手骨回到绑定姿态（身体姿态照旧不动）：逐骨写 0 角 = 绑定。
   * @param {object} opts { side 'both'|'Left'|'Right', history }
   */
  resetHandPose({ side = 'both', history = true } = {}) {
    const bones = {};
    for (const s of sidesOf(side)) {
      bones[`${s}Hand`] = [0, 0, 0];
      for (const finger of HAND_FINGERS) {
        for (const joint of FINGER_CHAINS[finger]) bones[`${s}Hand${finger}${joint.bone}`] = [0, 0, 0];
      }
    }
    return this.applyHandPose({ bones }, { history, label: '手部复位' });
  }

  /**
   * 这副骨架的手部可用性：面板要知道「有没有手指骨」，没有就禁用滑杆并说清楚。
   * @returns {Record<string, { hand: boolean, fingers: Record<string, number>, missing: number }>}
   */
  handStatus() {
    const present = new Set(collectPoseBones(this.hips).map((b) => shortBoneName(b.name)));
    const out = {};
    for (const side of HAND_SIDES) {
      const fingers = {};
      let missing = 0;
      for (const finger of HAND_FINGERS) {
        const have = fingerBoneNames(side, finger).filter((n) => present.has(n)).length;
        fingers[finger] = have;
        if (!have) missing += 1;
      }
      out[side] = { hand: present.has(`${side}Hand`), fingers, missing };
    }
    return out;
  }

  /**
   * 面板读数：当前手骨（相对绑定）读回 0..1 的屈 / 展与掌向度数。
   * @param {string} side 'Left' | 'Right'
   * @returns {{ curl: Record<string, number>, spread: Record<string, number>, palmTilt: number, palmRoll: number }}
   */
  handParams(side = 'Left') {
    const eulers = {};
    const bindQ = new THREE.Quaternion();
    const rel = new THREE.Quaternion();
    const e = new THREE.Euler();
    for (const b of collectPoseBones(this.hips)) {
      const key = shortBoneName(b.name);
      if (!/^(Left|Right)Hand$/.test(key) && !/^(Left|Right)Hand(Thumb|Index|Middle|Ring|Pinky)[123]$/.test(key)) continue;
      const src = b.userData?.bindQ;
      if (Array.isArray(src) && src.length === 4) bindQ.fromArray(src);
      else bindQ.identity();
      /* 写入是 bind⊗delta（局部后乘），读回就 bind⁻¹⊗cur */
      rel.copy(bindQ).invert().multiply(b.quaternion);
      e.setFromQuaternion(rel, 'XYZ');
      eulers[key] = [
        THREE.MathUtils.radToDeg(e.x),
        THREE.MathUtils.radToDeg(e.y),
        THREE.MathUtils.radToDeg(e.z),
      ];
    }
    return handParamsFromEulers(side, eulers);
  }
  /**
   * 导入场景文件**文本**，套用到当前角色这一副骨架。
   *
   * 全场套用（多人场景 = 多副骨架 + 物体）由 main.js 的 applySceneFile 负责，
   * 本方法只管「我自己」：库面板单人套用 / 单测 / 脚本调试共用这一条入口。
   */
  importSceneText(text, opts = {}) {
    const parsed = parseSceneFile(text);
    if (!parsed.ok) {
      return {
        ok: false,
        stage: 'validate',
        errors: parsed.errors,
        warnings: parsed.warnings,
        applied: 0,
        missing: [],
        changed: !!parsed.changed,
      };
    }
    const rigs = rigSubjectsOf(parsed.file);
    if (!rigs.length) {
      return { ok: false, stage: 'validate', errors: ['场景文件里没有 rig 主体'], warnings: parsed.warnings, applied: 0, missing: [] };
    }
    const res = this.applySubject(rigs[0], { view: parsed.file.view, ...opts });
    res.warnings = [...parsed.warnings, ...res.warnings];
    res.changed = !!parsed.changed;
    res.rigSubjects = rigs.length;
    return res;
  }

  // ════════════════════════════════════════════════════════════
  // rig 主体：导出 / 套用
  // ════════════════════════════════════════════════════════════

  /**
   * 骨骼扁平化（THREE 对象 → 纯记录）。
   * 顺序规矩与遍历细节见 collectPoseBones / flattenPoseTree（模块级共用：脚本侧导出
   * 场上全部素体走的是同一套代码，绝不允许「浏览器导、脚本读不懂」）。
   * @returns {{ records: Array, bones: THREE.Bone[] }}
   */
  _flattenBones() {
    return flattenPoseTree(this.hips);
  }

  /** 绑定姿态树（boneToJSON 的产物）→ 纯记录，顺序与 _flattenBones 对齐 */
  _flattenBind() {
    return flattenBindRecords(this.bindPose, this._flattenBones().records);
  }

  /**
   * 把每根骨的绑定四元数挂到 bone.userData.bindQ —— CCD / FK 拖拽的解剖限幅基线。
   * 关节活动域是「相对绑定姿态」的 cone-twist 限制，所以基线必须在构造期定死，
   * 之后套预设、导入动画都不改它（同一副骨架的绑定姿态是常量）。
   */
  _stampBindQuats() {
    const { records, bones } = this._flattenBones();
    const bind = flattenBindRecords(this.bindPose, records);
    const qByKey = new Map(bind.map((r) => [r.key, r.q]));
    bones.forEach((b, i) => {
      const rec = records[i];
      const q = rec ? qByKey.get(rec.key) : null;
      if (q) b.userData = { ...b.userData, bindQ: q };
    });
  }

  /** 当前走位（holder 位移 + 朝向），多人布局时 rotationY 由上层写入 */
  captureRootTransform() {
    if (!this.moveTarget) return null;
    return {
      position: this.moveTarget.position.toArray(),
      rotationY: this.moveTarget.rotation.y,
      groundShift: this.lastGroundShift ?? 0,
    };
  }

  /** 当前机位 */
  captureView() {
    return {
      camera: this.camera.position.toArray(),
      target: this.orbit.target.toArray(),
      fov: this.camera.fov,
    };
  }

  /**
   * 导出「当前角色这一副骨架」→ 场景文件 v2 的 rig 主体。
   *
   * 全场导出（多人照片 = N 副骨架）由上层遍历所有实例完成：控制器只负责自己这一副，
   * 其余实例走 exportRigSubject（无需控制器）。
   * @param {object} o { id, label, charKey, personIndex, source, derived, absolute, withOpenPose }
   */
  exportSelfSubject({
    id = null,
    label = null,
    personIndex = null,
    source = null,
    derived = null,
    absolute = false,
    withOpenPose = true,
  } = {}) {
    const ctx = this.fileContext ?? {};
    const openpose = withOpenPose ? JSON.parse(exportOpenPosePose(this.hips)) : null;
    return exportRigSubject({
      hips: this.hips,
      bindPose: this.bindPose,
      rig: { characterKey: ctx.characterKey ?? null, shape: ctx.shape ?? null, unitComp: this.unitComp },
      meta: {
        id,
        label: label ?? ctx.characterKey ?? '素体',
        charKey: ctx.characterKey ?? null,
        personIndex,
        source,
      },
      root: this.captureRootTransform(),
      derived: { ...(openpose ? { openpose } : {}), ...(derived ?? {}) },
      absolute,
    });
  }
  /**
   * 把一个 rig 主体套到当前角色：骨骼差值 → 走位 → 机位 → 自检。
   *
   * 起点固定为绑定姿态，文件只带差值，同一主体重复套用结果必须一致；
   * 校验顺序 = 结构 → 骨架指纹 → 写骨骼 → 走位/机位 → 把骨骼读回来比对夹角。
   * 自检不过就报失败，绝不留下「看起来成功了、其实姿态偏了」的现场。
   * @param {object} subject 场景文件的 rig 主体
   * @param {object} opts { view, applyView, applyRoot, ground, undo, strict }
   *   strict true = 骨架指纹不匹配直接拒绝；false = 按短名交集迁移并警告
   *   ground true = 套用后接地（会改 lastGroundShift）；false = 忠实还原文件里的走位
   */
  applySubject(
    subject,
    { view = null, applyView = true, applyRoot = true, ground = true, undo = true, strict = false } = {},
  ) {
    if (undo) this.history.pushUndo();
    const res = importRigSubject({ hips: this.hips, bindPose: this.bindPose, subject, ground: false, strict, unitComp: this.unitComp });
    if (!res.ok) {
      this.hips.updateMatrixWorld(true);
      return {
        ok: false,
        stage: 'validate',
        errors: res.errors,
        warnings: res.warnings,
        applied: 0,
        missing: res.missing,
        rigMatch: res.rigMatch,
        bindMatch: res.bindMatch,
      };
    }

    const warnings = [...(res.warnings ?? [])];

    /* 接地由控制器记账（lastGroundShift 要进 captureRootTransform → 下次导出的 root） */
    if (ground) this.lastGroundShift = groundPose(this.hips);

    /* 导入的姿态同样过一遍活动域（跨骨架套用 = 修正；同骨架 = 恒等）：
       自检比对的是「文件 → 骨骼」的忠实度（importRigSubject 内已算完），
       限幅与解穿只进 warnings，由上层 toast 出来，不改 ok 语义。
       解穿只动**手臂**（手插进身体 → 沿体表推出 + CCD 重解）；解不掉的照旧只报。 */
    const clampRes = this.clampPoseLimits();
    if (clampRes.changed) warnings.push(summarizeClamp(clampRes.hits));
    const pen = this.resolvePenetration({ report: false });
    this.lastPenetration = pen;
    warnings.push(...this.penWarnings(pen));



    if (applyRoot && subject?.root && this.moveTarget) {
      const p = subject.root.position ?? [0, 0, 0];
      this.moveTarget.position.set(p[0], p[1], p[2]);
      if (Number.isFinite(subject.root.rotationY)) this.moveTarget.rotation.y = subject.root.rotationY;
    }
    if (applyView && view) {
      if (view.camera) this.camera.position.fromArray(view.camera);
      if (view.target) this.orbit.target.fromArray(view.target);
      if (Number.isFinite(view.fov)) {
        this.camera.fov = view.fov;
        this.camera.updateProjectionMatrix();
      }
      this.orbit.update();
    }

    /* 套完骨骼：手里的道具照新骨骼重算握点 / 净空 / 手势（场景套用走这一条） */
    this.onPoseApplied?.();
    this.hips.updateMatrixWorld(true);
    const maxAngleDeg = Number(((res.selfCheck.angle * 180) / Math.PI).toFixed(6));
    const verified = res.selfCheck.angle < 1e-5 && res.selfCheck.pos < 1e-5;
    /* 限幅/穿模的 warnings 必须并进返回值 —— 早先直接 return res.warnings 会把它们整批丢掉。
       注意 warnings 起手就是 [...res.warnings]，这里不要再拼一遍 res.warnings（会重复） */
    return {
      ok: verified,
      stage: verified ? 'applied' : 'verify',
      errors: verified ? [] : [`自检失败：最大角度偏差 ${maxAngleDeg}°，位移偏差 ${res.selfCheck.pos.toFixed(6)}m`],
      warnings,
      rigMatch: res.rigMatch,
      bindMatch: res.bindMatch,
      applied: res.applied,
      missing: res.missing,
      clampHits: clampRes.hits,
      penetration: pen,
      maxAngleDeg,
      maxPos: res.selfCheck.pos,
      boneCount: res.selfCheck.bones,
      groundShift: this.lastGroundShift ?? 0,
      offsetScale: res.offsetScale ?? 1,
    };
  }





  /**
   * 按骨骼短名后缀查找（兼容 mixamorig 前缀与程序化骨架）
   * @returns {THREE.Bone|null}
   */
  findBoneBySuffix(name) {
    let found = null;
    this.hips.traverse((b) => {
      if (!found && b.isBone && (b.name === name || b.name.endsWith(name))) found = b;
    });
    return found;
  }

  /** 序列化 rigData JSON */
  exportRigData() {
    const hip = findHipBone(this.hips);
    return hip ? JSON.stringify(boneToJSON(hip)) : '';
  }

  /** 从 rigData JSON 恢复 */
  importRigData(json) {
    const hip = findHipBone(this.hips);
    if (!hip) throw new Error('未找到髋骨');
    applyBoneTree(hip, JSON.parse(json));
  }

  /** 导入 OpenPose 姿态（BODY_25 JSON） */
  importOpenPose(input, options = {}) {
    this.history.pushUndo();
    const result = importOpenPosePose(this.hips, input, options);
    if (!result.ok) throw new Error(result.error);
    return result;
  }

  /** 导出为 OpenPose 格式 JSON */
  exportOpenPose(options = {}) {
    return exportOpenPosePose(this.hips, options);
  }

  // ════════════════════════════════════════════════════════════
  // 辅助功能：吸附 / 聚焦 / 读数
  // ════════════════════════════════════════════════════════════
  setSnap(enabled) {
    this.snapEnabled = enabled;
    const rad = enabled ? THREE.MathUtils.degToRad(SNAP_DEG) : null;
    if (typeof this.tc.setRotationSnap === 'function') this.tc.setRotationSnap(rad);
    else this.tc.rotationSnap = rad;
    return this.snapEnabled;
  }

  toggleSnap() {
    return this.setSnap(!this.snapEnabled);
  }

  /** 切换 gizmo 坐标系：local ↔ world（对应 ArtCraft transform.toggleSpace） */
  toggleSpace() {
    const next = this.tc.space === 'local' ? 'world' : 'local';
    this.tc.setSpace(next);
    return next;
  }

  /** F 聚焦选中骨骼（对应 ArtCraft pagescene.view.focus） */
  focusSelected() {
    if (!this.selectedSphere) return null;
    const bone = this.selectedSphere.parent;
    bone.getWorldPosition(this._worldPos);
    const dir = this.camera.position.clone().sub(this.orbit.target).normalize();
    this.orbit.target.copy(this._worldPos);
    this.camera.position.copy(this._worldPos).add(dir.multiplyScalar(0.8));
    return bone;
  }

  // ════════════════════════════════════════════════════════════
  // 每帧更新
  // ════════════════════════════════════════════════════════════
  /** 手柄尺寸 = 世界尺寸（随人体显示比例一起缩放，posemy.art 的做法）。
      期望世界半径 = 目标半径（米，身体粗细 × 骨长封顶）× 人物显示缩放；k 换算回球几何的
      局部缩放系数。三处口径修正（探针 scripts/handleScaleProbe.mjs 逐骨读数验证）：
      ① 目标半径每帧现算 —— 半径表随换素体 / 身材形变重测，建手柄时缓存的值属于旧那具身体；
      ② 屏幕下限只对「半径表里没有的骨」兜底 —— 旧写法把世界米下限 `d × 0.012` 和骨局部单位的
         目标比，米制素体（unitComp=1）里 35mm 的下限接管全身小骨 → 绿点全一样大、尺寸随相机
         距离走而不随身体缩放（厘米制素体 target 被 ×100，下限永不生效，所以只有 ybot 正常）；
      ③ k 除以骨自带缩放 —— 球是骨骼子级，glTF 骨架四肢骨常带 0.05 这种 scale，球连被缩掉，
         世界半径只剩目标的几毫米。补偿后世界半径 = 目标值，且随人物缩放走。 */
  updateHandleScale() {
    const geoR = HANDLE_GEO_R_M * this.unitComp;
    for (const s of this.handleSpheres) {
      if (!s.visible) continue;
      const bone = s.userData.bone;
      const r = bone ? this._bodyRadiusOf(bone) : 0;
      const worldR = this._handleWorldR(bone); // 无半径表的那条分支在 _handleWorldR 里，口径只有一处
      s.userData.worldR = worldR;
      s.userData.bodyR = r; // 该处实际采用的表面半径（含父骨继承）—— 调试 / 断言口径要认得
      s.userData.sizeK = r ? this._handleSizeK(bone) : 1;
      s.getWorldPosition(this._worldPos);
      const d = this.camera.position.distanceTo(this._worldPos);
      const target = worldR * this.unitComp; // 期望世界半径（米）→ 骨局部单位
      const base = r > 0 ? target : Math.max(target, d * HANDLE_SCREEN_MIN_M_PER_M);
      const boneLocal = bone && Math.abs(bone.scale.x) > 1e-6 ? Math.abs(bone.scale.x) : 1;
      // 骨骼世界缩放 = 骨自带缩放 × 人物显示缩放 ÷ unitComp，已含显示缩放，
      // 所以 k 只补偿骨缩放；世界半径 = target × 显示缩放 → 随身体缩放（比值 2.0 实测）。
      let k = base / (geoR * boneLocal);
      if (s === this.hoveredSphere) k *= 1.8; // hover 放大反馈
      if (s === this.selectedSphere) k *= 1.5;
      s.scale.setScalar(Math.min(Math.max(k, HANDLE_K_MIN), HANDLE_K_MAX));
    }
  }

  /** 选中骨骼的旋转读数：名称 + 欧拉角 */
  getBoneReadout() {
    if (!this.poseMode || !this.selectedSphere) return null;
    const bone = this.selectedSphere.parent;
    bone.getWorldPosition(this._worldPos);
    this._worldPos.project(this.camera);
    const x = (this._worldPos.x * 0.5 + 0.5) * innerWidth;
    const y = (-this._worldPos.y * 0.5 + 0.5) * innerHeight;
    const e = bone.rotation;
    const deg = (r) => THREE.MathUtils.radToDeg(r).toFixed(1);
    return {
      text: `${bone.name.replace('mixamorig', '')}  X:${deg(e.x)}° Y:${deg(e.y)}° Z:${deg(e.z)}°`,
      x: Math.min(x + 18, innerWidth - 220),
      y: y - 10,
    };
  }

  // ════════════════════════════════════════════════════════════
  // 撤销 / 重做
  // ════════════════════════════════════════════════════════════
  undo() {
    /* 撤销到的那份姿势由 applyPose 自己收口（它末尾会调 onPoseApplied 重握道具），
       这里不要再补一次 —— 返回语句后面那行是死代码 */
    return this.history.undo((data) => this.applyPose(data));
  }

  redo() {
    return this.history.redo((data) => this.applyPose(data));
  }

  // ════════════════════════════════════════════════════════════
  // 测试辅助：模拟一次 IK 拖拽（自动化测试用）
  // ════════════════════════════════════════════════════════════
  simDrag(sphere, dx, dy) {
    const bone = sphere.parent;
    const route = this.resolveIKRoute(bone);
    if (!route) return { ok: false, reason: 'no-ik-route' };

    this.drag.active = true;
    this.drag.bone = bone;
    this.drag.mode = 'ik';
    this.drag.effector = route.effector;
    this.drag.chain = route.chain;
    this.drag.moved = false;
    this.drag.startPose = this.capturePose();

    route.effector.getWorldPosition(this._v1);
    this.camera.getWorldDirection(this._v2);
    this.drag.plane.setFromNormalAndCoplanarPoint(this._v2, this._v1);

    // 目标点：末端沿相机右 / 上方向偏移
    const right = new THREE.Vector3(1, 0, 0).applyQuaternion(this.camera.quaternion);
    const up = new THREE.Vector3(0, 1, 0).applyQuaternion(this.camera.quaternion);
    const tgt = this._v1.clone().addScaledVector(right, dx).addScaledVector(up, dy);

    const before = {};
    for (const b of route.chain) before[b.name] = b.quaternion.clone();

    solveCCD(route.chain, route.effector, tgt, this.hips);

    const after = {};
    for (const b of route.chain) after[b.name] = before[b.name].angleTo(b.quaternion);

    const eff = new THREE.Vector3();
    route.effector.getWorldPosition(eff);
    this.drag.active = false;
    this.onPoseEdited?.(); /* 与真实拖拽一致：触发 AutoKey */
    this.onPoseApplied?.();

    return {
      ok: true,
      chain: route.chain.map((b) => b.name),
      effector: route.effector.name,
      moved: after,
      effDist: eff.distanceTo(tgt),
    };
  }

  /**
   * 释放控制器（切换角色时必须调用）。
   * 构造期在 window 捕获阶段注册了 pointer 监听，不解绑的话，
   * 切换角色后每个历史控制器都会各自响应一次拖拽 → 骨骼被重复旋转。
   */
  dispose() {
    for (const { target, type, fn, capture } of this._bound ?? []) {
      target.removeEventListener(type, fn, capture);
    }
    this._bound = [];

    if (this._unsubscribeTcDragging) {
      this._unsubscribeTcDragging();
      this._unsubscribeTcDragging = null;
    }

    /* 位移 gizmo 与代理对象 */
    if (this.moveGizmo) {
      if (this._unsubscribeMoveDragging) {
        this._unsubscribeMoveDragging();
        this._unsubscribeMoveDragging = null;
      }
      if (this._onMoveChange) {
        this.moveGizmo.removeEventListener('objectChange', this._onMoveChange);
        this._onMoveChange = null;
      }
      disposeTransformControls(this.moveGizmo, this.moveGizmoHelper, this.scene);
      this.moveGizmo = null;
      this.moveGizmoHelper = null;
    }
    if (this.moveProxy) {
      this.scene.remove(this.moveProxy);
      this.moveProxy = null;
    }

    this.deselect();
    this.setHandlesVisible(false);

    disposeTransformControls(this.tc, this.tcHelper, this.scene);
    this.tc = null;
    this.tcHelper = null;

    for (const s of this.handleSpheres) {
      s.parent?.remove(s);
      s.material.dispose();
    }
    this.handleSpheres.length = 0;
    this.handleGeo?.dispose();
    this.handleGeo = null;
    this.hoveredSphere = null;
    this.drag.active = false;
    this.pending.active = false;
    this.pending.sphere = null;
    this.bodyDrag.active = false;
  }
}
