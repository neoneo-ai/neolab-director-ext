import * as THREE from 'three';
import { createScene, LOOKS } from './core/scene.js';
import {
  CHARACTERS,
  CHARACTER_KEYS,
  BUILTIN_CHARACTER_KEYS,
  characterOptions,
  customCharacterKeys,
  loadCustomBodies,
  registerCharacter,
  unregisterCharacter,
  loadCharacter,
  disposeCharacter,
} from './core/character.js';

/* ── 身材形变（P1）──
   形变本体是纯函数（src/core/bodyMorph.js），落到蒙皮网格上要缓存绑定姿态顶点 +
   绑定姿态骨骼锚点（见 src/core/bodyMorphApply.js）；按素体 key 存本机，与自定义素体
   登记簿分开存放 —— 删登记不该悄悄丢掉用户捏的身材，反之亦然。 */
import { createBodyMorphRuntime } from './core/bodyMorphApply.js';
import { isIdentityMorph } from './core/bodyMorph.js';
import { getShape, setShape } from './core/bodyShapeStore.js';
import { createNatupySway } from './core/natupySway.js';
import { rigProfile } from './core/rigProfiles.js';
export { rigProfile };

import { PoseController, exportRigSubject, importRigSubject } from './pose/poseController.js';
import { createPropRuntime, findPropBoneByName } from './core/props.js';
import { createPropPicker } from './core/propPick.js';
import { createPropGizmo } from './core/propGizmo.js';
import { createRefPlanes } from './core/refPlanes.js';
import { DEPLOY_BASE, assetUrl, setAssetBase } from './core/appBase.js';
import { exportOpenPosePose } from './pose/openpose.js';
import {
  MAX_SCENE_RIGS,
  assignRigSubjects,
  buildSceneFile,
  parseSceneFile,
  propSubjectsOf,
  imageSubjectsOf,
  locationSubjectsOf,
  rigSubjectsOf,
  resolveSubjectPoses,
  sceneFileToText,
  summarizeSceneFile,
  validateSceneFile,
} from './pose/sceneFile.js';

import { PRESETS } from './pose/presets.js';
import { gestureBoneEulers, handBoneEulers } from './pose/handPoses.js';
import { checkPropPenetration, detectSelfIntersection, propCapsule } from './pose/selfIntersection.js';


import { boneToJSON, applyBoneTree } from './pose/serialization.js';
import { EXPORT_FORMATS, EXPORT_SIZES, EXPORT_VIEWS, renderClayPose, renderPoseImages } from './export/poseImage.js';
import {
  PREVIEW_DEFAULTS,
  renderVideoFramePasses,
  computeStableCamera,
  createPassEncoders,
  finalizeEncoders,
} from './export/previewVideo.js';
import { createHdriBackground } from './core/hdriBackground.js';
import { createLocationStage } from './core/locationStage.js';
import { createLocationImport } from './ui/locationImport.js';
import { setupUI } from './ui/controls.js';
import { createHostCommands } from './ui/hostCommands.js';
import { applyHostUi, HOST_UI_ATTR } from './ui/hostMode.js';
import { createPanoViewPick } from './ui/panoViewPick.js';
import { createNeoBridge } from './neoBridge.js';

import { createTimelinePanel } from './ui/timelinePanel.js';
import { ClipPlayer, buildBoneIndex } from './timeline/player.js';
import { importCharacterAnimations } from './timeline/animImport.js';
import { trackInsertKeyframe, makeLane, laneTimeAt, laneActiveAt, clipDuration, clipBones, CLIP_EXT, stripPrefix, sampleTrack, sampleClip, makeTrack, migrateClip, POSE_SAME_QUAT_DELTA, recordPoseKey, removePoseKey, poseKeySetEasing, DEFAULT_ANIM_DURATION, floorOf, clipContentEnd, setClipMinDuration } from './timeline/clip.js';
import { quatDelta } from './timeline/quaternion.js';
import { DEFAULT_EASING_KEY, normalizeEasing } from './timeline/easing.js';
import { SCRIPT_FPS, normalizeScript, planFrames, motionPoseAt, applyFacing, applyModify, blendPose, cameraAt, frameCount, propTrackAt, rootTrackAt, calibrateLocomotionBeats } from './timeline/scriptAnim.js';
import { makeMotionClip, makeGlbClip, prepareBakedClip } from './motion/motionClips.js';
import { motionMeta } from './motion/primitives.js';
import { buildRegistry, scanAnimations } from './motion/clipRegistry.js';
import { aimBasis, flightVector, archeryBoneFor } from './core/propKit.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';

/**
 * stage.js — 共享 3D 运行时库入口（从 main.js 库化抽出，行为零变化）。
 *
 * createStage(container, opts) 无头工厂：在给定容器上装配 three.js 舞台（场景 / 素体 /
 * 道具 / 时间轴 / 播放 / 渲染循环），返回控制器（hostRuntime 正式化 + destroy）。
 * opts.ui=true 才接 demo 面板与宿主桥（单机 SPA 用）；默认无头，导演台等消费方直接 import。
 * CSS 不在库里（消费方自带样式）；three 走 peerDependency。
 */
export function createStage(container, userOpts = {}) {
  const stageOpts = { ui: false, debug: false, autoStart: true, ...(userOpts || {}) };
  /* iframe-free 消费方（导演台）：location.href 是宿主页面，DEPLOY_BASE 指不到扩展自带资源；
     opts.assetBase 注入模型/资源基（宿主伺服的前缀）。缺省不设——单机 / pose-ext iframe 行为不变。 */
  if (stageOpts.assetBase) setAssetBase(stageOpts.assetBase);
  let disposed = false;
// ── 1. 基础场景 ──
const { scene, camera, renderer, orbit, group, keyLight, setView,
        applyLook: applyLookBase, getLook, getLookBg, setBgGuard, setBufferScale,
        dispose: disposeScene } =
  createScene(container);

/* 换一次外观记一笔：渲染循环是按需的（见下方 renderDirty），换色不动轨道也不改尺寸，
   不记这一笔就不会重绘 —— 画布姿势节点跟着宿主换深浅时看着像没反应。 */
let lookVersion = 0;
const applyLook = (key) => { const out = applyLookBase(key); lookVersion += 1; return out; };

/* 外观初值：消费方可以钉一套（画布上的姿势节点按宿主深浅给 dark / studio，不跟着默认棚走）。
   缺省不碰 —— createScene 建出来就是 studio 那一套。认不出的键跳过，不替消费方兜底。 */
if (stageOpts.look && LOOKS[stageOpts.look]) applyLook(stageOpts.look);

// ── 1b. 道具运行时（场景文件 v2 的物体层：内置程序化道具 + 本地 GLB 注册表）──
const propRuntime = createPropRuntime({
  scene,
  /* 握姿落骨走 UI 那条通道（controls.js 的 applyGripPose）：面板「挂到骨骼」与换姿势后的重握同一条口径 */
  onGripPose: (pose, opts) => ui?.applyGripPose?.(pose, opts),
});
/** GLB 注册表异步加载：拉不到只剩内置道具（正常状态），拉到后刷新道具下拉框 */
propRuntime.loadRegistry().then(() => ui?.syncPropUI?.());

/* ── 1c. 参考图平面层（场景文件 v2 的 image 主体：对着照片姿势的描图板）──
   独立子树 __refPlanes__，导出参考图时整层隐藏（见 export/poseImage.js 的 EDITOR_ONLY） */
const refPlanes = createRefPlanes({ scene, camera });

/* ── 1d. HDRI 全景背景层（.exr / .hdr 环境贴图当素人的周围环境）──
   与参考图平面是两回事：参考图是「描图板」（编辑器辅助，导出图里排除），
   HDRI 是渲染外观（scene.background 环境球 + scene.environment 环境光），
   进截图也进着色图，但不进场景文件（4K half ≈ 50MB 纹理，远超内嵌上限）。
   接管期间外观切换不碰背景/雾 —— 守卫注册在 core/scene.js 的 applyLook 里。
   地面变透明影子承接板（借 keyLight 投影），素人站在全景地板上而不悬空。 */

/** HDRI 档走位地板：全景「地板」是环境球上的像素、深度随图而定，
 *  下限放到 -1.6m 让用户把素人拖到画面里的落脚处（纯色档还原 0 = 脚不陷棚地） */
const HDRI_MOVE_FLOOR_Y = -1.6;
/** HDRI 档相机视线高度：0.92 是「从棚里俯瞰」，全景档降到 0.35 才能平视环境地板 */
const HDRI_TARGET_Y = 0.35;

const hdriBg = createHdriBackground({
  scene,
  renderer,
  camera,
  lookBg: () => getLookBg(),
  keyLight,
  getRoot: () => active?.holder ?? null,
  onStateChange: (mode) => {
    const hdri = mode === 'hdri';
    controller?.setMoveFloorY?.(hdri ? HDRI_MOVE_FLOOR_Y : 0);
    orbit.target.y = hdri ? HDRI_TARGET_Y : 0.92;
    orbit.maxPolarAngle = hdri ? Math.PI * 0.86 : Math.PI; // 全景档允许俯视到 -55° 俯角以下
    /* 素人是无材质灰模、全景背景是照片级实拍 —— 同框必然不搭：进全景档默认把人物关掉
       （背景 + 物体 + 影子承接板就是画面），切回纯色棚拍档默认开回来。
       要带人拍 / 要摆姿势：点工具栏「人物显」（状态唯一来源在 setSubjectsVisible） */
    setSubjectsVisible(!hdri);
    orbit.update();
  },
});
setBgGuard(() => hdriBg.mode === 'hdri');

/** 换素体 / 多人排布重定位相机后，HDRI 档的视线高度要重新压上（setView 按棚机位写回 0.92） */
function applyHdriView() {
  if (hdriBg.mode !== 'hdri') return;
  orbit.target.y = HDRI_TARGET_Y;
  orbit.update();
}

/* ── 1e. 场地装填层（全景产物 → 彩色点云 __poseSplat__ + 包围盒线框，见 core/locationStage.js）──
   数字全在 core 层（panoramaKit 闸门 / locationCalib 标定），这里只负责接线与写场景文件：
    · 闸门通过的产物才装得进（无锚点 = 1:1 静默落地一律拒收）
    · 标定记录随场景文件导出（kind:'location' 主体，只存标定 + 产物引用，点云不内嵌）
    · 点云只可见于视口：导出参考图按名字整批隐藏（export/poseImage.js 的 EDITOR_ONLY）
   toast 走 late-bound（ui 在 setupUI 之后才有，导入层要提前建） */
const locationStage = createLocationStage({
  scene,
  toast: { show: (msg) => ui?.toast?.show?.(msg) },
});
const locationImport = createLocationImport({
  toast: { show: (msg) => ui?.toast?.show?.(msg) },
  stage: locationStage,
});


// ── 2. 角色实例与控制器（GLB 需异步加载，故启动是异步的）──

/** 场上所有角色：{ id, char, holder, bindPose, pickables } */
let instances = [];
/** 当前选中的角色实例（只有它响应姿势操作） */
let active = null;
let controller = null;
let ui = null;
/** Neo Studio 宿主桥（单机部署恒 null；被 Neo 装进 iframe 时才是桥实例） */
let neoBridge = null;
let nextId = 1;
/* 黑色轮廓（inverted hull 轮廓壳）全场开关：默认关 —— 观感上用处不大，需要时按钮打开 */
let outlineVisible = false;
/* 全场素人显隐：默认显示。**载入 / 切到全景背景时自动关**（素体是无材质灰模，与照片级实拍
   同框不搭 —— 见 hdriBg 的 onStateChange），切回纯色棚拍档自动开回来；
   纯视口外观，不进场景文件 / 姿态数据；隐藏期间退出姿势模式并摘掉拾取，点不中看不见的人 */
let subjectsVisible = true;

/** 材质档：clay（黏土，previz 统一）/ source（保留源 GLB 材质贴图，出片级）。纯视口外观，不进场景文件。 */
let materialMode = "clay";

/** 全局播放头（秒）：所有泳道共享同一条时间轴 */
let globalTime = 0;
/** 全局泳道列表：{ id, instId, name, clipId, start, offset, speed, loop, muted, solo } */
let lanes = [];
let nextLaneId = 1;

/** 多人并排间距（米）：T-pose 臂展约 1.6m，留出余量避免手臂重叠 */
const SPACING = 1.5;

/** clipRegistry 缓存：素体自带动画的元数据行（懒加载，首次 motion/list 时构建） */
let glbRegistryCache = null;
let glbRegistryBuilding = false;
/** 预烘动画清单（lib/public/motion/index.json）：{ clips: [{ file, key, label, group, cyclical, character, duration }] } */
let bakedManifestCache = null;

/** 取预烘动画清单（scripts/bakeMotionClips.mjs 产物）。缺件/失败 → 空清单，不崩。 */
async function fetchBakedManifest() {
  if (bakedManifestCache) return bakedManifestCache;
  try {
    const res = await fetch(assetUrl('/motion/index.json'));
    if (!res.ok) return (bakedManifestCache = { clips: [] });
    bakedManifestCache = await res.json();
  } catch {
    bakedManifestCache = { clips: [] };
  }
  return bakedManifestCache;
}

/**
 * 构建 clipRegistry：扫素体 GLB animations（ybot/soldier）+ 预烘动画清单（motion/index.json），
 * 去重产出元数据行。懒加载 —— 首次调用时构建，之后用缓存。
 */
async function getGlbRegistry() {
  if (glbRegistryCache) return glbRegistryCache;
  if (glbRegistryBuilding) return [];

  glbRegistryBuilding = true;
  try {
    const chars = [];

    /* 1. 扫素体（ybot / soldier）的 GLB animations */
    for (const key of ['ybot', 'soldier']) {
      try {
        const char = await loadCharacter(key);
        if (char?.animations?.length) chars.push(char);
      } catch {
        /* 缺文件 / 加载失败：跳过 */
      }
    }

    let rows = buildRegistry(chars);

    /* 2. 预烘 Mixamo 动画清单（FBX 已离线烘成 .clip.json，运行时不再解析 FBX） */
    const manifest = await fetchBakedManifest();
    /* 预烘版（standardwalk / standardrun）已覆盖 ybot 自带 walk / run —— 隐藏 ybot 行，
       不再让用户为普通走 / 跑切到 ybot（baked 版挂任何 identity-rest 素体） */
    const bakedKeys = new Set((manifest?.clips ?? []).map((e) => e.key));
    if (bakedKeys.has('standard-walk_glb')) rows = rows.filter((r) => r.key !== 'walk_glb');
    if (bakedKeys.has('standard-run_glb')) rows = rows.filter((r) => r.key !== 'run_glb');
    const seen = new Set(rows.map((r) => r.key));
    for (const e of manifest?.clips ?? []) {
      if (!e?.key || seen.has(e.key)) continue;
      seen.add(e.key);
      rows.push({
        key: e.key,
        label: e.label ?? e.key,
        group: e.group ?? '其他',
        cyclical: !!e.cyclical,
        source: e.via === 'm2mr' ? 'video' : 'glb',
        character: e.character ?? e.key,
        duration: Number(e.duration) || 0,
        baked: true, /* 预烘包：显示时不再挂来源尾巴（label 已是中文） */
      });
    }

    glbRegistryCache = rows;
    return glbRegistryCache;
  } finally {
    glbRegistryBuilding = false;
  }
}

let resolveReady;
const ready = new Promise((r) => (resolveReady = r));

/** 收集可点击的黏土网格（排除轮廓壳 / 关节球 / 隐藏网格） */
function collectPickables(root) {
  const out = [];
  root.traverse((o) => {
    if (!o.isMesh || !o.visible) return;
    if (o.name === '__FKHelperSphere__') return;
    if (o.material?.name === '__outline__') return;
    out.push(o);
  });
  return out;
}

/**
 * 新建角色实例。角色根节点挂到 holder 下：多人时只平移/旋转 holder，
 * 不改模型自身的变换，切回单人时也能完整还原。
 */
function makeInstance(char) {
  const holder = new THREE.Group();
  holder.name = `character-${nextId}`;
  holder.visible = subjectsVisible; // 隐藏期间新加的素体也保持隐藏（与全场开关一致）
  holder.add(char.root);
  group.add(holder);
  char.outlines?.forEach((o) => (o.visible = outlineVisible));
  char.applyMaterialMode?.(materialMode); // 新素体沿用当前材质档（source 档带源贴图进来）
  const inst = {

    id: nextId++,
    char,
    holder,
    /* 初始绑定姿态：切走再切回来时，「重置」仍能回到 T-Pose */
    bindPose: boneToJSON(char.hips),
    pickables: collectPickables(char.root),
    /* 动画播放头与可用动画列表（由 mount / switchCharacter 初始化） */
    player: null,
    clips: [],
    /* 身材形变运行时（makeInstance 里建好并接回本机存档；切素体时重建） */
    morph: null,
  };
  /* 形变运行时要等 root 进了 holder 再建：锚点、脚底、胶囊半径都按世界矩阵就位算 */
  mountMorph(inst);
  /* NatuPy 胸部惯性：静止 T-pose 快照（骨骼 rest 位姿 / 网格 rest 顶点）必须此刻取，
     此刻角色还没套 stand 预设。异步确认成年体型后才真正挂 shader / 权重。 */
  inst.natupy = createNatupySway(char);
  return inst;
}


/**
 * 给实例建身材形变运行时，并接回本机为该素体存着的身材。
 *
 * 时序要求：要在 char 装载完、root 进了 holder 之后调用 —— 形变要写顶点、按脚底补
 * root 的竖向位移、重算穿模胶囊半径，这些都要求骨架在世界矩阵里就位。
 * 存档读不到（隐私模式 / Node）= 原样，不报错。
 */
function mountMorph(inst) {
  inst.morph = createBodyMorphRuntime(inst.char);
  if (!inst.morph.supported) return inst.morph;
  const { morph, notes } = getShape(inst.morph.key);
  if (!isIdentityMorph(morph)) {
    const res = inst.morph.apply(morph);
    if (res.ok) notes.push(...res.notes);
  }
  scene.updateMatrixWorld(true);
  if (notes.length) ui?.toast.show(`接回本机身材存档时被夹到边界：${notes.join('；')}`);
  return inst.morph;
}

/**
 * 身材形变的唯一落地点（面板滑杆 / 预设按钮 / 调试钩子共用这一条）。
 *
 * 形变 → 刷新世界矩阵 → 按素体 key 落盘（恒等 = 删条目）。
 * 不碰 holder（那是用户拖的走位）、不记关键帧（P1 只动网格，动画怎么跟随形变是 P2 的事）。
 * 存盘失败不拦预览：预览是本帧真发生过的，只是没存住。
 */
function applyActiveMorph(morphIn) {
  const rt = active?.morph;
  if (!rt) {
    return { ok: false, error: '当前角色没有形变运行时', morph: {}, metrics: null, notes: [], stats: null, soleLiftM: 0 };
  }
  const res = rt.apply(morphIn);
  if (!res.ok) return res;
  scene.updateMatrixWorld(true);
  const saved = setShape(rt.key, res.morph);
  /* stored===false 才是「真没写进去」（无 localStorage / 键名非法 / 配额满）；
     ok===false 也可能只是表里别的素体被手改坏过 —— 那是提示，不是这次没存上 */
  if (saved.stored === false && saved.error) res.notes = [...res.notes, `没存进本机：${saved.error}`];
  /* 身体变粗 / 变细 → 关节手柄尺寸要跟着新半径重算：applyBodyMorph 已按新顶点重度量好半径表 */
  controller?.setBodyRadii(active?.char?.hips?.userData?.bodyRadii ?? null);
  ui?.syncBodyShapeUI?.();
  return res;
}


/** 射线拾取「其他角色」（活动角色的点击处理里调用） */
const _pickRay = new THREE.Raycaster();
const _pickNdc = new THREE.Vector2();
function pickOtherInstance(e, exclude) {
  const rect = renderer.domElement.getBoundingClientRect();
  _pickNdc.set(
    ((e.clientX - rect.left) / rect.width) * 2 - 1,
    -((e.clientY - rect.top) / rect.height) * 2 + 1,
  );
  _pickRay.setFromCamera(_pickNdc, camera);
  for (const inst of instances) {
    if (inst === exclude) continue;
    if (!inst.holder.visible) continue; // 隐藏的素人拾取不到（别点中看不见的人）
    if (_pickRay.intersectObjects(inst.pickables, false).length > 0) return inst;
  }
  return null;
}

/**
 * 并排布局 + 自动取景。
 *  · 单人：沿用该模型自己的机位配置（与原有体验一致）
 *  · 多人：等距排开，统一朝向 +Z（背对镜头的士兵转 180°），
 *          再按总宽/身高把相机拉远，保证所有人都在画面里
 */
function layout() {
  const n = instances.length;
  /* 布局重排 / 裁人 / 空场都要重绘：多人分支靠 orbit.update 标脏，
     单人 setView 与 n=0 空转分支不一定碰 orbit，这里兜底标一次 */
  renderDirty = true;
  if (!n) return;

  instances.forEach((inst, i) => {
    inst.holder.position.x = n > 1 ? (i - (n - 1) / 2) * SPACING : 0;
    inst.holder.position.z = 0;
    const facingBack = n > 1 && (inst.char.cfg.view?.camera?.[2] ?? 1) < 0;
    inst.holder.rotation.y = facingBack ? Math.PI : 0;
  });

  if (n === 1) {
    setView(instances[0].char.cfg.view);
    applyHdriView();
    return;
  }

  const width = SPACING * (n - 1) + 1.0;
  const height = 1.95;
  const center = new THREE.Vector3(0, height / 2, 0);
  const fov = (camera.fov * Math.PI) / 180;
  const distV = height / 2 / Math.tan(fov / 2);
  const distH = width / 2 / (Math.tan(fov / 2) * camera.aspect);
  const dist = Math.max(distV, distH) * 1.45; // 1.45：给顶部工具栏留出空间
  camera.position.copy(center).addScaledVector(
    new THREE.Vector3(0.32, 0.1, 1).normalize(),
    dist,
  );
  orbit.target.copy(center);
  orbit.update();
  applyHdriView();
}

/** 按当前 holder 位置重新取景（多人布局侧车设完走位后调用；不改位置）。 */
function fitCurrentLayout() {
  const n = instances.length;
  if (!n) return null;
  if (n === 1) {
    setView(instances[0].char.cfg.view);
    applyHdriView();
    return { x: instances[0].holder.position.x, z: instances[0].holder.position.z };
  }

  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, sumX = 0, sumZ = 0;
  for (const inst of instances) {
    const p = inst.holder.position;
    minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z);
    sumX += p.x; sumZ += p.z;
  }
  const width = Math.max(maxX - minX, maxZ - minZ, 1) + 1.0;
  const height = 1.95;
  const center = new THREE.Vector3(sumX / n, height / 2, sumZ / n);
  const fov = (camera.fov * Math.PI) / 180;
  const distV = height / 2 / Math.tan(fov / 2);
  const distH = width / 2 / (Math.tan(fov / 2) * camera.aspect);
  const dist = Math.max(distV, distH) * 1.45;
  camera.position.copy(center).addScaledVector(
    new THREE.Vector3(0.32, 0.1, 1).normalize(),
    dist,
  );
  orbit.target.copy(center);
  orbit.update();
  applyHdriView();
  return { x: center.x, z: center.z, width };
}

/**
 * 人物拖拽的让位判定（优先级约定见 src/core/propPick.js 顶部注释）：
 * 道具的射线拾取挂在容器捕获阶段，比 poseController 的 window 捕获 pointerdown 更晚，
 * 所以「这一笔该不该让给道具 / 道具 gizmo」必须由人物这边反问一句。
 * pickAt 命中即选中，正合「点道具 = 选中并出 gizmo」的既有手感；角色挡在道具前面时
 * propPick 的遮挡判定会返回 null → 让给人物。
 */
function characterDragAllowed(e) {
  if (propGizmo.axis || propGizmo.dragging || propPicker.dragging) return false;
  return propPicker.pickAt(e.clientX, e.clientY) == null;
}

/** 用实例的绑定姿态构建控制器（只保留一个活动控制器，避免多份监听抢事件） */
/**
 * 换姿势之后把手重新握进手里的道具（预设 / 场景套用 / 拖拽 / 撤销重做都走这条）。
 *
 * 存在的理由：套姿势 = 骨骼从绑定姿态重灌，手指会被抹回张开；挂点的道具跟着骨头走，
 * 握点与净空照的是**旧**姿势算的那一份 —— 画面就是「棍子穿过张开的手掌」。
 * 这里照新骨骼重算握点 / 净空 / 拉弓量，手指照握姿重新合上（只动道具与手指，骨骼照用户摆的）。
 * 警告照实 toast：姿势把手腕收得合不拢拳，重握照样贴手 —— 说清楚，不假装成功。
 */
function syncGripAfterPose() {
  const hips = (active ? active.char.hips : null) ?? (controller ? controller.hips : null);
  const r = propRuntime.refreshGrips(hips);
  if (r.warnings.length) ui?.toast?.show(r.warnings.join(' ｜ '));
  return r;
}

function buildController(inst, { pose = false, snap = false } = {}) {
  const c = new PoseController({
    scene,
    camera,
    renderer,
    orbit,
    hips: inst.char.hips,
    root: inst.char.root,
    unitComp: inst.char.unitComp,
    bindPose: inst.bindPose,
    /* 位移箭头拖动的目标：角色容器（整体走位） */
    moveTarget: inst.holder,
    /* 场景文件的 rig 段要写清素体身份，导入时才能判定跨骨架迁移 */
    fileContext: { characterKey: inst.char.cfg.key, shape: inst.char.cfg.shape ?? null },
    /* 点击人像进入姿势模式 / 点击空白退出姿势模式时，同步工具栏与模式胶囊 */
    onModeChange: (pose) => {
      ui?.syncModeUI();
      /* 该角色有动画泳道时说明接管规则，避免「进入姿势模式动画停了 / 退出后姿势被盖掉」的困惑 */
      const hasLane = lanes.some((l) => String(l.instId) === String(inst.id));
      if (hasLane && pose) {
        ui?.toast.show(
          '该角色有动画在播：摆姿势期间动画暂停写入，退出姿势模式后动画接管；' +
          '要彻底不让它抢骨骼，就在时间轴静音或删除该泳道',
        );
      }
    },
    /* 拖完一个姿势（FK/IK 松手）→ AutoKey 自动记录全身变化到当前帧 */
    onPoseEdited: () => autoRecordPose(),
    /* 姿态体检的统一出口：越界限幅合成一行 toast（只报不解；自身穿模检测已移除）。
       clampPoseLimits 内部的 onPoseClamped 不再单独出 toast ——
       拖拽 / 预设 / 导入各自已经走 onPoseWarning，双通道会让同一件事弹两次。 */
    onPoseWarning: (text) => ui?.toast.show(text),
    /* 套预设 / 场景 / 拖完一把 / 撤销重做之后：手里的道具照新骨骼重新握（挂点在手骨上的那批）；
       顺带标脏一帧 —— 按需渲染下「套姿势」只改骨骼不碰指针，没有别的脏源
       （矫正键检测对没 morph 的素体不兜底），不标画布停在旧帧等鼠标动才跳变 */
    onPoseApplied: () => { syncGripAfterPose(); renderDirty = true; },
    /* 点击到其他人像 → 切换活动角色 */
    onPickOther: (e) => pickOtherInstance(e, inst),
    onActivateOther: (other) => activate(other, true),
    /* 人物像道具一样可拖：拖身体 = 走位 / Shift 高度 / Alt 转朝向 / Ctrl 缩放（同一套手感）。
       道具优先的门在这里反问，见 characterDragAllowed。 */
    canBodyDrag: (e) => characterDragAllowed(e),
    onBodyMoved: (info) => {
      ui?.syncModeUI?.();
      if (info?.mode === 'yaw') ui?.toast.show(`人物转朝向：${THREE.MathUtils.radToDeg(info.rot).toFixed(0)}°`);
      else if (info?.mode === 'scale') ui?.toast.show(`人物缩放：${info.scale.toFixed(2)}×`);
      else ui?.toast.show(`人物走位：X ${info.pos[0].toFixed(2)} · Z ${info.pos[2].toFixed(2)}`);
    },
  });
  c.setSnap(snap);
  c.setPoseMode(pose);
  return c;
}

/**
 * 切换活动角色：销毁旧控制器 → 为新实例建控制器。
 * pose 省略时沿用当前姿势状态。
 */
function activate(inst, pose = null) {
  if (!inst) return null;
  const nextPose = pose === null ? (controller ? controller.poseMode : false) : pose;
  const snap = controller ? controller.snapEnabled : false;

  if (controller) controller.dispose();
  controller = null;

  active = inst;
  /* 没建过播放器的实例（addMember 新增后首次激活、removeMember 后重新激活、
     点人像切换、批量套姿势 activate 过去）在这里补动画导入 —— 与 mount /
     switchCharacter 同口径；已有播放器的实例保持原 clips 与泳道绑定，不重建 */
  if (!inst.player) {
    const { clips } = importCharacterAnimations(inst.char);
    inst.clips = clips;
    inst.player = new ClipPlayer({ root: inst.char.root, boneIndex: buildBoneIndex(inst.char.root), ease: timelineEase });
  }
  controller = buildController(inst, { pose: nextPose, snap });
  scene.updateMatrixWorld(true);
  ui?.syncModeUI();
  /* 换活动角色 = 物体面板的「挂到骨骼」下拉框要换一副骨架 */
  ui?.syncPropUI?.();
  /* 身材面板同步到该实例的形变运行时（每具身体一份，参数与读数都随实例走） */
  ui?.syncBodyShapeUI?.();
  /* 手势面板同步到该实例的骨架：滑杆读数从这副骨架的手骨量回来 */
  ui?.syncHandUI?.();
  /* 素人隐藏期间切角色（addMember 会 activate(pose=true)）：新控制器沿用隐藏态
     —— 退出姿势模式、摘掉拾取，保证看不见的人进不了姿势模式 */
  if (!subjectsVisible) setSubjectsVisible(false);
  return inst;
}


/* ── 布景预留人位：布景（__blenderSet__）里的实心件足迹之外才是人站的地方。
 *  生成场景时家具之间留了空档；添加 / 套回人物时按这些实心件把 holder 挪到最近空位，
 *  不至于一站就插进桌子 / 边柜里。平片（地毯 / 地板，z 向 ≤ 0.15）不算障碍。 ── */
const SET_ROOT_NAME = "__blenderSet__";

function setSolidBoxes() {
  const root = scene.getObjectByName(SET_ROOT_NAME);
  if (!root) return [];
  const solids = [];
  root.traverse((o) => {
    if (!o.isMesh) return;
    const bb = new THREE.Box3().setFromObject(o);
    if (bb.max.y - bb.min.y > 0.15) solids.push(bb);
  });
  return solids;
}

/** 把某个 holder 从实心足迹里挪到最近空位（还在屋里且没穿模就不动）。 */
function nudgeHolderIntoSet(holder, solids) {
  if (!solids.length || !holder) return;
  const inside = (x, z) =>
    solids.some((b) => x >= b.min.x - 0.35 && x <= b.max.x + 0.35 &&
                       z >= b.min.z - 0.35 && z <= b.max.z + 0.35);
  const room = new THREE.Box3();
  for (const b of solids) room.union(b);
  room.expandByScalar(-1.2);
  const inRoom = (x, z) =>
    x >= room.min.x && x <= room.max.x && z >= room.min.z && z <= room.max.z;
  const cx = holder.position.x, cz = holder.position.z;
  if (inRoom(cx, cz) && !inside(cx, cz)) return;
  for (let r = 0.5; r <= 3.001; r += 0.5) {
    for (let a = 0; a < 8; a++) {
      const t = (a / 8) * Math.PI * 2;
      const nx = cx + Math.cos(t) * r, nz = cz + Math.sin(t) * r;
      if (inRoom(nx, nz) && !inside(nx, nz)) { holder.position.x = nx; holder.position.z = nz; return; }
    }
  }
}

/** 全场素体逐一避让布景实心件（加人 / 套回整场后调一次）。 */
function nudgeAllIntoSet() {
  const solids = setSolidBoxes();
  if (!solids.length) return;
  for (const inst of instances) nudgeHolderIntoSet(inst.holder, solids);
  scene.updateMatrixWorld(true);
}


/** 首次装载：建实例 → 布局取景 → 选中（选择模式） */
async function mount(key) {
  const char = await loadCharacter(key);
  const inst = makeInstance(char);

  /* ── 导入 GLB 内置动画：只入库，不绑定、不建泳道 ──
     默认态 = 纯摆姿势安全。没有泳道 / 没有绑定 clip 时 applyLanes 整帧跳过，
     没有任何东西每帧写骨骼 —— 照片估点、预设、IK 摆好的姿态不会被动画抹掉。
     要动画就在时间轴「选择动画」显式接管（selectAnimation）。 */
  const { clips } = importCharacterAnimations(char);
  inst.clips = clips;
  inst.player = new ClipPlayer({ root: char.root, boneIndex: buildBoneIndex(char.root), ease: timelineEase });

  instances.push(inst);
  layout();
  activate(inst, false);
  /* 默认自然站姿：绑定姿态是 T-pose，一上来摆成 T 字形太 robot；套 stand 让新素体正常站立 */
  controller?.applyPreset('stand');
  return inst;
}

/** 追加一个素体：默认沿用当前活动角色的模型类型，新角色直接选中并进入姿势模式 */
async function addMember(key = active ? active.char.cfg.key : CHARACTER_KEYS[0]) {
  const char = await loadCharacter(key);
  const inst = makeInstance(char);
  instances.push(inst);
  layout();
  activate(inst, true);
  controller?.applyPreset('stand');  // 新素体默认自然站姿，别停在 T-pose
  nudgeAllIntoSet();                 // 布景在场 → 新素体别插进家具
  ui?.setModelSelect(inst.char.cfg.key);
  ui?.syncModeUI();
  ui?.syncSnapUI();
  ui?.toast.show(`已添加素体（共 ${instances.length} 个）`);

  /* 新角色同样从「无动画接管」起步：只入库动画，不建泳道（姿势默认安全） */
  return inst;
}

/** 删除当前活动角色（允许删到空场：不要人物的纯布景镜头用；addMember 可再补） */
function removeMember() {
  if (!instances.length) return false;
  const inst = active ?? instances[0];
  if (inst === active && controller) {
    controller.dispose();
    controller = null;
  }
  /* 先把挂在这副骨架上的物体摘下来：骨骼树要随角色一起 dispose，
     物体留在树里会「列表里有、画面里没有」 */
  const dropped = propRuntime.dropAttachedTo(inst.char.hips);
  /* 形变运行时缓存的是这具身体的绑定姿态顶点 → 随实例一起放掉，别留在内存里 */
  inst.morph?.dispose();
  inst.natupy?.dispose();
  disposeCharacter(inst.char);

  group.remove(inst.holder);
  instances = instances.filter((x) => x !== inst);
  /* 删除该角色的全部泳道 */
  lanes = lanes.filter((l) => String(l.instId) !== String(inst.id));
  if (inst === active) {
    active = null;
    /* 删到空场：没有可接棒的角色，active 留 null（主循环 / 面板都走空守卫） */
    if (instances.length) {
      activate(instances[0], false);
      ui?.setModelSelect(instances[0].char.cfg.key);
    }
  }
  layout();
  ui?.toast.show(`已删除素体（剩余 ${instances.length} 个）${dropped ? ` · 摘下 ${dropped} 个物体` : ''}`);
  return true;
}

/**
 * 批量入库用：把场上素体补足 / 裁到 n 个，并按需把每一槽**换成指定基座**。
 *
 * 与工具栏的「＋添加 / －删除」走同一条路（布局重排、控制器换绑、道具摘挂都在那两条里），
 * 只是调用方是脚本 —— 多出来的素体会连同它挂的物体一起被摘掉。
 * @param {number} n 人数
 * @param {Array<string|null>} keys 可选：从左到右每槽要的基座（打开场景用），null = 该槽不动，
 *   基座载入失败就保留原样并由调用方从返回的 key 里看出来
 * @returns {Promise<Array<{id, key, x}>>} 排好之后的素体清单（从左到右）
 */
async function setMembers(n, keys = null) {
  const wantKeys = Array.isArray(keys) ? keys.slice(0, MAX_SCENE_RIGS) : null;
  const want = Math.max(1, Math.min(MAX_SCENE_RIGS, wantKeys ? wantKeys.length : Math.round(Number(n) || 1)));
  while (instances.length < want) {
    const key = wantKeys?.[instances.length] ?? (active ? active.char.cfg.key : CHARACTER_KEYS[0]);
    try {
      await addMember(key);
    } catch (err) {
      /* 文件里的基座没了（自定义素体被删）→ 退回场上默认，别把整场套用炸掉 */
      ui?.toast?.show(`素体 ${key} 载入失败：${err?.message ?? err}`);
      await addMember(active ? active.char.cfg.key : CHARACTER_KEYS[0]);
    }
  }
  while (instances.length > want) removeMember();
  for (let i = 0; i < want; i += 1) {
    const key = wantKeys?.[i];
    if (!key || instances[i]?.char?.cfg?.key === key) continue;
    await replaceMemberAt(i, key);
  }
  return instances.map((i) => ({ id: i.id, key: i.char.cfg.key, x: i.holder.position.x }));
}

/**
 * 把第 i 槽的素体换成另一个基座（打开场景 = 基座必须照文件里的换）。
 *
 * 沿用 removeMember 的清理口径（挂在这副骨架上的物体先摘、形变运行时与骨架一起释放、
 * 该角色的泳道清掉），再按 mount/addMember 的口径装新角色（含内置动画入库）。
 * 载入失败保留原基座 —— 套用时该槽按原骨架套，调用方从清单里看得出来的。
 * @returns {Promise<boolean>} 真的换了没有
 */
async function replaceMemberAt(i, key) {
  const inst = instances[i];
  if (!inst || inst.char?.cfg?.key === key) return false;
  let char = null;
  try {
    char = await loadCharacter(key);
  } catch (err) {
    ui?.toast?.show(`素体 ${key} 载入失败，保留 ${inst.char.cfg.key}：${err?.message ?? err}`);
    return false;
  }
  const dropped = propRuntime.dropAttachedTo(inst.char.hips);
  if (active === inst) {
    if (controller) {
      controller.dispose();
      controller = null;
    }
    active = null;
  }
  inst.morph?.dispose();
  inst.natupy?.dispose();
  disposeCharacter(inst.char);
  group.remove(inst.holder);
  instances = instances.filter((x) => x !== inst);
  lanes = lanes.filter((l) => String(l.instId) !== String(inst.id));
  const next = makeInstance(char);
  const { clips } = importCharacterAnimations(char);
  next.clips = clips;
  next.player = new ClipPlayer({ root: char.root, boneIndex: buildBoneIndex(char.root), ease: timelineEase });
  instances.splice(Math.min(i, instances.length), 0, next);
  layout();
  activate(next, false);
  ui?.setModelSelect(next.char.cfg.key);
  ui?.syncModeUI?.();
  ui?.syncSnapUI?.();
  if (dropped) ui?.toast?.show(`换基座 ${key}：摘下 ${dropped} 个挂载物体`);
  return true;
}


/* ── 选中项的删 / 复制 / 粘贴（快捷键 D、Delete、Ctrl+C、Ctrl+V 的唯一实现处）──
   复制板只是页面内存里的一份「配方」：不写 localStorage、不进场景文件，也不碰系统剪贴板
   （姿势页被 Neo Studio 用 sandbox 装进 iframe 时没有剪贴板权限）。
   粘贴一律走既有的 addProp / addMember 通路，所以变换与姿势由导出字段逐位还原。 */
/** 复制板内容：{ kind:'prop', propKey, label, transform, attach } 或 { kind:'member', key, label, pose } */
let clipboard = null;
/** 自由物体粘贴时的水平偏移（米）：副本与原件完全重合时看不出多了东西，也就没法再点它 */
const PROP_PASTE_OFFSET_M = 0.3;

/**
 * 删画布上当前选中的一样东西：点中的物体优先，没有物体选中时删当前素体。
 * 只剩一个素体时不删 —— 删空画布会让姿势没有对象，宿主面板的素体数也会打到 0。
 * 返回值告诉调用方要不要吃掉这个按键。
 */
function deleteSelected() {
  const id = selectedPropId();
  if (id && propRuntime.has(id)) {
    propRuntime.removeProp(id);
    propPicker.syncSelection();
    propGizmo.sync(propPicker.selected);
    ui?.propPanel?.select?.(null);
    ui?.syncPropUI?.();
    ui?.toast.show('已删除物体');
    neoBridge?.reportState(hostState());
    return true;
  }
  if (instances.length <= 1) {
    ui?.toast.show('场上只剩一个素体，删不掉（先点选物体再按 D）');
    return false;
  }
  const ok = removeMember();
  if (ok) neoBridge?.reportState(hostState());
  return ok;
}

/**
 * 把选中的东西抄进复制板：物体优先，没有物体选中时抄当前素体（含整份姿势帧）。
 * 返回 false = 画布上没选中任何东西，调用方把按键留给浏览器的常规复制。
 */
function copySelected() {
  const id = selectedPropId();
  if (id && propRuntime.has(id)) {
    /* snapshot 给的就是场景文件口径的那一条：世界变换 + 挂点局部偏移，粘贴时原样喂回 addProp */
    const rec = propRuntime.snapshot().find((s) => s.id === id);
    if (!rec) return false;
    clipboard = { kind: 'prop', propKey: rec.propKey, label: rec.label, transform: rec.transform, attach: rec.attach };
    ui?.toast.show(`已复制「${rec.label}」`);
    return true;
  }
  if (!active || !controller) return false;
  const pose = controller.exportSelfSubject({ withOpenPose: false });
  if (!pose) return false;
  clipboard = { kind: 'member', key: active.char.cfg.key, label: active.char.cfg.label, pose };
  ui?.toast.show('已复制当前素体（含姿势）');
  return true;
}

/**
 * 从复制板放一个新的出来：物体贴着原件往右摆一点并立刻选中（原件原地不动），
 * 素体走 addMember（位置由 layout() 排开），姿势照抄。
 */
async function pasteSelected() {
  const clip = clipboard;
  if (!clip) return false;
  const hips = active ? active.char.hips : null;
  if (clip.kind === 'prop') {
    const transform = { ...clip.transform, position: [...clip.transform.position] };
    if (!clip.attach) transform.position[0] += PROP_PASTE_OFFSET_M;
    /* addProp 认 attach：挂骨骼走「保世界变换 + 写回局部偏移」，挂不上就把副本留在原地自由摆放
       并把原因放进 warnings —— 与套用场景文件走的是同一条路径 */
    const a = clip.attach ? { bone: clip.attach.bone, position: clip.attach.position, quaternion: clip.attach.quaternion } : null;
    const r = await propRuntime.addProp({ propKey: clip.propKey, transform, attach: a, ground: false, hips });
    if (!r.ok) {
      ui?.toast.show(`粘贴失败：${r.error}`);
      return false;
    }
    (r.warnings ?? []).forEach((w) => ui?.toast.show(w));
    /* propPicker.setSelected 只画圈、不发 onSelect（那是给真点中的物体留的），
       所以面板的选中要自己写：不写的话列表框还指着上一个物体 */
    ui?.syncPropUI?.();
    propPicker.setSelected(r.id);
    propGizmo.sync(r.id);
    ui?.propPanel?.select?.(r.id);
    ui?.toast.show(`已粘贴「${clip.label}」（场上 ${propRuntime.count} 个物体）`);
    neoBridge?.reportState(hostState());
    return true;
  }
  try {
    await addMember(clip.key);
  } catch (err) {
    ui?.toast.show(`粘贴失败：${err.message}`);
    return false;
  }
  const r = controller ? controller.applySubject(clip.pose, { view: null }) : null;
  ui?.syncModeUI?.();
  ui?.syncSnapUI?.();
  ui?.toast.show(
    r?.ok
      ? `已粘贴素体（姿势 ${r.applied} 处${(r.missing ?? []).length ? `，缺省 ${r.missing.length} 处` : ''}）`
      : `素体已添加，姿势未套用（${r?.errors?.[0] ?? '控制器未就绪'}）`,
  );
  neoBridge?.reportState(hostState());
  return true;
}

/**
 * 画布上当前选中的物体 id：3D 里点中的（拾取圈）优先，物体面板列表里选的也算 ——
 * 面板的「删除物体」按钮就以那份选中为准，快捷键不该只认拾取圈。
 * 两处都没选中、或指向一个已经不存在的物体 → null，调用方落到当前素体。
 */
function selectedPropId() {
  const picked = propPicker.selected;
  if (picked && propRuntime.has(picked)) return picked;
  const listed = ui?.propPanel?.selected ?? null;
  return listed && propRuntime.has(listed) ? listed : null;
}

/** 全场轮廓壳开关（UI「轮廓」按钮调用；新角色装载时沿用当前状态） */
function setOutlineVisible(on) {
  outlineVisible = !!on;
  for (const inst of instances) inst.char.outlines?.forEach((o) => (o.visible = outlineVisible));
  neoBridge?.reportState(hostState());
}

/**
 * 全场素人显隐开关（UI「素人」按钮 / 调试钩子共用这一条）。
 *
 * 全景模式「只看全景」：人物（含轮廓壳、选中圈、关节球 —— 都是 root 的子级）整体隐去，
 * 物体 / 参考图 / 动画与姿态数据一律不动。隐藏期间退出姿势模式并摘掉控制器拾取
 * （three 的 raycast 不看 visible，摘 list 才真点不中）；恢复显示时原样装回。
 * 纯视口外观：不进场景文件，刷新回默认显示。
 */
function setMaterialMode(mode) {
  materialMode = mode === "source" ? "source" : "clay";
  for (const inst of instances) inst.char.applyMaterialMode?.(materialMode);
  return materialMode;
}

function setSubjectsVisible(on) {
  subjectsVisible = !!on;
  for (const inst of instances) inst.holder.visible = subjectsVisible;
  if (!subjectsVisible && controller) {
    controller.setPoseMode(false);
    controller._pickablesHidden = controller.pickables.slice();
    controller.pickables = [];
  } else if (subjectsVisible && controller?._pickablesHidden) {
    controller.pickables = controller._pickablesHidden;
    controller._pickablesHidden = null;
  }
  ui?.syncModeUI?.();
  return subjectsVisible;
}

/** 切换「当前角色」的模型（多人时只替换活动实例） */
async function switchCharacter(key) {
  if (!active) return null;
  if (active.char.cfg.key === key && controller) return active.char;

  const next = await loadCharacter(key);

  const pose = controller ? controller.poseMode : false;
  const snap = controller ? controller.snapEnabled : false;
  if (controller) {
    controller.dispose();
    controller = null;
  }

  /* 旧骨架要随模型一起销毁 → 先把它骨骼上的物体摘下来（挂点在新骨架上不存在，硬搬会歪） */
  const dropped = propRuntime.dropAttachedTo(active.char.hips);
  active.natupy?.dispose();
  active.natupy = null;
  disposeCharacter(active.char);
  active.holder.remove(active.char.root);
  /* 旧形变随旧骨架作废：运行时里缓存的顶点与锚点属于旧那具身体，留着就是「切了素体、
     滑杆还改着上一具」 */
  active.morph?.dispose();
  active.morph = null;
  active.char = next;

  next.outlines?.forEach((o) => (o.visible = outlineVisible));
  active.bindPose = boneToJSON(next.hips);
  active.pickables = collectPickables(next.root);
  /* 新骨架 = 新形变运行时（锚点、绑定姿态顶点、脚底全部重取），并接回该素体存着的身材 */
  mountMorph(active);


  /* ── 新增：为新模型导入动画并重建播放器（不绑定、不建泳道） ── */
  const { clips } = importCharacterAnimations(next);
  active.clips = clips;
  active.player = new ClipPlayer({ root: next.root, boneIndex: buildBoneIndex(next.root), ease: timelineEase });

  /* 换模型 = 回到「无动画接管」的默认态：旧 clip 随模型一起销毁，
     失效泳道置空，不回填新模型的第一条动画（摆好的姿态不该被新动画盖掉）。 */
  const newIds = new Set(clips.map((c) => c.id));
  let laneInvalidated = false;
  for (const lane of lanes) {
    if (String(lane.instId) === String(active.id) && !newIds.has(lane.clipId)) {
      lane.clipId = null;
      laneInvalidated = true;
    }
  }
  if (laneInvalidated) recomputeDocDuration();

  active.holder.add(next.root);

  layout();
  scene.updateMatrixWorld(true);
  /* NatuPy 静止快照要在套 stand 预设之前取（此时新模型还是 T-pose） */
  active.natupy = createNatupySway(next);
  controller = buildController(active, { pose, snap });
  scene.updateMatrixWorld(true);
  /* 换完基座别停在绑定姿势（T-pose）：非姿势模式自动套自然站姿（与 addMember 同口径）；
     姿势模式里尊重当前模式，不用预设盖关节 */
  if (!pose) controller?.applyPreset('stand');
  ui?.setModelSelect(key);
  ui?.syncModeUI();
  ui?.syncPropUI?.();
  ui?.syncBodyShapeUI?.();
  ui?.syncHandUI?.();
  ui?.toast.show(`已切换素体：${next.cfg.label}${dropped ? ` · 摘下 ${dropped} 个物体（挂点随旧骨架销毁）` : ''}`);

  return active.char;
}

/**
 * 导出姿态参考图（骨架 / 剪影 / 深度 / 法线 / 线稿 / 着色，共 6 张）。
 * 场上所有角色一起出图 —— OpenPose 本身就是多人格式，剪影 / 深度 / 线稿同理。
 * 编辑器辅助物（关节球、gizmo、位移箭头）与参考图平面在导出期间隐藏。
 */
function exportPoseImages({ view = 'front', size = 512 } = {}) {
  if (!controller) return null;
  return renderPoseImages({
    renderer,
    scene,
    camera,
    hipsList: instances.map((i) => i.char.hips),
    /* 道具进画面：不把它们的包围盒算进取景，长武器 / 椅子会被裁在画框外 */
    extras: propRuntime?.objects?.() ?? [],
    hide: [controller.tcHelper, controller.moveGizmoHelper, ...controller.handleSpheres].filter(Boolean),
    view,
    size,
  });
}

/**
 * 干净截图（藏掉编辑器辅助物后取一帧 PNG data URL）。
 * 有 UI 时走 controls.js 那条（它自己负责藏 / 恢复）；无头（iframe-free 消费方）这里藏一遍再取 ——
 * 否则关节球与 gizmo 会进成品图。renderer 建时带 preserveDrawingBuffer，toDataURL 恒有末帧。
 */
function snapshotCanvas() {
  if (ui?.snapshotCanvas) return ui.snapshotCanvas();
  if (!controller) return null;
  const restore = [];
  const hide = (obj) => { if (!obj) return; restore.push([obj, obj.visible]); obj.visible = false; };
  hide(controller.tcHelper);
  hide(controller.moveGizmoHelper);
  (controller.handleSpheres || []).forEach(hide);
  hide(refPlanes.group);
  renderer.render(scene, camera);
  const url = renderer.domElement.toDataURL('image/png');
  restore.forEach(([obj, visible]) => { obj.visible = visible; });
  return url;
}

// ════════════════════════════════════════════════════════════
// 宿主面板 → 画布：动作清单与状态快照
//
// Neo Studio 的「3D 姿势」页不许复刻这份 Three.js 页面（宿主前端无构建、无三方依赖），
// 控件在它那边，动作经 pose:call 进来，由 ui/hostCommands.js 对着下面这份 runtime 落地。
// runtime 一律现读：切素体会换掉 controller、活动实例与整副骨架，缓存句柄一定会过期。
// ════════════════════════════════════════════════════════════

/** 导出视角的中文档名（EXPORT_VIEWS 里没有「侧面」这一档，demo 下拉里那条其实落回当前视角） */
const HOST_VIEW_LABELS = { front: '正面', front34: '正面 3/4', left: '左侧', right: '右侧', back: '背面', current: '当前视角' };

/** 宿主面板要镜像的画布状态（轻量、纯读；不进场景文件，也不进任何存档） */
function hostState() {
  return {
    ready: !!controller,
    model: active ? active.char.cfg.key : null,
    members: instances.length,
    poseMode: controller ? !!controller.poseMode : false,
    snap: controller ? !!controller.snapEnabled : false,
    outline: outlineVisible,
    subjects: subjectsVisible,
    look: getLook(),
    props: propRuntime ? propRuntime.count : 0,
  };
}

/** 换外观（宿主面板下拉）：与工具栏那个按钮同一条路 —— HDRI 接管时只换灯光，背景仍归全景 */
function applyHostLook(key) {
  const applied = applyLook(key);
  if (hdriBg.mode === 'hdri') hdriBg.refresh();
  return applied;
}

const hostRuntime = {
  getController: () => controller,
  getHips: () => (active ? active.char.hips : null),
  getPropRuntime: () => propRuntime,
  /** 场上素体的占地（世界 XZ 包围盒）：prop/add 的空位搜索要吃它 */
  characterFootprints: () => characterFootprints(),
  characterOptions: () => characterOptions(),
  presets: () => Object.entries(PRESETS).map(([key, p]) => ({ key, label: p.label, group: p.group })),
  formats: EXPORT_FORMATS,
  sizes: EXPORT_SIZES,
  views: Object.keys(EXPORT_VIEWS).map((key) => ({ key, label: HOST_VIEW_LABELS[key] ?? key })),
  looks: Object.entries(LOOKS).map(([key, l]) => ({ key, label: l.label })),
  switchCharacter: (key) => switchCharacter(key),
  addMember: (key) => addMember(key),
  removeMember: () => removeMember(),
  exportImages: (opts) => exportPoseImages(opts),
  /* 打开整场（宿主的 scene/apply 动作）：与工具栏「读场景」同一条实现 */
  applySceneFile: (file, opts) => applySceneFile(file, opts),
  snapshot: () => snapshotCanvas(),
  setOutline: (on) => setOutlineVisible(on),
  setSubjects: (on) => setSubjectsVisible(on),
  setLook: (key) => applyHostLook(key),
  syncUI: () => {
    ui?.syncModeUI?.();
    ui?.syncSnapUI?.();
    ui?.syncPropUI?.();
  },
  toast: (msg) => ui?.toast?.show?.(msg),
  /** 动作原语清单（面板的动作词表）：key + 中文 label，模型与下拉都靠这份 */
  motions: () => motionMeta(),
  /** 素体自带动画的元数据行（clipRegistry）：懒加载，首次调用时构建 */
  glbMotions: async () => getGlbRegistry(),
  /** 当前机位基准（镜头枚举围绕它算：轨道里不存相机数值） */
  sceneView: () => captureSceneView(),
  /** 脚本动画：展开成关键帧写进当前角色的自定义动画 */
  scriptApply: (script, opts) => applyScriptAnimation(script, opts),
  /** 逐帧取图前把播放头与镜头落到指定时刻（脚本展开的帧表驱动） */
  applySceneFrame: (time, view) => seekScriptFrame(time, view),
  /** 当前脚本动画的 beats + 时长（anim/frames 的输入；播放头绑的不是脚本 clip 回 null） */
  scriptAnim: () => currentScriptAnim(),
  /** 播放通道：宿主面板的播放键（页面时间轴在宿主模式下收起） */
  playback: () => ({ ...getGlobalTime(), duration: recomputeDocDuration() }),
  setPlayback: (opts) => applyPlayback(opts),
  /** 动作片段：原语或素体动画 → 可复用 Clip 挂到当前角色并接管（motion/clip 动作入口，agent 驱动） */
  addMotionClip: (opts) => addMotionClip(opts),
  /** 当前挂载片段状态（motion/check 的只读校验） */
  currentMotion: () => animStatusOf(active),

  state: hostState,
};

const hostCommands = createHostCommands(hostRuntime);

// ════════════════════════════════════════════════════════════
// 场景文件 v2：整场导出 / 整场套用
//
// 一次导出 = 场上**全部**素体（多人照片 = N 副骨架）+ 全部物体 + 机位，
// 写成一个 3dpose.scene/1 文件 → 库里「1 张照片 = 1 个文件 = 1 张卡片」。
// 套用顺序不能换（都是踩过的坑）：
//   1. 先补足素体数量（addMember 内部会 layout 重排 holder.x）；
//   2. 再按 holder.x 左→右与文件里的 root.x 左→右对号入座；
//   3. 最后写 root —— layout 会覆盖 holder 位置，必须「加完人再排、排完再写」。
// ════════════════════════════════════════════════════════════

/** 当前机位（不依赖控制器：套用后重建控制器也不影响导出） */
function captureSceneView() {
  return { camera: camera.position.toArray(), target: orbit.target.toArray(), fov: camera.fov };
}

/** 实例 ↔ 场景文件里的 rig 主体 id（物体挂点要写主体 id，套用时才知道对哪一副骨架） */
const rigSubjectIdOf = (inst) => (inst ? `rig-${inst.id}` : null);
const instanceOfHips = (hips) => instances.find((i) => i.char.hips === hips) ?? null;
const instanceOfSubjectId = (pairs, subjectId) =>
  instances.find((i) => i.id === pairs.find((p) => p.subject?.id === subjectId)?.targetIndex) ?? null;

/**
 * 把时间轴 clip 烘成 three.AnimationClip（GLTFExporter 写进 glb，Blender 才能渲序列）。
 * 短名→真实骨名走 buildBoneIndex；逐帧姿势走 sampleClip（poseKeys 垫底 + 轨道覆盖）。
 * @returns {object|null} AnimationClip；没内容回 null
 */
function bakeClipToAnimationClip(clip, root, fps = 24) {
  const dur = clipDuration(clip);
  if (!clip || !root || dur <= 0) return null;
  const idx = buildBoneIndex(root);
  const n = Math.max(2, Math.round(dur * fps));
  const times = [];
  const perBone = new Map();
  for (let i = 0; i <= n; i += 1) {
    const t = (dur * i) / n;
    times.push(t);
    const pose = sampleClip(clip, t);
    for (const [short, rec] of Object.entries(pose)) {
      const bone = idx.map[short];
      if (!bone) continue;
      let e = perBone.get(bone.name);
      if (!e) { e = { q: [], p: [] }; perBone.set(bone.name, e); }
      const q = rec.quaternion;
      e.q.push(q ? [q[0], q[1], q[2], q[3]] : [0, 0, 0, 1]);
      const p = rec.position;
      e.p.push(p ? [p[0], p[1], p[2]] : [0, 0, 0]);
    }
  }
  const tracks = [];
  for (const [name, e] of perBone) {
    tracks.push(new THREE.QuaternionKeyframeTrack(`${name}.quaternion`, times, e.q.flat()));
    const flat = e.p.flat();
    let varies = false;
    for (let i = 3; i < flat.length; i += 1) if (Math.abs(flat[i] - flat[i - 3]) > 1e-6) varies = true;
    if (varies) tracks.push(new THREE.VectorKeyframeTrack(`${name}.position`, times, flat));
  }
  if (!tracks.length) return null;
  return new THREE.AnimationClip(clip.name || 'clip', dur, tracks);
}

/**
 * 导出整场 → glb（Blender 交换口径）：相机 + 各角色 holder（蒙皮 + 骨架）进一个 binary glTF。
 * 与场景文件（3dpose.scene/1，JSON 口径）互补 —— 场景文件给本库读回，glb 给 Blender 渲染。
 * 最小闭环只带相机 + 角色；道具 / 动画 clip 后续再补。
 * @returns {Promise<ArrayBuffer>} binary glTF
 */
function exportSceneGLB() {
  return new Promise((resolve, reject) => {
    const targets = [];
    if (camera) targets.push(camera);
    for (const inst of instances) if (inst.holder) targets.push(inst.holder);
    /* 场面完整性：道具根（自由摆放的）+ 地面。挂到骨骼上的道具随 holder 走，不用单列。 */
    if (propRuntime?.group) targets.push(propRuntime.group);
    const ground = scene.getObjectByName('__poseGround__');
    if (ground) targets.push(ground);
    if (!targets.length) { reject(new Error('scene empty')); return; }
    /* 运动：当前绑定的 clip 烘成 AnimationClip 带进 glb，Blender 按帧区间渲序列。 */
    const animations = [];
    const curClip = active?.player?.clip;
    if (curClip && active?.char?.root) {
      const baked = bakeClipToAnimationClip(curClip, active.char.root);
      if (baked) animations.push(baked);
    }
    const exporter = new GLTFExporter();
    exporter.parse(
      targets.length === 1 ? targets[0] : targets,
      (result) => resolve(result),
      (err) => reject(err instanceof Error ? err : new Error(String(err))),
      { binary: true, onlyVisible: true, animations },
    );
  });
}

/**
 * 导出整场 → 场景文件（3dpose.scene/1）。
 * @param {object} o { meta, view, withOpenPose }
 */
function exportSceneFile({ meta = {}, view = null, withOpenPose = true } = {}) {
  const subjects = instances.map((inst, i) =>
    exportRigSubject({
      hips: inst.char.hips,
      bindPose: inst.bindPose,
      rig: {
        characterKey: inst.char.cfg.key,
        shape: inst.char.cfg.shape ?? null,
        unitComp: inst.char.unitComp ?? 1,
      },
      meta: {
        id: rigSubjectIdOf(inst),
        label: inst.char.cfg.label ?? inst.char.cfg.key,
        charKey: inst.char.cfg.key,
        personIndex: i,
        source: inst.poseSource ?? null,
      },
      root: {
        position: inst.holder.position.toArray(),
        rotationY: inst.holder.rotation.y,
        groundShift: inst.groundShift ?? 0,
      },
      derived: withOpenPose ? { openpose: JSON.parse(exportOpenPosePose(inst.char.hips)) } : null,
      absolute: false,
    }),
  );
  const propSubjects = propRuntime.snapshot({
    subjectIdOf: (hips) => rigSubjectIdOf(instanceOfHips(hips)),
  });
  return buildSceneFile({
    meta: {
      /* id / key 必须透传：库是按 meta.id 命名的（poses/<组>/<id>.scene.json + preview/<id>.*.png），
         在这里丢给 buildSceneFile 自动生成，库里就是一堆 scene-xxxx 的随机 id，预览也对不上 */
      id: meta.id ?? null,
      key: meta.key ?? null,
      label: meta.label ?? '未命名场景',
      categories: meta.categories ?? [],
      tags: meta.tags ?? [],
      notes: meta.notes ?? '',
      /* 来源元数据：整场一条（照片估点 → photo3d），每人一条在 subjects[].source */
      source: meta.source ?? active?.poseSource ?? null,
      author: meta.author ?? null,
      imageCount: refPlanes.count(),
    },
    view: view ?? captureSceneView(),
    /* 参考图平面全部写进文件：描图板是这张「照片」的一部分，
       存库再读回来时照片得还在原位 */
    subjects: [...subjects, ...propSubjects, ...refPlanes.exportSubjects(), ...(locationImport.subject() ? [locationImport.subject()] : [])],
  });

}

/**
 * 打开整场（N 副骨架 + M 个物体）：默认**覆盖当前场景** —— 素体裁到文件里的数量、
 * 文件里没有的道具先清掉。连点两次「打开」不会场上一堆重复道具，这就是「打开」的语义。
 * @param {object} file 场景文件
 * @param {object} opts { applyView, addMissing, replace }
 * @returns {Promise<{ ok, stage, rigsApplied, rigsTotal, addedRigs, removedRigs, missingRigs,
 *                     propsApplied, propsTotal, removedProps, warnings, errors, changed }>
 */
async function applySceneFile(file, { applyView = true, addMissing = true, replace = true } = {}) {
  const v = validateSceneFile(file);
  if (!v.ok) {
    return {
      ok: false,
      stage: 'validate',
      errors: v.errors,
      warnings: v.warnings,
      rigsApplied: 0,
      rigsTotal: 0,
      propsApplied: 0,
      propsTotal: 0,
      removedProps: 0,
      removedRigs: 0,
      imagesApplied: 0,
      imagesTotal: 0,
      locationsApplied: 0,
      locationsTotal: 0,
      poseBases: [],
      changed: !!v.changed,
    };

  }
  const warnings = [...v.warnings];
  const errors = [];
  const rigSubjectsFile = rigSubjectsOf(file);
  /* ── 逐基座姿态取用（posesByChar）──
     姿态文件里是骨头局部角度，而角度是那副骨长比例的函数：同一份角度挂到女性/自定义基座上，
     脊柱弯法会变（胸椎占比 +3.4% → 胸腔前顶、腹部内凹）。烘的时候按基座各烘一份，
     套的时候照**槽位当前基座**取用：有对应烘焙姿态就不换基座（用户正在用的身体就是他要的身体），
     没有才回落 legacy bones/root 并切到卡片写的基座（预览与画面对得上）。 */
  /* 基座 key 存在 i.char.cfg.key（素体的配置），实例对象本身没有 .key 这个字段。
     取错字段 = stageKeys 全 undefined → poseForChar 永远拿 null → 逐基座姿态全线失效，
     套卡静默退回 legacy（2026-11-05 冒烟实测：出厂 100 张卡在女性基座上全走 legacy）。 */
  const stageKeys = instances
    .filter((i) => i?.char?.hips)
    .map((i) => ({ key: i.char?.cfg?.key ?? null, x: i.holder.position.x, active: i === active }))
    .sort((a, b) => a.x - b.x || Number(b.active) - Number(a.active))
    .map((o) => o.key);
  const resolved = resolveSubjectPoses({
    subjects: rigSubjectsFile.slice()
      .sort((a, b) => (Number(a?.root?.position?.[0]) || 0) - (Number(b?.root?.position?.[0]) || 0)),
    stageKeys,
  });
  const rigSubjects = resolved.map((r) => r.subject);
  /** 逐槽位的姿态来源记录：byChar = 用了该基座自己的烘焙姿态；legacy = 卡片默认姿态（要换基座） */
  const poseBases = resolved.map((r) => ({ baseKey: r.baseKey ?? null, source: r.source }));
  const propSubjects = propSubjectsOf(file);
  const imageSubjects = imageSubjectsOf(file);

  /* 1. 打开整场 = 覆盖当前场景：道具先清场（文件里没有的不许留在场上，
         连点两次「打开」会场上叠一堆重复道具），素体裁到文件里的数量。
         addMember 内含 layout 重排 → 必须「加完再排、排完再写 root」。
     replace=false 是旧的叠加语义（补素体只加不减、同 id 覆盖、其它道具不动），
     批量脚本逐场叠加拍预览才用它。 */
  const wantRigs = Math.min(rigSubjects.length, MAX_SCENE_RIGS);
  const addedRigs = [];
  let removedRigs = 0;
  let removedProps = 0;
  if (replace) {
    removedProps = propRuntime.count;
    propRuntime.clearAll();
    const rigsBefore = instances.length;
    /* 基座清单按 root.position.x 左→右排（与 assignRigSubjects 的配对同一口径）：
       打开场景 = 场上基座必须照文件里的换，不然「卡片写标准男、画面是 ybot」——
       预览渲染也走这条路，基座不换 = 渲染记录写 bodyMale、图画的是默认素体。
       逐基座姿态命中时 baseKey 就是槽位当前基座 —— 这条路同时是「不换基座」的落点。 */
    const wantKeys = resolved.map((r) => r.baseKey);
    const members = await setMembers(wantKeys.length, wantKeys);
    removedRigs = Math.max(0, rigsBefore - instances.length);
    members.forEach((m, i) => {
      const want = wantKeys[i];
      if (want && m.key !== want) warnings.push(`基座「${want}」载入失败，第 ${i + 1} 槽沿用「${m.key}」`);
    });
  } else {
    while (instances.length < wantRigs && addMissing) {
      const key = resolved[instances.length]?.baseKey ?? active?.char.cfg.key ?? CHARACTER_KEYS[0];
      try {
        const inst = await addMember(key);
        addedRigs.push(inst.id);
      } catch (err) {
        warnings.push(`补素体失败（${key}）：${err?.message ?? err}`);
        break;
      }
    }
  }
  if (rigSubjects.length > MAX_SCENE_RIGS) {
    warnings.push(`场景里有 ${rigSubjects.length} 副骨架，场上最多 ${MAX_SCENE_RIGS} 个素体，多余的忽略`);
  }

  /* 2. 按 x 左→右对号入座（与导出侧 assignPeopleToTargets 同一条约定） */
  const targets = instances
    .filter((i) => i?.char?.hips)
    .map((i) => ({ index: i.id, x: i.holder.position.x, active: i === active }));
  const { pairs, missing } = assignRigSubjects(rigSubjects, targets);
  if (missing > 0) warnings.push(`场上素体不足，${missing} 副骨架没套上`);

  /* 3. 逐副套骨骼 → 写走位 */
  let rigsApplied = 0;
  for (const { subject, targetIndex } of pairs) {
    const inst = instances.find((i) => i.id === targetIndex);
    if (!inst) { errors.push(`${subject.label ?? subject.id}: 找不到目标素体`); continue; }
    const res = importRigSubject({
      hips: inst.char.hips,
      bindPose: inst.bindPose,
      subject,
      /* 位移换单位要照**目标基座**的单位换算（米制 SMPL/MPFB 与厘米制 Mixamo 之间差 100 倍） */
      unitComp: inst.char.unitComp,
      /* 文件里有走位就忠实还原（root 里已含接地下沉后的髋位移），没有才接地 */
      ground: !subject.root,
    });
    if (!res.ok) {
      errors.push(`${subject.label ?? subject.id}: ${res.errors.join('；')}`);
      continue;
    }
    warnings.push(...res.warnings.map((w) => `${subject.label ?? subject.id}: ${w}`));
    if (subject.root) {
      inst.holder.position.fromArray(subject.root.position);
      inst.holder.rotation.y = subject.root.rotationY ?? 0;
      inst.char.hips.updateMatrixWorld(true);
    }
    inst.groundShift = res.groundShift ?? 0;
    rigsApplied += 1;
  }

  /* 4. 物体：同 id 覆盖（addProp 内部会先移除同 id 的旧物体）。
        打开语义（replace）下场上道具已在第 1 步清光 —— 文件里没有的不许留在场上；
        只有旧的叠加语义（replace=false）才「其它物体一律不动」 */
  let propsApplied = 0;
  /* 挂点位移与骨骼位移同源：它是「源骨架自己的局部单位」里的值（worldToBoneLocal 的产物）。
     跨单位基座不换算 = 剑插到 42 米外，人物包围盒被道具拉到几十米 → 预览取景把人框成一粒、
     视口里“没有人”。换算系数 = 目标基座 unitComp ÷ 所挂骨架的源 unitComp。 */
  const subjectByAttachId = (pairs, id) => pairs.find((p) => p.subject?.id === id)?.subject ?? null;
  const attachOffsetScale = (s) => {
    if (!s?.attach) return 1;
    const src = subjectByAttachId(pairs, s.attach.subject);
    const from = Number.isFinite(src?.rig?.unitComp) && src.rig.unitComp > 0 ? src.rig.unitComp : null;
    const inst = instanceOfSubjectId(pairs, s.attach.subject);
    const to = inst?.char?.unitComp;
    if (!from || !Number.isFinite(to) || to <= 0) return 1;
    return Math.abs(from - to) > 1e-9 ? to / from : 1;
  };
  for (const s of propSubjects) {
    const hips = s.attach
      ? (instanceOfSubjectId(pairs, s.attach.subject)?.char?.hips ?? active?.char?.hips ?? null)
      : null;
    const k = attachOffsetScale(s);
    const attach = s.attach
      ? {
          bone: s.attach.bone,
          position: (s.attach.position ?? [0, 0, 0]).map((v) => Number(v) * k),
          quaternion: s.attach.quaternion,
        }
      : null;
    if (k !== 1) warnings.push(`${s.label ?? s.id}: 挂点位移单位换算 ×${Number(k.toFixed(6))}`);
    const r = await propRuntime.addProp({
      propKey: s.propKey,
      id: s.id,
      transform: s.transform,
      attach,
      hips,
      /* 文件里的位置是权威值，不再贴地（贴地会把作者刻意抬起来的物体按回地面） */
      ground: false,
    });
    if (!r.ok) errors.push(`${s.label ?? s.id}: ${r.error}`);
    else {
      warnings.push(...(r.warnings ?? []).map((w) => `${s.label ?? s.id}: ${w}`));
      propsApplied += 1;
    }
  }

  /* 4b. 参考图平面：整层重建（先清后加）。
        参考图是编辑器辅助层，语义与物体不同 —— 物体要「同 id 覆盖、其它不动」，
        参考图是描图板：这张场景照片对着哪几张照片摆的，读回来就该只有那几张 */
  refPlanes.clear();
  const imgRes = await refPlanes.applySubjects(imageSubjects);
  warnings.push(...imgRes.warnings);
  errors.push(...imgRes.errors.map((e) => `参考图：${e}`));
  if (imageSubjects.length > imgRes.applied) {
    warnings.push(`参考图套上 ${imgRes.applied} / ${imageSubjects.length} 张`);
  }

  /* 4c. 场地：只登记标定记录（尺度 / 轴 / 地面），点云不重建 ——
     点云是 6–22MB 的本地产物文件，不进场景文件（与 HDRI 同一口径）。
     这里必须出声：读场景的人以为「房间应该回来了」，实际视口里只有标定记录 */
  const locationSubjects = locationSubjectsOf(file);
  let locationsApplied = 0;
  for (const s of locationSubjects) {
    const r = locationStage.adopt(s);
    if (r.ok) locationsApplied += 1;
    else errors.push(`${s.label ?? s.id}: 场地 ${r.error}`);
  }
  if (locationsApplied) {
    warnings.push(`场地标定记录登记 ${locationsApplied} 份（scale / 轴 / 地面都在）；点云在本地产物文件里，点「场地资产」重选产物目录才进视口`);
  }


  /* 5. 机位 */
  if (applyView && file.view) {
    if (file.view.camera) camera.position.fromArray(file.view.camera);
    if (file.view.target) orbit.target.fromArray(file.view.target);
    if (Number.isFinite(file.view.fov)) {
      camera.fov = file.view.fov;
      camera.updateProjectionMatrix();
    }
    orbit.update();
  }

  scene.updateMatrixWorld(true);
  ui?.syncPropUI?.();
  ui?.syncRefPlaneUI?.();
  ui?.syncLocationUI?.();
  ui?.syncPanoCropUI?.(); // 场景文件里有机位（file.view）→ 框选面板的「现机位」读数要对上

  /* 4d. 打开场景 = 姿势照文件还原：手里的道具照还原出来的骨骼重新握 ——
     文件里的挂点局部矩阵是作者当时那个姿势算的，骨骼一动，那份矩阵就不合身了 */
  const gripRes = syncGripAfterPose();
  warnings.push(...(gripRes.warnings ?? []));

  /* 4e. 布景在场 → 逐素体避让实心件（文件里的走位是按旧布景摆的，新布景可能插进去） */
  nudgeAllIntoSet();

  return {
    ok: errors.length === 0 && rigsApplied > 0,
    stage: errors.length === 0 ? 'applied' : 'partial',
    rigsApplied,
    rigsTotal: rigSubjects.length,
    addedRigs: addedRigs.length,
    removedRigs,
    removedProps,
    missingRigs: missing,
    propsApplied,
    propsTotal: propSubjects.length,
    imagesApplied: imgRes.applied,
    imagesTotal: imageSubjects.length,
    /** 场地：登记下来的标定记录数（点云不进文件，视口装填要重选目录） */
    locationsApplied,
    locationsTotal: locationSubjects.length,
    addedIds: addedRigs,
    /** 逐槽位姿态来源（byChar = 用了该基座自己的烘焙姿态，基座不换；legacy = 卡片默认姿态） */
    poseBases,
    warnings,
    errors,
    changed: !!v.changed,
  };
}



/* ── 2z. 全景框选的「视口框选」控制器（在 three 全景画布里拖框，见 ui/panoViewPick.js）──
   面板上的「视口框选」开关经 setupUI 的 onViewportPick 回调打到这里的 setActive；
   角点数学（射线 → 全景 uv → 框）在 ui/panoViewPick.js + core/panoMath.js，落框交回面板
   （红框与 fov/内参读数都由面板出，这里不重算几何）。
   rotationY 取面板的「全景朝向」—— 与框→机位 / 反查现机位同一份朝向，不在两处各记一份。 */
const panoViewPick = createPanoViewPick({
  domElement: renderer.domElement,
  getCamera: () => camera,
  getOrbit: () => orbit,
  getRotationY: () => ((ui?.panoCropPanel?.info?.()?.rotationYDeg ?? 0) * Math.PI) / 180,
  onCrop: (crop) => ui?.panoCropPanel?.viewPickCrop?.(crop) ?? { ok: false, error: '全景框选面板不可用' },
  /* Esc 撤框要交还的「拖前那一框」：读写都走面板，视口这边不另记一份框 */
  getCrop: () => ui?.panoCropPanel?.info?.()?.crop ?? null,
  onRestoreCrop: (crop) =>
    (crop ? ui?.panoCropPanel?.setCrop?.(crop) : (ui?.panoCropPanel?.clear?.(), { ok: true, crop: null })),
  toast: (msg) => ui?.toast?.show?.(msg),
});

// ── 3. UI 接线（controller 会随切换替换，故以 getter 传入）──

function setupUIEnv() {
  ui = setupUI({
    camera,
    renderer,
    scene,
    orbit,
    getController: () => controller,
    getCharacter: () => (active ? active.char : null),
    characters: CHARACTER_KEYS.map((k) => ({ key: k, label: CHARACTERS[k].label })),
    /* 素体下拉走注册表口径：内置 + localStorage 里的自定义条目（网页导入的产物） */
    getCharacterOptions: () => characterOptions(),
    /* 网页导入不得覆盖内置条目（UI 侧 + 存储层两道保险的 UI 那道） */
    bodyReserved: BUILTIN_CHARACTER_KEYS,
    /* 导入成功 → 运行时注册表 + 素体下拉刷新（不重复写 localStorage：写入在存储层已做） */
    onBodyRegistered: (cfg) => registerCharacter(cfg, { persist: false }),
    /* 删除登记时提示「还有几个实例在用这副模型」 */
    listBodyKeys: () => instances.map((i) => i.char.cfg.key),

    /* ── 身材形变（P1）── 面板只出「参数」，形变落网格与本机存盘都在这两个回调里 */
    getMorphRuntime: () => (active ? active.morph : null),
    onApplyMorph: (morph) => applyActiveMorph(morph),

    /* 素人显隐（全景「只看全景」）：状态落地在 setSubjectsVisible，见上方 */
    onSubjectsVisible: (on) => setSubjectsVisible(on),
    /** 人物按钮文案的唯一真值来源（载入全景会自动关人物，按钮不许自己记状态） */
    getSubjectsVisible: () => subjectsVisible,
    /* 画布上的吸附 / 姿势模式变了 → 回一份状态快照给宿主面板镜像（单机没有桥 = 不发生） */
    onStateChange: () => neoBridge?.reportState(hostState()),


    onSwitchCharacter: switchCharacter,
    onOutlineChange: (on) => setOutlineVisible(on),
    onAddMember: () => addMember(),
    onRemoveMember: removeMember,
    onExportPoseImages: exportPoseImages,
    getAnimStatus: () => animStatusOf(active),
    /* 多人关节套用：场上所有素体（按 holder.position.x 分左右） */
    getPoseTargets: () => instances
      .filter((i) => i?.char?.hips)
      .map((i) => ({ id: i.id, hips: i.char.hips, x: i.holder.position.x, active: i === active })),
    /* 物体面板：道具运行时 + 当前活动骨架的挂点 */
    getPropRuntime: () => propRuntime,
    /* 物体面板的「添加」找空位要吃素体占地 */
    getCharacterFootprints: () => characterFootprints(),
    /* 场地资产面板：导入状态层（选产物 → 闸门 → 装填 → 标定记录，见 ui/locationImport.js） */
    getLocationImport: () => locationImport,

    /* 物体面板上的 移动/旋转/缩放 三档 → 3D gizmo（propGizmo 在本文件中后段创建，回调触发时已就绪） */
    onPropGizmoMode: (mode) => propGizmo.setMode(mode),
    /* 参考图面板：参考图层（上传 / 变换 / billboard / 参考网格） */
    getRefPlanes: () => refPlanes,
    /* HDRI 全景背景：背景层（选 .exr/.hdr → 全景背景 + 环境光 → 全景/纯色来回） */
    getHdriBg: () => hdriBg,
    /* 全景框选面板的「视口框选」开关 → 渲染画布上的拖框控制器（上面 2z 那份） */
    onViewportPick: (on) => panoViewPick.setActive(on),
    getHips: () => (active ? active.char.hips : null),
    onExportSceneFile: (opts) => exportSceneFile(opts ?? {}),
    onApplySceneFile: (file, opts) => applySceneFile(file, opts),
    /* 参考网格对齐用：当前角色脚下的世界位置（holder 就是站在地上的那个人） */
    getAnchor: () => (active ? { x: active.holder.position.x, y: active.holder.position.y, z: active.holder.position.z } : null),
    onSwitchLook: () => {
      const next = getLook() === 'studio' ? 'dark' : 'studio';
      const key = applyLook(next);
      /* HDRI 接管期间外观切换只动灯光/地面/网格（守卫见 core/scene.js），背景仍是全景。
         applyLook 重建了网格对象（新 GridHelper visible 默认 true）→ refresh 再隐一遍 */
      if (hdriBg.mode === 'hdri') hdriBg.refresh();
      const bgNote = hdriBg.mode === 'hdri' ? ' · 灯光已换，背景/地面/雾仍由全景接管' : '';
      ui.toast.show(`外观：${key === 'studio' ? '摄影棚' : '暗色'}${bgNote}`);
      neoBridge?.reportState(hostState());
    },

    /* ── 选中项的删 / 复制 / 粘贴接线（D、Delete、Ctrl+C、Ctrl+V 在 controls.js 里按键）── */
    onDeleteSelection: deleteSelected,
    onCopySelection: copySelected,
    onPasteSelection: pasteSelected,
    hasClipboard: () => clipboard !== null,
  });

  /* ── Neo Studio 宿主桥：只在被 Neo 装进同源 iframe 时存在（单机部署 parent === window → null）。
     桥要的三样能力都是本页已有的：整场序列化 / 套用、干净截图、参考图层贴上。 ── */
  neoBridge = createNeoBridge({
    host: window,
    hooks: {
      exportScene: () => exportSceneFile({}),
      applyScene: (file) =>
        applySceneFile(file).then((r) => {
          ui?.toast?.show(r.ok
            ? `已载入场景（骨架 ${r.rigsApplied}/${r.rigsTotal} · 物体 ${r.propsApplied}/${r.propsTotal}）`
            : `载入场景失败：${(r.errors ?? []).join('；') || r.stage}`);
          neoBridge?.reportState(hostState());
          return r;
        }),
      snapshot: () => ui?.snapshotCanvas?.() ?? null,
      addRefImage: async (subject) => {
        const r = await refPlanes.add(subject);
        if (r.ok) ui?.syncRefPlaneUI?.();
        return r;
      },
      toast: (msg) => ui?.toast?.show?.(msg),
      /* 宿主原生面板：动作从 pose:call 进来，控件显隐由 caps.hostUi 决定（画布上的工具栏要让位） */
      commands: hostCommands,
      onHostUi: (on) => applyHostUi(document, on),
    },
  });

  /* ── 新增：挂载动画时间轴面板 ── */
  const timelineHost = document.getElementById('timelinePanel');
  if (timelineHost) {
    const tlBody = timelineHost.querySelector('.tl-body');
    const tlPanel = createTimelinePanel(tlBody, {
      getPlayer: () => (active ? active.player : null),
      getClips: () => (active ? active.clips : []),
      onSelectClip: (clipId) => selectAnimation(clipId),
      onImport: async () => {
        if (!active) return;
        const { clips } = importCharacterAnimations(active.char);
        active.clips = clips;
        /* 只刷新列表，不接管骨骼；当前绑定的动画若已不在列表里则解绑回摆姿态 */
        const cur = active.player?.clip;
        if (cur && !clips.some((c) => c.id === cur.id)) {
          for (const lane of lanes) {
            if (String(lane.instId) === String(active.id)) lane.clipId = null;
          }
          active.player?.bind(null);
          recomputeDocDuration();
        }
        ui?.toast.show(`已刷新 ${clips.length} 条内置动画（动画未接管骨骼，选动画才接管）`);
      },
      getBoneChannels: () => {
        if (!active?.player) return [];
        return Object.keys(active.player.boneIndex.map).map((bone) => ({
          bone,
          channels: ['position', 'quaternion'],
        }));
      },
      /* 姿势模式当前选中的关节（点击/拖动人体球）→ 轨道骨骼 key；未选中返回 null */
      getSelectedBone: () => {
        const sphere = controller?.selectedSphere;
        if (!sphere || !active?.player) return null;
        for (const [key, obj] of Object.entries(active.player.boneIndex.map)) {
          if (obj === sphere.parent) return key;
        }
        return null;
      },
      onRecordKeyframe: recordKeyframe,
      /* ── 自定义动画：新建 / 导出 / 导入 / 删除 ── */
      onNewClip: () => {
        const clip = addCustomAnimation();
        if (clip) {
          ui?.toast.show(
            `已新建「${clip.name}」：底板 ${floorOf(clip.minDuration).toFixed(1)} 秒 · 拖刻度尺到想要的时间，再逐帧记录姿势`,
          );
        }
        return clip;
      },
      onExportClip: (clipId) => exportAnimation(clipId ?? active?.player?.clip?.id),
      onImportClip: (text) => {
        const r = importAnimationText(text);
        if (r.ok) ui?.toast.show(`已导入 ${r.count} 条动画`);
        else ui?.toast.show(`导入失败：${r.error}`);
        return r;
      },
      onRemoveClip: (clipId) => {
        const ok = removeAnimation(clipId);
        if (ok) ui?.toast.show('已删除动画');
        return ok;
      },
      /* ── 底板时长：时间轴能拖多远由它决定（录制只顶长，缩短要显式） ── */
      getClipSpan: (clipId) => getClipSpan(clipId),
      onSetClipDuration: (clipId, seconds) => {
        const r = setClipDuration(clipId, seconds);
        if (!r.ok) ui?.toast.show(`底板没改动：${r.error}`);
        return r;
      },
      onTrimClipFloor: (clipId) => {
        const r = trimClipFloor(clipId);
        if (!r.ok) ui?.toast.show(`底板没改动：${r.error}`);
        return r;
      },
      toast: ui.toast,
      /* ── 泳道管理 ── */
      getLanes: () => lanes,
      getLaneClips: () => getLaneClips(),
      getGlobalTime: () => getGlobalTime(),
      onAddLane: (opts) => addLane(opts),
      onRemoveLane: (laneId) => removeLane(laneId),
      onUpdateLane: (laneId, updates) => updateLane(laneId, updates),
      onSeekGlobal: (time) => seekGlobalTime(time),
      onSetGlobalPlaying: (playing) => setGlobalPlaying(playing),
      onSetGlobalLoop: (loop) => setGlobalLoop(loop),
      onSetGlobalSpeed: (v) => setGlobalSpeed(v),
      /* 全身记录 / AutoKey / 姿势库关键帧 */
      /* 全身记录 / AutoKey / 姿势库关键帧：分流语义见 recordCanvasPose
         （自建动画 → K 帧；带逐骨轨道的底片 → 覆盖帧） */
      onRecordPose: () => recordCanvasPose(),
      /* 整体姿势关键帧（K 帧）：一次记录整副骨架的绝对局部变换 */
      onRecordPoseKey: (time) => recordPoseKeyframe(time),
      onRemovePoseKey: (index) => removePoseKeyframe(index),
      onSetPoseKeyEasing: (index, easing) => setPoseKeyEasing(index, easing),
      /* 默认曲线（曲线兜底）：面板下拉与 main 的唯一真相源 */
      getTimelineEase: () => timelineEase,
      onSetTimelineEase: (ease) => setTimelineEase(ease),
      onToggleAutoKey: () => setAutoKey(!autoKeyEnabled),
      getAutoKey: () => autoKeyEnabled,
      getPresetList: () =>
        Object.entries(PRESETS).map(([key, p]) => ({ key, label: p.label, group: p.group })),
      onPresetKeyframe: (key, step) => applyPresetAsKeyframe(key, step),
    });
    ui.timelinePanel = tlPanel;
  }
}

/** 全局播放状态：加载后默认暂停（按 ▶ 才开始推进主播放头） */
let isPlaying = false;
/** 全局循环：主播放头走完总时长后回到开头 */
let globalLoop = true;
/** 全局倍率：作用于主播放头推进速度 */
let globalSpeed = 1;

/* ── 关键帧记录（面板与测试钩子共用） ── */

/**
 * 把指定骨骼当前的局部变换记为该动画在 time 秒处的关键帧。
 * time 是 clip 的局部时间（不是全局播放头）；姿势模式下 player.time 持续
 * 跟踪播放头，面板直接传它即可。
 *
 * @param {string} bone 骨骼短名
 * @param {'position'|'quaternion'} channel
 * @param {number} [time] clip 局部时间
 * @param {object} [opts]
 * @param {object|string|null} [opts.easing] 该帧曲线；缺省用全局默认曲线 timelineEase
 */
function recordKeyframe(bone, channel, time = currentClipTime(active), opts = {}) {
  if (!active?.player || !active.player.clip) return false;
  const p = active.player;
  const boneObj = p.boneIndex.map[bone];
  if (!boneObj) return false;
  if (!Number.isFinite(time)) return false;

  /* 读取当前骨骼的局部变换值 */
  let value;
  if (channel === 'position') {
    value = [boneObj.position.x, boneObj.position.y, boneObj.position.z];
  } else if (channel === 'quaternion') {
    value = [boneObj.quaternion.x, boneObj.quaternion.y, boneObj.quaternion.z, boneObj.quaternion.w];
  } else {
    return false;
  }

  const clip = p.clip;
  const trackIdx = clip.tracks?.findIndex((t) => t.bone === bone && t.channel === channel) ?? -1;

  /* 重复值检测：FK 摆姿势只改旋转、不改四肢骨骼的局部 position——
     用户很容易在 position 通道记下一串一模一样的关键帧（动画"不动"的元凶）。
     新帧与最近邻时刻的帧值完全相同时跳过写入并提示换 quaternion。
     旋转用 quatDelta 判同（q 与 -q 是同一个旋转，逐分量比较会误判）。 */
  if (trackIdx >= 0) {
    const tr = clip.tracks[trackIdx];
    const keys = tr.keys ?? [];
    let best = -1;
    let bestDiff = Infinity;
    for (let i = 0; i < keys.length; i++) {
      const diff = Math.abs(keys[i].time - time);
      if (diff < bestDiff) {
        bestDiff = diff;
        best = i;
      }
    }
    /* time 几乎相同的帧走「覆盖」语义，不做重复判断 */
    if (best >= 0 && bestDiff > 1e-4) {
      const prev = keys[best].value;
      const same = channel === 'quaternion'
        ? quatDelta(prev, value) < POSE_SAME_QUAT_DELTA
        : prev.every((n, i) => Math.abs(n - value[i]) <= 1e-4);
      if (same) {
        ui?.toast.show(
          channel === 'position'
            ? `${bone}.position 和已有关键帧完全相同——FK 摆姿势只改旋转，请把通道切到 quaternion 再录`
            : `${bone}.${channel} 在 ${time.toFixed(2)}s 与最近关键帧相同，已跳过`,
        );
        return false;
      }
    }
  }

  /* 曲线：显式给了用显式的，否则取全局默认曲线（doc.ease 语义） */
  const easing = opts.easing !== undefined ? opts.easing : timelineEase;

  if (trackIdx >= 0) {
    /* 已有轨道：插入 / 覆盖该时刻关键帧（关键帧自带值与曲线，不存在平行数组错位） */
    clip.tracks[trackIdx] = trackInsertKeyframe(clip.tracks[trackIdx], time, value, { easing });
  } else {
    /* 新建轨道：仅一条关键帧 */
    clip.tracks = clip.tracks ?? [];
    clip.tracks.push(makeTrack({ bone, channel, keys: [{ time, value, easing }] }));
  }

  /* 刷新 clip 时长 = 各轨道末尾关键帧的最大值 */
  clip.duration = clipDuration(clip);

  /* 重新绑定到播放器，让新关键帧立即生效 */
  p.bind(clip);
  ui?.toast.show(`已记录 ${bone}.${channel} @ ${time.toFixed(2)}s`);
  return true;
}

/* ── 全身记录 / AutoKey / 姿势库关键帧 ── */

/**
 * 全局默认曲线（ArtCraft 的「默认曲线」语义，等价于时间轴文档的 doc.ease）：
 * 关键帧没显式指定曲线时跟随它。导入 / 记录 / 姿势帧都从这里取兜底。
 */
let timelineEase = DEFAULT_EASING_KEY;
function setTimelineEase(ease) {
  timelineEase = normalizeEasing(ease) ?? DEFAULT_EASING_KEY;
  /* 已绑定的播放器立刻按新兜底曲线采样（下一帧 tick 生效） */
  for (const inst of instances) inst.player?.setEase?.(timelineEase);
  return timelineEase;
}
function getTimelineEase() {
  return timelineEase;
}

/** AutoKey：拖完姿势自动记录（默认开，仅姿势模式生效） */
let autoKeyEnabled = true;
function setAutoKey(on) {
  autoKeyEnabled = !!on;
  return autoKeyEnabled;
}
function getAutoKey() {
  return autoKeyEnabled;
}

/** 绑定姿态（T-Pose）映射：短名 → { p, q }，作为「无轨道骨骼」的基线 */
function bindMapOf(inst) {
  if (inst._bindMap) return inst._bindMap;
  const map = new Map();
  const walk = (node) => {
    const key = stripPrefix(node.name);
    if (key) map.set(key, { p: node.position.slice(), q: node.quaternion.slice() });
    for (const c of node.children ?? []) walk(c);
  };
  if (inst.bindPose) walk(inst.bindPose);
  inst._bindMap = map;
  return map;
}

/**
 * 「当前帧动画基线」：clip 在该时刻采样出的局部变换；骨骼没有轨道时回落到绑定姿态。
 * 全身记录拿它做 diff —— 不依赖骨骼此刻长什么样，所以拖进度条/切帧/新建动画
 * 都不会污染基线（旧实现会在 seek 后把「当前姿势」当成基线，导致首次记录误报一致）。
 */
function animationBaseline(inst, time) {
  const p = inst?.player;
  const clip = p?.clip;
  const bind = bindMapOf(inst);
  const out = new Map();
  if (!p || !clip) return out;
  const byBone = new Map();
  for (const t of clip.tracks ?? []) {
    if (!byBone.has(t.bone)) byBone.set(t.bone, {});
    byBone.get(t.bone)[t.channel] = t;
  }
  for (const key of Object.keys(p.boneIndex.map)) {
    const tracks = byBone.get(key) ?? {};
    const b = bind.get(key);
    let pv = b ? b.p.slice() : null;
    let qv = b ? b.q.slice() : null;
    if (tracks.position) {
      const buf = new Array(3).fill(0);
      sampleTrack(tracks.position, time, buf);
      pv = buf;
    }
    if (tracks.quaternion) {
      const buf = new Array(4).fill(0);
      sampleTrack(tracks.quaternion, time, buf);
      qv = buf;
    }
    if (!pv && !qv) continue;
    out.set(key, { p: pv, q: qv });
  }
  return out;
}

/** 当前播放头在指定实例泳道里的 clip 局部时间（钳制、不回绕：记录落点 = 可见播放头位置） */
function currentClipTime(inst) {
  if (!inst?.player) return 0;
  const lane = lanes.find((l) => String(l.instId) === String(inst.id));
  if (!lane) return Math.max(0, inst.player.time || 0);
  let local = laneTimeAt(lane, globalTime);
  if (local === null) local = 0;
  const dur = inst.player.clip?.duration ?? 0;
  /* 记录用时间不取模：取模会把「播放头已超过时长」的落点绕回 0，覆盖第 1 帧 */
  if (dur > 0) local = Math.min(local, dur);
  return Math.max(0, local);
}

/** 向 clip 写入某骨骼某通道在 time 的关键帧（无轨道则新建） */
function upsertTrackKeyframe(clip, bone, channel, time, value, easing = timelineEase) {
  const idx = clip.tracks.findIndex((t) => t.bone === bone && t.channel === channel);
  if (idx >= 0) clip.tracks[idx] = trackInsertKeyframe(clip.tracks[idx], time, value, { easing });
  else clip.tracks.push(makeTrack({ bone, channel, keys: [{ time, value, easing }] }));
}

/**
 * 全身记录：把与「动画基线快照」有差异的所有骨骼一次性写入关键帧
 * （position / quaternion 两通道按需）。一次点击 = 保存整个姿势。
 */
function recordPoseKeyframes(time = currentClipTime(active)) {
  if (!active?.player || !active.player.clip) return false;
  if (!Number.isFinite(time)) return false;
  const p = active.player;
  const clip = p.clip;
  clip.tracks = clip.tracks ?? [];
  /* 基线 = clip 在当前时刻的采样值（无轨道的骨骼回落绑定姿态），与骨骼此刻样子无关 */
  const snap = animationBaseline(active, time);

  let count = 0;
  for (const [key, obj] of Object.entries(p.boneIndex.map)) {
    const base = snap.get(key);
    if (!base) continue;
    const curP = [obj.position.x, obj.position.y, obj.position.z];
    const curQ = [obj.quaternion.x, obj.quaternion.y, obj.quaternion.z, obj.quaternion.w];
    const pChanged = !!base.p && curP.some((v, i) => Math.abs(v - base.p[i]) > 1e-4);
    const qChanged = !!base.q && quatDelta(base.q, curQ) > 1e-6;
    if (!pChanged && !qChanged) continue;
    if (pChanged) upsertTrackKeyframe(clip, key, 'position', time, curP);
    if (qChanged) upsertTrackKeyframe(clip, key, 'quaternion', time, curQ);
    count += 1;
  }

  if (!count) {
    ui?.toast.show('姿势与当前帧动画一致，没有需要记录的骨骼');
    return false;
  }
  clip.duration = clipDuration(clip);
  p.bind(clip);
  ui?.toast.show(`已记为覆盖帧 @ ${time.toFixed(2)}s（${count} 根骨骼，逐骨轨道会盖住 K 帧）`);
  return true;
}

/** AutoKey 入口：拖拽结束后自动记录当前姿势（分流见 recordCanvasPose） */
function autoRecordPose() {
  if (!autoKeyEnabled) return;
  if (!controller?.poseMode || !active) return;
  if (!active.player?.clip) return;
  recordCanvasPose();
}

/* ── 整体姿势关键帧（K 帧，clip.poseKeys）──
   与「全身记录」的分工：
   · recordPoseKeyframes = 逐骨骼通道关键帧（精确到单骨单通道，覆盖层）
   · recordPoseKeyframe  = 整副骨架在某一时刻的绝对局部变换（垫底层）
   两者共用同一条播放头，采样时骨骼级覆盖姿势级（clip.sampleClip / ClipPlayer.apply）。 */

/** 采集整副骨架当前的绝对局部变换（K 帧的 pose 形状） */
function captureSkeletonPose(player) {
  const pose = {};
  for (const [key, obj] of Object.entries(player?.boneIndex?.map ?? {})) {
    pose[key] = {
      position: [obj.position.x, obj.position.y, obj.position.z],
      quaternion: [obj.quaternion.x, obj.quaternion.y, obj.quaternion.z, obj.quaternion.w],
    };
  }
  return pose;
}

/**
 * 记录一条整体姿势关键帧（K 帧）。重复姿势自动跳过（与相邻 K 帧相同 = 没变化）。
 *
 * @param {number} [time] clip 局部时间
 * @param {object} [opts]
 * @param {object|string|null} [opts.easing] 该帧曲线；缺省用默认曲线 timelineEase
 * @param {boolean} [opts.force] true = 跳过重复检测
 */
function recordPoseKeyframe(time = currentClipTime(active), opts = {}) {
  if (!active?.player || !active.player.clip) return false;
  if (!Number.isFinite(time)) return false;
  const p = active.player;
  const clip = p.clip;
  const res = recordPoseKey(clip, time, captureSkeletonPose(p), {
    easing: opts.easing ?? timelineEase,
    force: opts.force,
  });
  clip.poseKeys = res.clip.poseKeys;
  clip.duration = clipDuration(clip);
  p.bind(clip);
  ui?.toast.show(res.added ? `已记录姿势帧 @ ${time.toFixed(2)}s${res.reason ? `（${res.reason}）` : ''}` : res.reason);
  return res.added;
}

/**
 * 画布姿势记录的分流入口 —— 时间轴的「⏺ 记录姿势（全身）」「⚡ AutoKey」「🎬 套姿势并记录」全走这里。
 *
 * 为什么要分流（分层语义，改记录行为前必读）：
 *   · K 帧（clip.poseKeys）＝ 整副骨架在某一时刻的绝对局部变换，是**垫底层**；
 *   · 逐骨骼轨道（clip.tracks）＝ 数据 / 回放层，采样时**覆盖** K 帧
 *     （见 clip.sampleClip / ClipPlayer.apply：骨骼级优先于姿势级）。
 *   于是：
 *     - 自建动画（没有逐骨轨道）→ 记 K 帧就是最终结果，写 K 帧；
 *     - 带逐骨轨道的动画（内置 GLB / 导入的「底片」）→ K 帧会被轨道逐帧盖回，
 *       记 K 帧＝看不出效果；这类底片只能写**覆盖帧**（逐骨通道关键帧）。
 *   时间轴 UI 已不提供逐骨骼编辑，画布是唯一的骨架编辑面，这个入口必须自己选对层。
 *
 * @param {number} [time] clip 局部时间
 * @returns {boolean} 是否写入成功
 */
function recordCanvasPose(time = currentClipTime(active)) {
  const clip = active?.player?.clip;
  if (!clip) return false;
  if ((clip.tracks?.length ?? 0) > 0) return recordPoseKeyframes(time); /* 底片：写覆盖帧 */
  return recordPoseKeyframe(time); /* 自建动画：写 K 帧 */
}

/** 删除一条整体姿势关键帧 */
function removePoseKeyframe(index) {
  if (!active?.player?.clip) return false;
  const clip = active.player.clip;
  try {
    clip.poseKeys = removePoseKey(clip, index).poseKeys;
  } catch (err) {
    ui?.toast.show(err.message);
    return false;
  }
  clip.duration = clipDuration(clip);
  active.player.bind(clip);
  ui?.toast.show(`已删除姿势帧 #${index}`);
  return true;
}

/** 设置整体姿势关键帧的曲线 */
function setPoseKeyEasing(index, easing) {
  if (!active?.player?.clip) return false;
  const clip = active.player.clip;
  try {
    clip.poseKeys = poseKeySetEasing(clip, index, easing).poseKeys;
  } catch (err) {
    ui?.toast.show(err.message);
    return false;
  }
  active.player.bind(clip);
  return true;
}

/** 姿势库关键帧：套用预设 → 追加/记录到当前帧 → 播放头前进 step 秒
 *  追加语义：已有帧时记在「末帧 + step」，连点姿势 = 依次往后排，不会绕回 0 覆盖第 1 帧 */
function applyPresetAsKeyframe(key, step = 0.5) {
  if (!active?.player?.clip) {
    ui?.toast.show('请先选择或新建一条动画');
    return false;
  }
  if (!controller?.applyPreset(key)) {
    ui?.toast.show('预设不存在：' + key);
    return false;
  }
  const clip = active.player.clip;
  const lane = lanes.find((l) => String(l.instId) === String(active.id));
  const stepSec = Math.max(0.05, Number(step) || 0.5);
  /* 已有帧（覆盖帧或 K 帧）= 追加到末尾之后；空动画 = 从 0 开始 */
  const hasFrames = (clip.tracks?.length ?? 0) > 0 || (clip.poseKeys?.length ?? 0) > 0;
  const time = hasFrames ? (clip.duration || 0) + stepSec : 0;
  const ok = recordCanvasPose(time);
  if (ok) {
    /* 播放头停在「刚记录的帧之后」，下一次点击继续往后排 */
    const start = lane?.start || 0;
    seekGlobalTime(start + time + stepSec);
  }
  return ok;
}

/* ── 自定义动画：新建 / 删除 / 序列化 / 导入 ── */

let customSeq = 0;

/** 新建一条空白自定义动画，把当前角色与它的泳道切过去；泳道 start 对齐播放头，局部时间从 0 开始 */
function addCustomAnimation(name = null) {
  if (!active || !active.player) return null;
  customSeq += 1;
  const clip = {
    id: `custom-${Date.now().toString(36)}-${customSeq}`,
    name: name || `自定义动画 ${customSeq}`,
    /* 底板 5 秒：空动画也要让时间轴有得拖（时长 0 时可视跨度只剩 1 帧，
       播放头拖不出去 → 关键帧录不到新时刻 → 时长永远长不起来） */
    minDuration: DEFAULT_ANIM_DURATION,
    duration: DEFAULT_ANIM_DURATION,
    tracks: [],
    custom: true,
  };
  active.clips = active.clips ?? [];
  active.clips.push(clip);
  active.player.bind(clip);

  const existing = lanes.find((l) => String(l.instId) === String(active.id));
  if (existing) {
    /* 授权新动画一律从 0 开始：泳道 start=0 + 播放头归零。
       否则 start>0 时全局循环会有一段「播放头在泳道之前」的死区，角色冻结。 */
    updateLane(existing.id, { clipId: clip.id, start: 0, offset: 0, loop: true, muted: false });
    active._laneId = existing.id;
  } else {
    const lane = addLane({ instId: String(active.id), clipId: clip.id, start: 0, loop: true });
    if (lane) active._laneId = lane.id;
  }
  /* 新建动画进入「暂停」状态：避免播放头自己在空动画上往前跑，
     让用户从 0 帧开始、每一步记录都落在预期的位置 */
  isPlaying = false;
  seekGlobalTime(0);
  return clip;
}

/** 删除当前角色的一条动画；泳道与播放器自动改绑到剩余的第一条 */
function removeAnimation(clipId) {
  if (!active || !clipId) return false;
  const idx = (active.clips ?? []).findIndex((c) => c.id === clipId);
  if (idx < 0) return false;
  const fellBack = active.clips[idx]?.name ?? clipId;
  active.clips.splice(idx, 1);
  /* 删掉的不回填下一条：删除动画不该把骨骼交给另一条动画，角色回到纯摆姿势 */
  for (const l of lanes.filter((l) => l.clipId === clipId)) {
    updateLane(l.id, { clipId: null });
  }
  if (active.player?.clip?.id === clipId) active.player.bind(null);
  recomputeDocDuration();
  ui?.toast?.show(`已删除动画「${fellBack}」（该角色未接管动画，回到纯摆姿势）`);
  return true;
}

// ════════════════════════════════════════════════════════════
// LLM 脚本动画：动作意图（走路 / 挥手 / 鞠躬）→ 当前角色的一条自定义动画
//
// 展开口径见 src/timeline/scriptAnim.js：预设 / 库姿态 = 静态源（只写末尾一帧，曲线靠 easing），
// 动作原语 = 曲线已烘进姿态的密帧（密帧之间一律 linear）。
// 这里只把「姿态形状」落到骨架并记成关键帧，限幅 / 解穿 / 接地一律走 applyPresetShape
// 与 applySubject 既有的那条顺序 —— 别在这里复刻一遍。
// ════════════════════════════════════════════════════════════

/** 整副骨架当前的绝对局部变换表（K 帧与混合共用同一个形状，键 = boneIndex 的键） */
const poseTable = () => captureSkeletonPose(active?.player ?? null);

/** 把一张变换表写回骨架：键直接对回 boneIndex 里的骨头，不做名字查找（前缀骨架名靠不住） */
function writePoseTable(pose) {
  const map = active?.player?.boneIndex?.map ?? {};
  for (const [key, rec] of Object.entries(pose)) {
    const obj = map[key];
    if (!obj || !Array.isArray(rec?.quaternion)) continue;
    if (Array.isArray(rec.position) && rec.position.length === 3) obj.position.fromArray(rec.position);
    obj.quaternion.fromArray(rec.quaternion);
  }
  controller?.hips.updateMatrixWorld(true);
}

/** 写完重跑一遍可行域：修的是骨骼，限幅 / 接地必须跟在后面，否则写回的是畸形姿态 */
function relimitPose() {
  if (!controller) return 0;
  const { hits } = controller.clampPoseLimits();
  controller.ground();
  return hits.length;
}

/** 基准姿态落到骨架 + 修饰词 / 朝向 / 混合落在这张表上；返回 null = 这一拍套不上 */
function applyScriptFramePose(beat, u) {
  const c = controller;
  if (!c) return null;
  const shape = motionPoseAt(beat, u);
  if (shape) {
    if (!c.applyPresetShape({ ...shape, label: beat.action }, { history: false })) return null;
  } else if (beat.source.kind === 'preset') {
    const preset = PRESETS[beat.source.key];
    if (!preset || !c.applyPresetShape({ ...preset, label: beat.action }, { history: false })) return null;
  } else {
    /* 场景文件随脚本带进来（页面拉宿主 = 跨域被拦）；逐帧套用：不记 undo、
       不搬机位、不搬整场位移，只要这一副骨架的姿势落进可行域并接地 */
    const rig = rigSubjectsOf(beat.source.data)[0];
    if (!rig) return null;
    const r = c.applySubject(rig, { view: null, undo: false, applyView: false, applyRoot: false, ground: true });
    if (!r.ok) return null;
  }

  let pose = poseTable();
  if (beat.blend) {
    /* 混合目标也要落一次骨架才能拿到它的绝对变换：拿完立刻还原，别把目标姿态留在场上 */
    const back = poseTable();
    const target = applyShapeOnly(beat.blend.source) ? poseTable() : null;
    writePoseTable(back);
    if (target) pose = blendPose(pose, target, beat.blend.weight);
  }
  if (beat.modify?.length) pose = applyModify(pose, beat.modify);
  if (beat.facing) pose = applyFacing(pose, beat.facing);
  writePoseTable(pose);
  return pose;
}

/** 只把某个源落进骨架（混合取目标姿态用，不走修饰词） */
function applyShapeOnly(source) {
  const c = controller;
  if (source.kind === 'preset') {
    const preset = PRESETS[source.key];
    return preset ? c.applyPresetShape({ ...preset, label: preset.label }, { history: false }) : false;
  }
  const rig = rigSubjectsOf(source.data)[0];
  return rig
    ? c.applySubject(rig, { view: null, undo: false, applyView: false, applyRoot: false, ground: true }).ok
    : false;
}

/** 脚本带进来的道具轨（clip + beats）：播放头与逐帧截图共用这一份，道具状态按时刻现算 */
let scriptPropTrack = null;
/** 脚本带进来的根运动轨（clip + beats + 套用那一刻的基准位姿）：与道具轨同一条旁路纪律，
    holder 的位移 / 朝向按时刻现算，不进 clip —— 页面刷新即失，道具轨同款口径 */
let scriptRootTrack = null;
/** propKey → 道具实例 id：同一份脚本里同类道具只摆一份 */
const scriptPropIds = new Map();
/** 道具 id → 吃不吃拉形变：非弓道具问过一次就记住，播放头逐帧不重复问 */
const drawSupport = new Map();

/** 骨骼的世界位置（瞄准基要的是两只手在世界的坐标，不是局部坐标） */
function boneWorldPos(hips, name) {
  const b = hips && name ? findPropBoneByName(hips, name) : null;
  if (!b) return null;
  b.updateWorldMatrix(true, false);
  return b.getWorldPosition(new THREE.Vector3()).toArray();
}

/** 脚本里出现过的道具 → 它最后一次挂的骨骼名（空 = 自由摆放在地面上） */
function scriptPropBones(beats, names = []) {
  const out = new Map();
  for (const beat of beats) {
    for (const item of beat.prop ?? []) {
      out.set(item.prop, item.bone || archeryBoneFor(item, names) || (out.get(item.prop) ?? ''));
    }
  }
  return out;
}

/**
 * 按脚本摆道具：几何要异步造，所以只在「生成动画」时走这一次；
 * 此后每帧的状态由 updateScriptProps 同步改。
 * @returns {string[]} 摆不上的道具原因（调用方出声，不阻断动画）
 */
async function ensureScriptProps(beats) {
  const hips = active?.char?.hips ?? controller?.hips ?? null;
  const names = propRuntime.boneListOf?.(hips) ?? [];
  const errors = [];
  for (const [propKey, bone] of scriptPropBones(beats, names)) {
    const r = await propRuntime.addProp({
      propKey,
      id: propKey,
      hips,
      attach: bone ? { bone, ...propRuntime.defaultAttachLocal(bone) } : null,
      /* 挂在手上的道具不贴地：弓贴地会被压到脚底，握弓手那侧本来就不该由地面定高度 */
      ground: !bone,
    });
    if (!r.ok) {
      errors.push(`${propKey}：${r.error}`);
      continue;
    }
    scriptPropIds.set(propKey, r.id);
    /* 挂点失效会降级成自由摆放：物体还在，但用户要知道为什么没挂在手上 */
    for (const note of r.warnings ?? []) errors.push(`${propKey}：${note}`);
  }
  return errors;
}

/**
 * 拉弓量落到道具上：只有弓这类认了 dynamicParts 的道具吃，第一次被拒就记住，之后不再每帧白调。
 * 量化到 1/20 一档 —— setBowDraw 会重建零件几何，逐帧重建太浪费。
 */
function applyScriptDraw(id, draw) {
  if (drawSupport.get(id) === false) return;
  const step = Math.round(Math.min(1, Math.max(0, draw)) * 20) / 20;
  if (propRuntime.bowDraw(id) === step) return;
  if (!propRuntime.setBowDraw(id, step).ok) drawSupport.set(id, false);
}

/**
 * 把道具状态落到场景：拉弓 / 还挂在手上 / 撒手后沿飞行轴推出去。
 * 每帧现算（propTrackAt 是纯函数），播放头来回扫同一个时刻必须得到同一个画面 —— 
 * 逐帧截图靠这条，否则同一个时刻在第二遍扫的时候会拿到上一遍的位置。
 * @param {number} time 全局秒
 */
function updateScriptProps(time) {
  const beats = scriptPropTrack?.beats;
  if (!beats?.length || !propRuntime) return;
  const hips = active?.char?.hips ?? controller?.hips ?? null;
  if (!hips) return;
  const states = propTrackAt(beats, time);
  /* 握弓手 / 拉弓手：脚本写了哪个骨名就用哪个，没写就退回常见的左右手（两手位置算瞄准轴） */
  const bowBone = states.find((s) => s.draw > 0)?.bone || 'LeftHand';
  const nockBone = states.find((s) => s.released)?.bone || 'RightHand';
  let basis = null;
  for (const st of states) {
    const id = scriptPropIds.get(st.prop);
    if (!id || !propRuntime.has(id)) continue;
    applyScriptDraw(id, st.draw);
    if (!(st.travel > 0)) {
      propRuntime.flyProp(id, { hips, bone: st.bone, vector: null, travel: 0 });
      continue;
    }
    basis ??= aimBasis({ bowHand: boneWorldPos(hips, bowBone), nockHand: boneWorldPos(hips, nockBone) });
    propRuntime.flyProp(id, {
      hips,
      /* 脱手点从握弓手算：箭尾留在弓上，而不是留在拉满的那只手 */
      bone: bowBone,
      vector: flightVector(basis, st.axis ?? 'aim'),
      travel: st.travel,
    });
  }
}

/**
 * 播放头所在的那条 clip 要是带道具轨的脚本动画，就把道具摆到当前时刻。
 * 播放与跳转都走这一条：状态按时刻现算（propTrackAt 纯函数），同一时刻必得同一画面。
 */
function syncScriptProps() {
  if (scriptPropTrack?.clipId !== active?.player?.clip?.id) return;
  updateScriptProps(globalTime);
}

/**
 * 播放头所在的那条 clip 要是带根运动轨的脚本动画，就把角色底座摆到当前时刻。
 * 与道具轨同一条纪律：状态按时刻现算（rootTrackAt 纯函数），同一时刻必得同一画面。
 * 只动 holder 的 x / z / rotation.y —— 高度（groundShift / HDRI 落脚）不归脚本管。
 */
function syncScriptRoot() {
  if (!scriptRootTrack || scriptRootTrack.clipId !== active?.player?.clip?.id) return;
  const holder = active?.holder;
  if (!holder) return;
  const { x, z, rotationY } = rootTrackAt(scriptRootTrack.beats, scriptRootTrack.start, globalTime);
  holder.position.x = x;
  holder.position.z = z;
  holder.rotation.y = rotationY;
  holder.updateMatrixWorld(true);
}

/**
 * 展开一份 LLM 脚本 → 当前角色新建一条自定义动画，逐帧记成姿势关键帧。
 * @param {object} script { beats }
 * @param {object} [opts] { name }
 * @returns {Promise<{ clipId:string, seconds:number, keys:number, dropped:Array, clamped:number, playing:boolean }>}
 */
async function applyScriptAnimation(script, opts = {}) {
  if (!controller || !active?.player) throw new Error('摆姿势未就绪：素体仍在加载，稍后重试');
  const { beats, dropped, seconds } = normalizeScript(script);
  if (!beats.length) {
    throw new Error(dropped.length
      ? `脚本里没有能动起来的动作：${dropped.map((d) => d.action).join('、')}`
      : '脚本里没有动作');
  }
  /* 步态校准：带 move 的 walk/run 的摆幅/周期数要跟根速对齐，否则站相脚滑 */
  calibrateLocomotionBeats(beats, { x: active.holder?.position.x ?? 0, z: active.holder?.position.z ?? 0 });
  const clip = addCustomAnimation(opts.name ?? '脚本动画');
  if (!clip) throw new Error('新建动画失败');

  let next = clip;
  let keys = 0;
  let clamped = 0;
  let skipped = 0;
  for (const frame of planFrames(beats)) {
    const pose = applyScriptFramePose(frame.beat, frame.u);
    if (!pose) {
      skipped += 1;
      continue;
    }
    clamped += relimitPose();
    const res = recordPoseKey(next, frame.time, poseTable(), { easing: frame.easing, force: true });
    next = res.clip;
    if (res.added) keys += 1;
  }
  if (!keys) {
    removeAnimation(clip.id);
    throw new Error('脚本里的动作在这副骨架上都套不上（骨骼名对不上）');
  }
  next = setClipMinDuration(next, seconds);
  /* 道具轨要在摆道具之前就定下来：commitScriptClip 会把播放头归零，
     那一跳顺带把道具摆到「第 0 帧的样子」（弓挂在手上、弦还没拉） */
  scriptPropTrack = { clipId: next.id, beats };
  /* 根运动轨同理：基准位姿取套用这一刻的 holder，播放头归零那一跳把角色摆回起点 */
  scriptRootTrack = {
    clipId: next.id,
    beats,
    start: {
      x: active.holder.position.x,
      z: active.holder.position.z,
      rotationY: active.holder.rotation.y,
    },
  };
  const propErrors = await ensureScriptProps(beats);
  if (propErrors.length) ui?.toast?.show(`道具摆不上：${propErrors.join('；')}`);
  commitScriptClip(next);
  /* 生成完就播：面板上只留一帧静止画面时，用户会以为「没生成动画」。
     逐帧导出那一档要保持停在指定时刻，由宿主命令层自己管播放。 */
  if (!opts.frames) setGlobalPlaying(true);
  return { clipId: next.id, name: next.name, seconds, keys, dropped, clamped, skipped, beats, playing: isPlaying };
}

/** 展开出来的 clip 换回当前角色：clip 对象是新副本，必须替换回表并改绑播放器 */
function commitScriptClip(clip) {
  const idx = (active.clips ?? []).findIndex((c) => c.id === clip.id);
  if (idx >= 0) active.clips[idx] = clip;
  else active.clips.push(clip);
  active.player.bind(clip);
  isPlaying = false;
  seekGlobalTime(0);
  recomputeDocDuration();
  ui?.timelinePanel?.tick?.();
}

/** 逐帧取图前把播放头与镜头落到指定时刻（脚本帧表驱动，见 scriptAnim.cameraAt） */
function seekScriptFrame(time, view) {
  seekGlobalTime(Math.max(0, Number(time) || 0));
  if (view?.camera?.length === 3) camera.position.fromArray(view.camera);
  if (view?.target?.length === 3) orbit.target.fromArray(view.target);
  orbit.update?.();
  renderer.render(scene, camera);
}

/**
 * 当前脚本动画（anim/frames 的输入）：播放头绑定的 clip 必须是脚本展开出来的那条
 * （与 syncScriptRoot / syncScriptProps 同一道闸）——换了 clip / 换了角色就显式 null，
 * 宿主命令层按「没有脚本动画」显式拒，不拿旧 beats 套新场面。
 * @returns {{ clipId: string, beats: Array<object>, seconds: number } | null}
 */
function currentScriptAnim() {
  const clipId = active?.player?.clip?.id;
  if (!scriptRootTrack || !clipId || scriptRootTrack.clipId !== clipId) return null;
  const beats = scriptRootTrack.beats;
  if (!Array.isArray(beats) || !beats.length) return null;
  const last = beats[beats.length - 1];
  return { clipId: scriptRootTrack.clipId, beats, seconds: (last?.from ?? 0) + (last?.seconds ?? 0) };
}

/**
 * 底板时长（minDuration）＝ 这条动画可编辑 / 可播放区间的下限。
 * 录制只会把它顶长，缩它只能走这里（面板「底板」输入框 / 刻度尺右端把手 /「裁到内容」）。
 */
/** 在所有角色的动画表里找一条 clip（底板属于具体动画，不限当前角色） */
function findClipAny(clipId) {
  if (!clipId) return null;
  for (const inst of instances) {
    const clip = (inst.clips ?? []).find((c) => c.id === clipId);
    if (clip) return { clip, inst };
  }
  return null;
}

/** 底板读数和（面板显示「底板 / 内容 / 尾段」三段） */
function getClipSpan(clipId) {
  const found = findClipAny(clipId ?? active?.player?.clip?.id);
  if (!found) return null;
  const { clip } = found;
  const minDuration = floorOf(clip.minDuration);
  const contentEnd = clipContentEnd(clip);
  return {
    id: clip.id,
    name: clip.name ?? clip.id,
    minDuration,
    contentEnd,
    duration: clipDuration(clip),
    tail: Math.max(0, minDuration - contentEnd),
  };
}

/** 设定底板时长（整帧吸附）；播放头超出新总长时收回来 */
function setClipDuration(clipId, seconds) {
  const found = findClipAny(clipId);
  if (!found) return { ok: false, error: '找不到该动画，底板没改动' };
  const { clip, inst } = found;
  let next;
  try {
    next = setClipMinDuration(clip, seconds);
  } catch (err) {
    return { ok: false, error: err.message };
  }
  clip.minDuration = next.minDuration;
  clip.duration = clipDuration(clip);
  if (inst.player?.clip?.id === clip.id) inst.player.bind(clip);
  const docDur = recomputeDocDuration();
  if (globalTime > docDur) seekGlobalTime(docDur);
  return { ok: true, ...getClipSpan(clip.id) };
}

/** 底板裁到内容末尾：消掉「底板比内容长」的静默尾段（循环播放时循环也随之变短） */
function trimClipFloor(clipId) {
  const found = findClipAny(clipId);
  if (!found) return { ok: false, error: '找不到该动画，底板没改动' };
  const { clip } = found;
  const before = getClipSpan(clip.id);
  clip.minDuration = floorOf(before.contentEnd);
  clip.duration = clipDuration(clip);
  if (found.inst.player?.clip?.id === clip.id) found.inst.player.bind(clip);
  const docDur = recomputeDocDuration();
  if (globalTime > docDur) seekGlobalTime(docDur);
  return { ok: true, trimmed: before.tail, ...getClipSpan(clip.id) };
}

/** 动画 → JSON 文本（单 clip 文件格式，扩展名见 clip.js 的 CLIP_EXT） */
function serializeAnimation(clipId) {
  if (!active) return null;
  const clip = (active.clips ?? []).find((c) => c.id === (clipId ?? active.player?.clip?.id));
  if (!clip) return null;
  /* 导出前规整一遍：形状与文档一致，导出的文件再导入必然逐字节相同 */
  return JSON.stringify({ format: '3dpose.clip/2', ease: timelineEase, clip: migrateClip(clip) }, null, 2);
}

/** 当前角色的全部动画 → JSON 数组文本（多条一起备份） */
function serializeAllAnimations() {
  if (!active) return null;
  return JSON.stringify(
    { format: '3dpose.clipset/2', ease: timelineEase, clips: (active.clips ?? []).map((c) => migrateClip(c)) },
    null,
    2,
  );
}

/** 导出并触发浏览器下载 */
function exportAnimation(clipId) {
  const text = serializeAnimation(clipId);
  if (!text || !active) return false;
  const clip = (active.clips ?? []).find((c) => c.id === (clipId ?? active.player?.clip?.id));
  const safeName = String(clip?.name || clip?.id || 'animation').replace(/[\\/:*?"<>|]/g, '_');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  a.download = `${safeName}${CLIP_EXT}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
  return true;
}

/**
 * 从 3dpose.animation/1 格式导入到时间轴（转为 Clip 格式）
 * 视频驱动动画 → 逐帧 rig 主体（场景文件主体形状）→ Clip tracks
 */
/**
 * 视频动画自检：逐帧（抽样）跑一遍「关节活动域」。
 *
 * 生成脚本（npm run video:to-anim）已在导出时逐帧统计并把计数写进 frame.meta；
 * 老文件没有这些字段，就在浏览器里抽样跑：把该帧姿态灌到当前角色身上 →
 * 限幅命中数 → 立刻还原。只统计不改，抽样 12 帧足够看出趋势。
 */
function scanAnimationFrames(frames, { samples = 12 } = {}) {
  if (!active || !controller || !frames?.length) return null;
  const snap = controller.capturePose();
  const step = Math.max(1, Math.floor(frames.length / samples));
  let checked = 0, clampFrames = 0;
  for (let i = 0; i < frames.length; i += step) {
    const bones = frames[i]?.pose?.bones;
    if (!bones) continue;
    controller.applyRecords(bones, { clamp: false });
    const clampRes = controller.clampPoseLimits();
    checked++;
    if (clampRes.hits.length) clampFrames++;
    if (i + step < frames.length) continue;
  }
  applyBoneTree(controller.hips, JSON.parse(snap));
  controller.hips.updateMatrixWorld(true);
  return { checked, clampFrames };
}

async function importAnimationToTimeline(animData) {

  if (!active) {
    ui?.toast.show('未加载角色');
    return { ok: false, error: '未加载角色' };
  }
  if (!animData || animData.format !== '3dpose.animation/1') {
    ui?.toast.show('不是 3dpose.animation/1 格式');
    return { ok: false, error: '格式错误' };
  }

  const frames = animData.frames;
  if (!frames.length) {
    ui?.toast.show('动画无帧数据');
    return { ok: false, error: '无帧数据' };
  }

  const fps = animData.meta?.processedFps || 30;
  const frameTime = 1 / fps;

  // 收集所有骨骼名（短名）
  const allBones = new Map();
  for (const frame of frames) {
    const framePose = frame.pose;
    if (!framePose?.bones) continue;
    for (const [boneKey, rec] of Object.entries(framePose.bones)) {
      if (!allBones.has(boneKey)) allBones.set(boneKey, []);
      allBones.get(boneKey).push({ frame: frame.frame, time: frame.time, rec });
    }
  }

  // 构建 tracks
  const tracks = [];
  for (const [boneKey, framesData] of allBones) {
    // position track（如果有位移）
    const posKeys = [];
    const quatKeys = [];
    for (const { frame, time, rec } of framesData) {
      if (rec.p) {
        posKeys.push({ time, value: rec.p, easing: null });
      }
      if (rec.q) {
        quatKeys.push({ time, value: rec.q, easing: null });
      }
    }
    if (posKeys.length) {
      tracks.push({ bone: boneKey, channel: 'position', keys: posKeys });
    }
    if (quatKeys.length) {
      tracks.push({ bone: boneKey, channel: 'quaternion', keys: quatKeys });
    }
  }

  if (!tracks.length) {
    ui?.toast.show('动画无可用骨骼数据');
    return { ok: false, error: '无骨骼数据' };
  }

  // 创建 clip
  const duration = frames[frames.length - 1].time || frames.length / fps;
  const clip = {
    id: `video-anim-${Date.now().toString(36)}`,
    name: animData.meta?.sourceVideo ? `视频动画 (${animData.meta.sourceVideo})` : '视频动画',
    minDuration: Math.floor(duration * fps) / fps,
    duration: duration,
    tracks: tracks,
    poseKeys: [],
    custom: true,
    source: { type: 'hmr2_video', ...animData.meta },
  };

  // 迁移（补 poseKeys、重算时长等）
  const { migrateClip } = await import('./timeline/clip.js');
  const migrated = migrateClip(clip);

  // 加入角色动画列表
  active.clips = (active.clips ?? []).concat(migrated);
  active.player?.bind(migrated);

  // 自动接管：创建/更新泳道
  const existing = lanes.find((l) => String(l.instId) === String(active.id));
  if (existing) {
    updateLane(existing.id, { clipId: migrated.id, start: 0, offset: 0, loop: true });
    active._laneId = existing.id;
  } else {
    const lane = addLane({ instId: String(active.id), clipId: migrated.id, start: 0, loop: true });
    if (lane) active._laneId = lane.id;
  }

  isPlaying = false;
  seekGlobalTime(0);

  /* 自检报告：生成脚本的逐帧统计优先（精确），老文件就浏览器抽样跑一遍 */
  const metaClamp = frames.reduce((n, f) => n + (f.meta?.clampedBones ? 1 : 0), 0);
  const metaHits = frames.reduce((n, f) => n + (Number(f.meta?.clampedBones) || 0), 0);
  const hasMeta = frames.some((f) => f.meta?.clampedBones !== undefined);
  const scan = hasMeta ? null : scanAnimationFrames(frames);
  const clampFrames = hasMeta ? metaClamp : (scan?.clampFrames ?? 0);
  const baseMsg = `已导入视频动画到时间轴: ${tracks.length} 条轨道, ${duration.toFixed(1)}s`;
  if (!clampFrames) {
    ui?.toast.show(`${baseMsg} · 自检：关节活动域正常`);
  } else {
    ui?.toast.show(`${baseMsg} · 自检：${clampFrames} 帧越界（共 ${hasMeta ? metaHits : '?'} 骨骼次，已按解剖限幅拉回）`);
  }
  return { ok: true, clipId: migrated.id, tracks: tracks.length, clampFrames };
}


/**
 * 导入动画 JSON 文本，加入当前角色列表。
 * 兼容：单 clip（3dpose.clip/1 + /2）、clip 集合（3dpose.clipset/1 + /2）、
 * 时间轴文档（3dpose.timeline/1 + /2 取其 clips）、裸 clip 对象 / 数组。
 *
 * v1（times / values 平行数组）在这里由 migrateClip 迁移成 v2 关键帧对象；
 * 文件里带 ease 时用它作为该次导入的默认曲线（导入即设定，与 ArtCraft 一致）。
 */
function importAnimationText(text) {
  if (!active) return { ok: false, error: '未加载角色' };
  let obj = null;
  try {
    obj = JSON.parse(text);
  } catch (e) {
    return { ok: false, error: 'JSON 解析失败：' + e.message };
  }
  let incoming = [];
  const incomingEase = normalizeEasing(obj?.ease);
  if ((obj?.format === '3dpose.clip/1' || obj?.format === '3dpose.clip/2') && obj.clip) incoming = [obj.clip];
  else if (Array.isArray(obj?.clips) && String(obj?.format).startsWith('3dpose.')) incoming = obj.clips;
  else if (Array.isArray(obj?.tracks)) incoming = [obj];
  else if (Array.isArray(obj)) incoming = obj;

  const stamp = Date.now().toString(36);
  const imported = [];
  for (const raw of incoming) {
    if (!raw || !Array.isArray(raw.tracks)) continue;
    const c = migrateClip(raw); /* v1 平行数组 → v2 关键帧对象；补 poseKeys；重算时长 */
    if (!c.tracks.length) continue;
    const clip = {
      id: `${c.id || 'clip'}-imp-${stamp}-${imported.length}`,
      name: c.name || c.id || '导入动画',
      minDuration: floorOf(c.minDuration),
      duration: c.duration,
      tracks: c.tracks,
      poseKeys: c.poseKeys,
      custom: true,
    };
    imported.push(clip);
  }
  if (!imported.length) return { ok: false, error: '没有可导入的动画（缺少 tracks）' };
  if (incomingEase) setTimelineEase(incomingEase);

  active.clips = (active.clips ?? []).concat(imported);
  active.player?.bind(imported[0]);
  const existing = lanes.find((l) => String(l.instId) === String(active.id));
  if (existing) {
    /* 与「新建动画」一致：从 0 开始 + 暂停，避免死区与播放头乱跑 */
    updateLane(existing.id, { clipId: imported[0].id, start: 0, offset: 0, loop: true });
    active._laneId = existing.id;
  } else {
    const lane = addLane({ instId: String(active.id), clipId: imported[0].id, start: 0, loop: true });
    if (lane) active._laneId = lane.id;
  }
  isPlaying = false;
  seekGlobalTime(0);
  return { ok: true, count: imported.length, clipId: imported[0].id };
}

/* ── 泳道管理 ── */

/** 获取所有泳道 */
function getLanes() {
  return lanes;
}

/** 获取所有可用于泳道的 clip（按实例分组） */
function getLaneClips() {
  return instances.map((inst) => ({
    instId: inst.id,
    instName: `角色 ${inst.id}`,
    clips: inst.clips,
  }));
}

/**
 * 显式接管 / 解除接管：时间轴「选择动画」下拉的唯一落点。
 *
 * 默认态是「无动画接管」（纯摆姿势）：只有走过这里，动画才会开始每帧写骨骼。
 * 传 null / '' = 解除接管，角色立刻回到摆姿势安全（摆好的姿态不再被覆盖）。
 *
 * @param {string|null} clipId 要接管的动画 id；空值表示解除接管
 * @returns {object|null} 接管成功返回该 clip；解除接管 / 未找到返回 null
 */
function selectAnimation(clipId) {
  if (!active?.player) return null;

  /* 空值 = 解除接管：播放器松开 clip，该角色泳道清空绑定 */
  if (!clipId) {
    active.player.bind(null);
    resetNatupyInst(active);
    for (const lane of lanes) {
      if (String(lane.instId) === String(active.id)) lane.clipId = null;
    }
    recomputeDocDuration();
    ui?.toast.show('已解除动画接管：该角色回到纯摆姿势，摆好的姿态不会被覆盖');
    return null;
  }

  const clip = (active.clips ?? []).find((c) => c.id === clipId);
  if (!clip) return null;
  /* 留底接管前姿势：clip 只写它有轨道的骨骼，切换时没被新片段覆盖的骨骼
     回到底座姿势（挂载后的 stand / 用户摆的姿势），不带上一段 clip 的半途姿势
     —— 否则扭着切就变形。只在第一次接管时拍（那时骨骼还干净）；
     解绑不刷新（此刻骨骼还是 clip 的终帧，不是干净底） */
  active._poseBeforeClip ??= poseTable();
  /* 连续挂载对齐：上一段 clip 存在时记切换前姿势，applyLanes 用 0.3s 混合
     prev→新片段首帧（而不是回底座硬切）—— agent 连续驱动多个动作时不跳。
     无上一段 clip 时仍回底座（第一次接管的干净底）。 */
  const prevClip = active.player.clip;
  const prevPose = prevClip ? poseTable() : null;
  active.player.bind(clip);
  if (prevPose) {
    /* 随后的 seekGlobalTime(0) 把播放头归零，transition 起点也归零 */
    active._clipTransition = { fromPose: prevPose, clipId: clip.id, start: 0, dur: 0.3 };
  } else {
    active._clipTransition = null;
    writePoseTable(active._poseBeforeClip);
  }
  /* 切换动作 = 先把胸部惯性清零重置（不把旧动作末态 / 新动作首帧的姿势瞬移
     当成驱动抖一下）；随后新动作从静止状态重新积累。 */
  resetNatupyInst(active);

  /* 同步该角色的泳道：有泳道则改绑，没有则补建一条（泳道 = 动画挂到角色身上的入口） */
  let lane = lanes.find((l) => String(l.instId) === String(active.id));
  if (lane) {
    updateLane(lane.id, { clipId: clip.id, muted: false });
  } else {
    lane = addLane({ instId: String(active.id), clipId: clip.id, start: 0, loop: true });
  }
  if (lane) {
    active._laneId = lane.id;
    /* 切换动作 = 先重置再开始：播放头归零，新片段从头放，
       不带上一段的进度（否则新片段从中途切入 = 「受上一个动作影响」） */
    seekGlobalTime(0);
  }
  ui?.toast.show(
    `已选择动画：${clip.name} —— 动画接管骨骼，姿势 / 导入会被它覆盖；不想被覆盖就静音或删除该角色泳道`,
  );
  return clip;
}

/**
 * 动作片段：把一段动作原语或素体自带动画做成可复用 Clip 挂到当前角色并接管。
 * agent 经 director_stage action="motion/clip" 驱动；动画面板同款入口。
 * 
 * @param {object} args
 *   - { key, seconds?, speed?, amp?, loop? } — 原语（primitives.js）
 *   - { source: { kind: 'glb', character: 'ybot', key: 'walk' }, seconds?, loop? } — 素体动画
 */
async function addMotionClip(args = {}) {
  if (!active) throw new Error('没有当前角色');

  let clip = null;
  let cyclical = false;
  let bakedApplied = false;

  /* GLB 路径：预烘 Mixamo 动画（.clip.json）或素体 GLB 自带动画（ybot/soldier） */
  if (args.source?.kind === 'glb') {
    const srcKey = args.source.character;
    const animName = args.source.key;
    if (!srcKey || !animName) throw new Error('GLB source 缺 character 或 key');

    /* 目标素体 = 当前角色 */
    const tgtChar = active.char;

    /* 1) 预烘 Mixamo 动画：fetch .clip.json → 单位换算/rest 对齐（不解析 FBX） */
    const manifest = await fetchBakedManifest();
    const baked = (manifest?.clips ?? []).find((e) => e.character === srcKey || e.key === animName);
    if (baked?.file) {
      const res = await fetch(assetUrl(`/motion/${baked.file}`));
      if (!res.ok) throw new Error(`预烘动画加载失败：${baked.file}`);
      const raw = await res.json();
      clip = prepareBakedClip(raw, tgtChar);
      cyclical = !!baked.cyclical;
      bakedApplied = true;
    } else {
      /* 2) 素体 GLB 自带动画（ybot / soldier）：现导 + 世界空间 delta 重定向 */
      let srcChar = null;
      try {
        srcChar = await loadCharacter(srcKey);
      } catch (err) {
        throw new Error(`源素体 ${srcKey} 加载失败：${err?.message ?? err}`);
      }
      const result = makeGlbClip(srcChar, animName, tgtChar, { name: animName });
      if (!result) throw new Error(`素体 ${srcKey} 没有动画「${animName}」`);
      clip = result.clip;

      /* cyclical 从 clipRegistry 查（makeGlbClip 不记这个）；key 带 _glb 后缀 */
      const reg = await getGlbRegistry();
      const baseKey = animName.toLowerCase().replace(/[_\s-]+/g, '_');
      const entry = reg.find((r) => r.character === srcKey && r.key === `${baseKey}_glb`);
      cyclical = entry?.cyclical ?? false;
    }
  } else {
    /* 原语路径 */
    clip = makeMotionClip(args.key, { seconds: args.seconds, speed: args.speed, amp: args.amp });
    if (!clip) throw new Error(`未知动作原语：${args.key}`);
    cyclical = clip.source.cyclical ?? false;
  }

  active.clips = active.clips ?? [];
  /* 同 id 旧片段替换掉（重选同一动画时别让 selectAnimation 的 find 命中旧对象） */
  const oldIdx = active.clips.findIndex((c) => c.id === clip.id);
  if (oldIdx >= 0) active.clips[oldIdx] = clip;
  else active.clips.push(clip);
  selectAnimation(clip.id);

  const wantLoop = args.loop === undefined ? cyclical : !!args.loop;
  /* rigProfiles 数据层：ybot / soldier 是另一套骨架，canonical 片段以男女素体为目标 rig，
     这套上只能近似重定向 —— 挂时提示一次，免得把 rig 差异误当 bug。 */
  const bakedRig = rigProfile(active.char.cfg.key);
  if (bakedApplied && bakedRig.canonical.warn) {
    ui?.toast.show(bakedRig.canonical.note);
  }
  const lane = lanes.find((l) => String(l.instId) === String(active.id) && l.clipId === clip.id);
  if (lane && lane.loop !== wantLoop) updateLane(lane.id, { loop: wantLoop });

  return { clipId: clip.id, name: clip.name, duration: clip.duration, loop: wantLoop, cyclical };
}

/** 某角色的动画接管状态（面板状态行 / 测试钩子读它，语义与 selectAnimation 对齐） */
function animStatusOf(inst) {
  const lane = inst ? (lanes.find((l) => String(l.instId) === String(inst.id)) ?? null) : null;
  const clip = inst?.player?.clip ?? null;
  return {
    key: inst?.char?.cfg?.key ?? null,
    clipName: clip?.name ?? null,
    duration: Number.isFinite(Number(clip?.duration)) ? Number(clip.duration) : null,
    bound: !!clip,
    hasLane: !!lane,
    muted: !!lane?.muted,
  };
}

/** 添加一条泳道 */
function addLane({ instId, clipId, start = 0, speed = 1, loop = true, name = null }) {
  const inst = instances.find((i) => String(i.id) === String(instId));
  if (!inst || !inst.player) return null;
  const clip = inst.clips.find((c) => c.id === clipId) || inst.clips[0];
  if (!clip) return null;
  const lane = makeLane({
    id: `lane-${nextLaneId++}`,
    name: name ?? `泳道 ${lanes.length + 1}`,
    instId: String(inst.id),
    clipId: clip.id,
    start,
    offset: 0,
    loop,
    speed,
  });
  lanes.push(lane);
  recomputeDocDuration();
  return lane;
}

/** 删除一条泳道 */
function removeLane(laneId) {
  lanes = lanes.filter((l) => l.id !== laneId);
  recomputeDocDuration();
}

/** 更新泳道参数 */
function updateLane(laneId, updates) {
  const lane = lanes.find((l) => l.id === laneId);
  if (!lane) return false;
  Object.assign(lane, updates);
  /* clipId 可能被置 null（解绑 / 删动画）也要重算总长 → 用 in 判定，不能只看真值 */
  if ('clipId' in updates || updates.start !== undefined || updates.speed !== undefined) {
    recomputeDocDuration();
  }
  return true;
}

/** 跳转主播放头（显式 seek：进度条 / 点关键帧 / 测试钩子）。
    强制应用各泳道姿态——姿势模式下人体也立即显示该帧状态。 */
function seekGlobalTime(time) {
  globalTime = Math.max(0, time);
  applyLanes(true);
  /* 暂停态下 seek 也要重绘：loop 里只有 renderDirty / isPlaying 才 render，
     拖时间轴不标脏的话画布停在旧帧，看着像「调了时间没反应」 */
  renderDirty = true;
  /* 带道具轨的脚本动画：播放头一跳，道具跟着拉弓 / 撒手 / 飞行（状态按时刻现算，不积累） */
  syncScriptProps();
  /* 带根运动轨的脚本动画：播放头一跳，角色底座跟着走位 / 转身（同样按时刻现算） */
  syncScriptRoot();
  /* 暂停拖时间轴：NatuPy 是因果动力学，按「目标时刻往前 1s」重放胸腔运动，
     得到该时刻应有的位移；播放中交给每帧 update（拖播放头时也会自然接上）。 */
  if (!isPlaying) scrubNatupy(globalTime);
}

/** 暂停 seek 时把 NatuPy 状态重放到目标时刻（只对启用了胸部惯性的实例）。 */
function scrubNatupy(targetTime) {
  const actives = instances.filter((i) => i.natupy?.isActive?.());
  if (!actives.length) return;
  const hasClipLane = lanes.some((l) => l.clipId);
  if (!hasClipLane) {
    for (const inst of actives) inst.natupy.resetForScrub();
    return;
  }
  const dt = 1 / 60;
  const warm = 1.0;
  const start = Math.max(0, targetTime - warm);
  const span = targetTime - start;
  const steps = Math.max(1, Math.ceil(span / dt));
  const stepDt = span > 0 ? span / steps : dt;
  const savedTime = globalTime;
  for (const inst of actives) inst.natupy.resetForScrub();
  for (let i = 0; i < steps; i++) {
    globalTime = span > 0 ? start + (i + 1) * stepDt : targetTime;
    applyLanes(true);
    syncScriptRoot();
    for (const inst of actives) inst.natupy.update(stepDt, true);
  }
  globalTime = savedTime;
  syncScriptRoot();
  renderDirty = true;
}

/** 设置全局播放/暂停 */
function setGlobalPlaying(playing) {
  isPlaying = !!playing;
  /* 开始播放时自动退出姿势模式：姿势 gate 会挡住动画写入，
     否则用户会看到「点了播放但角色不动」 */
  if (isPlaying && controller?.poseMode) controller.setPoseMode(false);
  return isPlaying;
}

/**
 * 宿主面板的播放通道：播放 / 暂停、循环、跳时刻，回当前状态。
 * 页面自己的时间轴在宿主模式下整片收起，没有这条通道「跑脚本」出来就只能是静止一帧。
 */
function applyPlayback({ playing, loop, time } = {}) {
  if (typeof loop === 'boolean') globalLoop = loop;
  if (Number.isFinite(Number(time))) seekGlobalTime(Number(time));
  if (typeof playing === 'boolean') setGlobalPlaying(playing);
  return { ...getGlobalTime(), duration: recomputeDocDuration() };
}

/** 重算文档时长（各泳道占用到的末尾） */
function recomputeDocDuration() {
  const clipsById = new Map();
  for (const inst of instances) {
    for (const c of inst.clips ?? []) clipsById.set(c.id, c);
  }
  let max = 0;
  for (const lane of lanes) {
    const clip = clipsById.get(lane.clipId);
    if (!clip) continue;
    const d = clipDuration(clip) / Math.abs(lane.speed || 1);
    max = Math.max(max, (lane.start || 0) + d);
  }
  return max;
}

/** 获取主播放头状态 */
function getGlobalTime() {
  return { time: globalTime, isPlaying, loop: globalLoop, speed: globalSpeed };
}

/**
 * 验收 / 参考视频导出：沿时间轴逐帧把当前场景渲成多通道视频
 * （黏土 RGB / 深度 / 剪影 / 骨架），给下游生成视频引擎做运动参考，
 * 也供肉眼验收素体 / clip。帧精确、不丢帧、机位固定。
 *
 * 流程：先沿时间轴采样求骨骼（+道具）包围盒并集定一台固定相机
 * （computeStableCamera，避免逐帧重取景抖动），再逐帧 seekGlobalTime(t)
 * + updateCorrectives() 拿确定姿态，renderVideoFramePasses 离屏取 RGBA 字节
 * （与 poseImage 静帧同一套渲染口径），WebCodecs 编成 h264 mp4（不支持时退
 * MediaRecorder webm）。详见 export/previewVideo.js。
 *
 * @param {object} [opts]
 * @param {string[]} [opts.passes] 通道（默认 shaded/depth/silhouette/skeleton）
 * @param {number} [opts.fps=30] 帧率
 * @param {number} [opts.size=768] 输出边长（正方形）
 * @param {number} [opts.bitrate] 码率 bps（默认 ~3Mbps）
 * @param {string} [opts.view='front'] 导出视点（front/back/left/right/front34/current）
 * @param {number} [opts.duration] 时长秒（默认 = 当前时间轴文档时长）
 * @param {number} [opts.samples] 相机并集采样数（默认 32）
 * @param {(p:number)=>void} [opts.onProgress] 进度回调（0..1）
 * @returns {Promise<{backend:string, [pass:string]:{blob:Blob, ext:string, mime:string}}>}
 */
async function exportPreviewVideo(opts = {}) {
  const VALID_PASSES = ['shaded', 'depth', 'silhouette', 'skeleton', 'normal'];
  const passes =
    Array.isArray(opts.passes) && opts.passes.length
      ? opts.passes.filter((p) => VALID_PASSES.includes(p))
      : ['shaded'];
  if (!passes.length) throw new Error('没有选到有效通道');
  const fps = Number.isFinite(opts.fps) && opts.fps > 0 ? opts.fps : PREVIEW_DEFAULTS.fps;
  const size = Number.isFinite(opts.size) && opts.size > 0 ? Math.round(opts.size) : PREVIEW_DEFAULTS.size;
  const bitrate = Number.isFinite(opts.bitrate) && opts.bitrate > 0 ? opts.bitrate : PREVIEW_DEFAULTS.bitrate;
  const view = opts.view || PREVIEW_DEFAULTS.view;

  const hipsList = instances.map((i) => i.char.hips);
  if (!hipsList.length) throw new Error('场上没有角色，无法导出');
  const props = propRuntime?.objects?.() ?? [];
  const hide = controller
    ? [controller.tcHelper, controller.moveGizmoHelper, ...controller.handleSpheres].filter(Boolean)
    : [];
  const duration = Number.isFinite(opts.duration) && opts.duration > 0 ? opts.duration : recomputeDocDuration();
  if (!(duration > 0)) throw new Error('时长为 0：先挂动作或指定 duration');

  /* 1) 固定相机：沿时间轴求并集取景（主体不出框、机位不抖） */
  const cam = await computeStableCamera({
    camera,
    hipsList,
    extras: props,
    view,
    duration,
    fps,
    seek: seekGlobalTime,
    samples: opts.samples,
  });

  /* 2) 每通道一个编码器（WebCodecs h264 优先，MediaRecorder webm 兜底） */
  const handles = await createPassEncoders(passes, { width: size, height: size, fps, bitrate });

  /* 3) 逐帧：seek → 矫正 → 离屏渲染 → 喂编码器（带背压防队列顶爆内存） */
  const frameCount = Math.max(1, Math.round(duration * fps));
  const savedTime = globalTime;
  for (let i = 0; i < frameCount; i++) {
    seekGlobalTime(i / fps);
    updateCorrectives();
    const bytes = renderVideoFramePasses({ renderer, scene, cam, hipsList, extras: props, hide, size, passes });
    for (const p of passes) {
      handles[p].addFrame(bytes[p], Math.round((i * 1e6) / fps), i % 30 === 0);
    }
    for (const p of passes) await handles[p].backpressure();
    if (opts.onProgress) opts.onProgress((i + 1) / frameCount);
    if (i % 4 === 0) await new Promise((r) => setTimeout(r, 0));
  }

  /* 4) 收尾编码 + 还原播放头与脏标记（回到导出前状态） */
  const result = await finalizeEncoders(handles);
  seekGlobalTime(savedTime);
  renderDirty = true;
  return result;
}

/** 设置全局倍率 */
function setGlobalSpeed(v) {
  const s = Number(v);
  if (Number.isFinite(s) && s > 0) globalSpeed = s;
  return globalSpeed;
}

/**
 * 按主播放头应用所有激活泳道的姿态到对应角色骨骼。
 * @param {boolean} force true 时无视「姿势模式」gate —— 显式 seek（拖进度条 /
 *        点关键帧）即使正在姿势也让人体跳到该帧；自动播放推进不 force，
 *        保持「姿势优先，动画不抢骨骼」。
 */
function applyLanes(force = false) {
  const poseActive = !!controller?.poseMode;
  for (const lane of lanes) {
    const inst = instances.find((i) => String(i.id) === String(lane.instId));
    if (!inst || !inst.player || !inst.player.clip) continue;
    /* 泳道绑定的 clip 与播放器当前 clip 不一致时重新绑定 */
    if (lane.clipId && inst.player.clip.id !== lane.clipId) {
      const target = (inst.clips ?? []).find((c) => c.id === lane.clipId);
      if (target) {
        const prevId = inst.player.clip?.id ?? null;
        inst.player.bind(target);
        /* 时间轴跨片段切镜 / 泳道改绑：同样先不抖，清零重来 */
        if (prevId !== target.id) {
          resetNatupyInst(inst);
          /* 新片段没覆盖的骨骼回到底座（同 selectAnimation 过渡完成口径：
             否则上一段 clip 的半途姿势会冻结在场上） */
          const base = inst === active ? inst._poseBeforeClip : null;
          if (base) {
            const covered = new Set();
            for (const b of inst.player.bindings ?? []) covered.add(b.track.bone);
            for (const p of inst.player.poseBindings ?? []) covered.add(p.name);
            const partial = {};
            for (const [k, rec] of Object.entries(base)) {
              if (!covered.has(k)) partial[k] = rec;
            }
            if (Object.keys(partial).length) writePoseTable(partial);
          }
        }
      } else continue;
    }
    const clipDur = inst.player.clip.duration ?? 0;
    let local = laneTimeAt(lane, globalTime);
    if (local === null) local = 0;
    /* 泳道级循环：clip 播完后回绕（player.apply 只在 player.loop 时取模，
       这里按 lane.loop 显式回绕，保证「泳道循环」与「播放器循环」解耦） */
    if (lane.loop && clipDur > 0) local %= clipDur;
    else if (clipDur > 0) local = Math.min(local, clipDur);
    local = Math.max(0, local);
    if (poseActive && inst === active && !force) {
      /* 姿势模式：只同步播放头时间（记录关键帧的时间戳用），不写骨骼 */
      inst.player.time = local;
      continue;
    }
    if (!laneActiveAt(lane, globalTime, clipDur)) continue;
    inst.player.seek(local);
    /* 连续挂载衔接：切换后 0.3s 内把切换前姿势与新片段当前帧混合，
       权重随播放头走完（暂停时停在当前权重，不硬切回底座） */
    const tr = inst._clipTransition;
    if (tr && tr.clipId === inst.player.clip?.id && inst === active) {
      const w = Math.min(1, Math.max(0, (globalTime - tr.start) / tr.dur));
      if (w >= 1) {
        /* 切换完成：新片段没覆盖的骨骼回到底座（挂载后 stand），
           否则上一段 clip 的半途姿势（如跑步摆臂的腕骨）会冻结在场上 ——
           apply() 只写新 clip 覆盖的骨骼，blend 的并集在 w=1 时把未覆盖骨骼
           留在 fromPose（上一段）而不是底座 */
        const base = active._poseBeforeClip;
        if (base) {
          const covered = new Set();
          for (const b of inst.player.bindings ?? []) covered.add(b.track.bone);
          for (const p of inst.player.poseBindings ?? []) covered.add(p.name);
          const partial = {};
          for (const [k, rec] of Object.entries(base)) {
            if (!covered.has(k)) partial[k] = rec;
          }
          if (Object.keys(partial).length) writePoseTable(partial);
        }
        inst._clipTransition = null;
      } else writePoseTable(blendPose(tr.fromPose, captureSkeletonPose(inst.player), w));
    }
  }
}

/** 设置全局循环 */
function setGlobalLoop(loop) {
  globalLoop = !!loop;
}

// ── 4. 渲染循环 ──
let lastFrameTime = null;
/* 按需渲染：空闲（无轨道变化 / 无指针 / 未播放 / 尺寸未变）时跳过 renderer.render，
   省掉 GPU 全量重绘 —— 画布上拖拽/缩放节点时 3D 并无变化，不该跟着每帧重绘抢主线程。 */
let renderDirty = true;
let lastRenderW = 0, lastRenderH = 0;
let lastLookVersion = -1;
orbit.addEventListener('change', () => { renderDirty = true; });
container.addEventListener('pointermove', () => { renderDirty = true; });
container.addEventListener('pointerdown', () => { renderDirty = true; });
/* ── 矫正 shape key：influence 由关节弯量驱动 ─────────────────────────────
   素体 GLB 上的 corr_* 键（scripts/blender/corr_test.py --export 生成）是关节邻域
   径向外扩；恒为 1 站姿也会鼓，故按弯量驱动：dev = π − angle(父→关节, 关节→子)，
   influence = clamp(dev/max, 0, 1)；bind 处 dev≈0 → 0，弯满 → 1。
   A/B 对比钩子：__poseDebug.setCorrectives(0|1)。 */
const CORR_JOINTS = [
  ['corr_elbowL', 'LeftArm', 'LeftForeArm', 'LeftHand', 1.35],
  ['corr_elbowR', 'RightArm', 'RightForeArm', 'RightHand', 1.35],
  ['corr_kneeL', 'LeftUpLeg', 'LeftLeg', 'LeftFoot', 1.5],
  ['corr_kneeR', 'RightUpLeg', 'RightLeg', 'RightFoot', 1.5],
  ['corr_wristL', 'LeftForeArm', 'LeftHand', 'LeftHandMiddle1', 0.9],
  ['corr_wristR', 'RightForeArm', 'RightHand', 'RightHandMiddle1', 0.9],
  ['corr_ankleL', 'LeftLeg', 'LeftFoot', 'LeftToeBase', 0.7],
  ['corr_ankleR', 'RightLeg', 'RightFoot', 'RightToeBase', 0.7],
];
let corrScale = 1;
const _cv1 = new THREE.Vector3(), _cv2 = new THREE.Vector3(), _cv3 = new THREE.Vector3();
const _ca = new THREE.Vector3(), _cb = new THREE.Vector3();
function updateCorrectives() {
  let changed = false;
  for (const inst of instances) {
    const mesh = inst.char?.skinnedMeshes?.[0];
    if (!mesh?.morphTargetInfluences?.length) continue;
    const dict = mesh.morphTargetDictionary ?? {};
    const hips = inst.char.hips;
    hips.updateMatrixWorld(true);
    /* 骨 Object3D 名带 mixamorig 前缀（poseController 同款剥法），缓存一张短名表 */
    if (!inst._corrMap) {
      const map = new Map();
      hips.traverse((o) => map.set(o.name.replace(/^mixamorig\d*[:._\-]*/i, ''), o));
      inst._corrMap = map;
    }
    for (const [name, pk, bk, ck, max] of CORR_JOINTS) {
      const idx = dict[name];
      if (idx === undefined) continue;
      let infl = 0;
      if (corrScale) {
        const bp = inst._corrMap.get(pk);
        const bb = inst._corrMap.get(bk);
        const bc = inst._corrMap.get(ck);
        if (bp && bb && bc) {
          bp.getWorldPosition(_cv1);
          bb.getWorldPosition(_cv2);
          bc.getWorldPosition(_cv3);
          _ca.subVectors(_cv2, _cv1);
          _cb.subVectors(_cv3, _cv2);
          const ang = Math.acos(Math.min(1, Math.max(-1,
            _ca.dot(_cb) / ((_ca.length() || 1) * (_cb.length() || 1)))));
          infl = Math.min(1, Math.max(0, ang / max));
        }
      }
      if (Math.abs(mesh.morphTargetInfluences[idx] - infl) > 1e-3) {
        mesh.morphTargetInfluences[idx] = infl;
        changed = true;
      }
    }
  }
  return changed;
}

/* ── NatuPy 胸部惯性（lib/core/natupySway.js）：每帧跟 Spine2 位姿推进 ──
   驱动来自真实骨架运动（播放动画 / 拖姿势 / 走位都算）；静止时自然衰减到 0，
   有变化才返回 true 标脏重绘。仅成年女性体型自动启用（见 natupySway.js 的体型侧车校验）。 */
function updateNatupy(dt, playing = true) {
  let changed = false;
  for (const inst of instances) {
    if (inst.natupy?.update(dt, playing)) changed = true;
  }
  return changed;
}
/** 动作切换 / 解除接管时清零胸部惯性，避免姿势瞬移被当成加速度抖一下。 */
function resetNatupyInst(inst) {
  if (inst?.natupy?.resetForScrub?.()) renderDirty = true;
}
const natupyStatus = () => instances.map((i) => ({
  id: i.id,
  ...(i.natupy?.status?.() ?? {}),
}));
const natupyApi = {
  enable: async (opts = {}) => {
    await Promise.all(instances.map((i) => i.natupy?.setEnabled?.(true, opts)));
    renderDirty = true;
    return natupyStatus();
  },
  disable: async () => {
    await Promise.all(instances.map((i) => i.natupy?.setEnabled?.(false)));
    renderDirty = true;
    return natupyStatus();
  },
  setOptions: async (opts = {}) => {
    await Promise.all(instances.map((i) => i.natupy?.setOptions?.(opts)));
    renderDirty = true;
    return natupyStatus();
  },
  status: natupyStatus,
};

/* ── WASD 游走（游戏式移视角）：W/S 前后、A/D 横移、Space/C 升降、Shift 加速。
   方向键与 WASD 同义（上/下/左/右）；时间轴面板开着时方向键归时间轴（逐帧步进），
   这里不抢。平移把 camera 与 orbit.target 一起搬 —— 轨道关系不破，鼠标拖拽转视角照旧。
   前向取相机朝向的水平投影（游戏口径：不跟着俯仰飞）；按需渲染循环里移动期间每帧标脏。 ── */
const WASD_CODES = new Set(["KeyW", "KeyA", "KeyS", "KeyD", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight", "Space", "KeyC", "ShiftLeft", "ShiftRight"]);
const wasdHeld = new Set();
const _wf = new THREE.Vector3(), _wr = new THREE.Vector3(), _wd = new THREE.Vector3();

function wasdKeyDown(ev) {
  const tgt = ev.target;
  const tag = (tgt && tgt.tagName) || "";
  if (tag === "INPUT" || tag === "TEXTAREA" || (tgt && tgt.isContentEditable)) return;
  if (ev.ctrlKey || ev.metaKey || ev.altKey) return;   // Ctrl+拖 = 移布景物件，别抢
  if (!WASD_CODES.has(ev.code)) return;
  /* 方向键：时间轴面板在场时归它（逐帧步进 / 跳关键帧），视角不抢 */
  if (ev.code.startsWith("Arrow") && document.getElementById("timelinePanelUI")) return;
  wasdHeld.add(ev.code);
  if (ev.code === "Space") ev.preventDefault();        // 空格默认滚页面
}
function wasdKeyUp(ev) {
  wasdHeld.delete(ev.code);
}
function wasdBlur() {
  wasdHeld.clear();
}
window.addEventListener("keydown", wasdKeyDown);
window.addEventListener("keyup", wasdKeyUp);
window.addEventListener("blur", wasdBlur);

/* ── 拖拽期降分辨率：拖 = 连续重渲，软件 GL / 大窗 / 高 dpr 上 fillrate 先吃帧
   （本机 GPU 量拖拽路径 0.03ms/move、渲染 0.9ms，慢的只会是渲染环境）。
   拖中 0.66× 缓冲（setSize updateStyle=false：CSS 尺寸不变，拖中略软、松手回锐）。
   propPicker / propGizmo 是闭包里后来的 const —— animate 跑起来时才读，TDZ 安全。 ── */
let dragLowRes = false;
function applyDragRes() {
  const dragging = !!(propPicker && propPicker.dragging) || !!(propGizmo && propGizmo.dragging);
  if (dragging === dragLowRes) return;
  dragLowRes = dragging;
  // 走 scene 的系数：RO 在拖拽中被面板 DOM 抖动触发时 resize 读系数，不会冲回全尺寸
  setBufferScale(dragging ? 0.66 : 1);
}

function wasdStep(dt) {
  if (!wasdHeld.size || dt <= 0) return;
  camera.getWorldDirection(_wf);
  _wf.y = 0;
  if (_wf.lengthSq() < 1e-6) _wf.set(0, 0, -1);
  _wf.normalize();
  _wr.crossVectors(_wf, camera.up).normalize();
  _wd.set(0, 0, 0);
  if (wasdHeld.has("KeyW") || wasdHeld.has("ArrowUp")) _wd.add(_wf);
  if (wasdHeld.has("KeyS") || wasdHeld.has("ArrowDown")) _wd.sub(_wf);
  if (wasdHeld.has("KeyD") || wasdHeld.has("ArrowRight")) _wd.add(_wr);
  if (wasdHeld.has("KeyA") || wasdHeld.has("ArrowLeft")) _wd.sub(_wr);
  if (wasdHeld.has("Space")) _wd.y += 1;
  if (wasdHeld.has("KeyC")) _wd.y -= 1;
  if (_wd.lengthSq() === 0) return;
  const speed = wasdHeld.has("ShiftLeft") || wasdHeld.has("ShiftRight") ? 5.5 : 2.2;
  _wd.normalize().multiplyScalar(speed * dt);
  camera.position.add(_wd);
  orbit.target.add(_wd);
  renderDirty = true;
}

function animate() {
  if (disposed) return;
  requestAnimationFrame(animate);
  const now = performance.now();
  /* 首帧没有基准；dt 钳制到 0.1s，避免切后台/加载卡顿导致播放头大跳 */
  const dt = lastFrameTime === null ? 0 : Math.min((now - lastFrameTime) / 1000, 0.1);
  lastFrameTime = now;

  wasdStep(dt);
  applyDragRes();
  /* 人物拖拽期每帧标脏：poseController 的 move 走 window 捕获 + stopPropagation，
     跟道具同病——bubble 相位的 container pointermove→renderDirty 够不着；
     不标脏的话拖骨骼/拖人物全程画布不重绘（矫正键没变时尤其明显）。 */
  if (controller && (controller.drag?.active || controller.bodyDrag?.active)) renderDirty = true;
  if (propPointerMove.pending) {
    const [mx, my] = propPointerMove.pending;
    propPointerMove.pending = null;
    propPicker.moveDrag(mx, my);
  }
  orbit.update();
  controller?.updateHandleScale(); // 手柄屏幕大小恒定
  ui?.updateReadout(); // 选中骨骼的旋转读数
  refPlanes.applyBillboard(); // 正对相机的参考图平面跟着相机转
  propPicker.syncSelection(); // 物体被删/清空 → 清掉选中态（选中圈是物体的孩子，跟着一起没了）
  propGizmo.sync(propPicker.selected); // gizmo 跟选中走（挂点物体在「移动」档不显示）
  hdriBg.syncCatcher(active?.holder?.position.y ?? 0); // HDRI 影子承接板跟脚底走
  hdriBg.syncSky(); // HDRI 背景球跟相机（球面直采，必须每帧对齐，否则走近/转头会穿帮）

  /* ── 推进主播放头（所有泳道共享） ── */
  if (isPlaying) {
    globalTime += dt * globalSpeed;
    const docDur = recomputeDocDuration();
    /* 没有任何动画接管：播放头不空转（纯摆姿势时时间码不该一直往上跑） */
    if (docDur <= 0) globalTime = 0;
    else if (globalLoop && globalTime > docDur) globalTime %= docDur;
  }

  /* 为每条激活的泳道计算本地时间并应用到对应角色骨骼（姿势模式下不抢骨骼） */
  applyLanes(false);
  syncScriptProps(); // 脚本动画的道具跟同一个播放头走（播放时不跳播放头也要动）
  syncScriptRoot(); // 脚本动画的根运动跟同一个播放头走（播放时角色真的在挪位）
  if (updateCorrectives()) renderDirty = true; // 矫正键跟着姿势走；变了才标脏重绘
  if (updateNatupy(dt, isPlaying)) renderDirty = true; // NatuPy 胸部惯性：播放时推进，暂停时冻结当前形变

  const cw = container.clientWidth, ch = container.clientHeight;
  /* 换外观也要重绘：换色不动轨道、不改尺寸，上面那三条都拦不住它。 */
  if (renderDirty || isPlaying || cw !== lastRenderW || ch !== lastRenderH || lookVersion !== lastLookVersion) {
    renderer.render(scene, camera);
    renderDirty = false;
    lastRenderW = cw;
    lastRenderH = ch;
    lastLookVersion = lookVersion;
  }
}

/* ── 3D 里点选 / 拖拽物体（见 src/core/propPick.js 的交互约定）──
   全部挂在容器（canvas 的父节点）的**捕获阶段**：
   · 早于 canvas 上的 OrbitControls → 拖物体时视角不转（物体不会「跑出手心」）；
   · 晚于 poseController 的 window 捕获 pointerdown → 姿势命中关节球会先被拦走，物体不抢手柄；
   · 早于 canvas 上的 click 与下面的参考图拾取 → 拖完释放的合成 click 在这里消费掉，
     不会顺手选中身后的参考图、也不会「点空白 = 退出姿势模式」。
   手感（与人体一致）：**点物体 = 选中并出现操作手柄（默认「移动」档）**，双击手柄/物体换档
   （移动 → 旋转 → 缩放 → 移动），**点空白 = 取消所有物体操作项**（gizmo / 选中圈 / 面板选中）。
   拖法：拖 / Ctrl/⌘ = 水平移动（跟布景物件同口径），Shift = 抬高，Ctrl+Shift = 等比缩放，Alt = 原地转朝向。
   不需要先开物体面板；角色挡在前面时拾取让给「点人进入姿势模式」（occluders 遮挡判定）。 */
/** 上一次选中的物体 id：换物体时把操作档位复位成默认「移动」 */
let lastPropSelected = null;
const propPicker = createPropPicker({
  props: propRuntime,
  camera,
  domElement: renderer.domElement,
  /* 角色网格当遮挡物：只在物体真有命中时才射线（见 propPick.js 的注释） */
  occluders: () => instances.flatMap((i) => i.pickables ?? []),
  onSelect: (id, item) => {
    /* 新选中一个物体 → 操作档位回到默认「移动」（和点人出旋转 gizmo 的默认手感一致） */
    if (id !== lastPropSelected) {
      lastPropSelected = id;
      ui?.propPanel?.setGizmoMode?.('translate');
    }
    ui?.propPanel?.select?.(id);
    if (item) ui?.toast.show(`已选中「${item.label}」· 拖/Ctrl=移动，Shift=上下，Ctrl+Shift=缩放，Alt=转朝向，双击换档`);
  },
  onDetach: (id, label) => ui?.toast.show(`已把「${label}」从骨骼上取下（改为自由摆放）`),
  onMove: (id) => ui?.propPanel?.select?.(id),
  onDragEnd: () => ui?.syncPropUI?.(),
});
/* 三档变换 gizmo：选中物体就出现（不用先开面板），档位由面板的 移动/旋转/缩放 或双击切换 */
const propGizmo = createPropGizmo({
  props: propRuntime,
  scene,
  camera,
  domElement: renderer.domElement,
  orbit,
  onChange: (id) => ui?.propPanel?.select?.(id), // 拖 gizmo 时数值输入框跟着走
  onEnd: () => ui?.syncPropUI?.(),
});
propGizmo.setMode(ui?.propPanel?.gizmoMode ?? 'translate'); // 与面板默认档对齐
const propPointerDown = (e) => {
  if (e.button !== 0 || e.target !== renderer.domElement) return;
  if (propGizmo.axis || propGizmo.dragging) return; // 压在手柄上 → 让给 TransformControls
  if (!propPicker.beginDrag(e.clientX, e.clientY, {
    shift: e.shiftKey,
    alt: e.altKey,
    ctrl: e.ctrlKey || e.metaKey, // mac 的 ⌘ 也算「缩放」
  })) return;
  e.stopPropagation(); // 抢在 OrbitControls 前 → 拖物体时视角不转
  e.preventDefault();
};
const propPointerMove = (e) => {
  if (!propPicker.dragging) return;
  /* 高 Hz 鼠标（125–1000Hz pointermove）逐事件跑 moveDrag + 面板同步是白烧：
     只记最后一个位置，animate 里每帧消费一次（gizmo 路径不经过这里，故它快）。
     renderDirty 必须在这里标：本 handler 捕获期 stopPropagation，把 2870 行
     bubble 相位的 container pointermove→renderDirty 整条拦死了——不标脏的话
     拖拽全程画布不重绘，松手那一帧才补上 = 「拖完才跑过去」。 */
  propPointerMove.pending = [e.clientX, e.clientY];
  renderDirty = true;
  e.stopPropagation();
  e.preventDefault();
};
const propPointerUp = () => {
  propPointerMove.pending = null;   // 松手后残留的最后一笔不再消费
  if (propPicker.dragging) propPicker.endDrag();
};
container.addEventListener('pointerdown', propPointerDown, true);
container.addEventListener('pointermove', propPointerMove, true);
window.addEventListener('pointermove', propPointerMove, true); // 拖出画布也不丢（同 poseController）
window.addEventListener('pointerup', propPointerUp, true);
window.addEventListener('pointercancel', propPointerUp, true);
/* hover 手型：压在物体上给 move 光标。
   挂在 **window 冒泡阶段** = 事件传播的最后一站。放 canvas 上不行：poseController 的 hover 也绑在
   canvas 冒泡，而且换角色会重建 controller 重新 bind（注册得比我们晚），谁最后写就归谁 ——
   只有 window 冒泡这一站能保证「物体手型」是最后一次写入。
   手柄优先：'pointer'（压着关节球）/ 'grabbing'（拖拽中）不覆盖；离开物体时撤掉自己设的 'move'。
   不 stopPropagation —— 物体面板收起时 OrbitControls 要靠 pointermove 转视角。 */
window.addEventListener('pointermove', (e) => {
  const dom = renderer.domElement;
  if (propPicker.dragging) return;
  if (propGizmo.axis || propGizmo.dragging) return; // 压着 gizmo 手柄：光标归 TransformControls
  const cur = dom.style.cursor;
  if (e.target !== dom) {
    if (cur === 'move') dom.style.cursor = ''; // 移到面板 / 工具栏上：手型要撤
    return;
  }
  if (cur === 'pointer' || cur === 'grabbing') return;
  if (cur === 'move') dom.style.cursor = ''; // 撤掉上一帧的残留
  if (propPicker.hoverAt(e.clientX, e.clientY)) dom.style.cursor = 'move';
});
/* 点空白 = 取消所有物体操作项（选中圈 / gizmo / 面板选中）。
   点中物体那一次 click 已被 consumeClick 吃掉；拖完（视角或物体）的合成 click 也不算。 */
let propDownAt = null;
container.addEventListener('pointerdown', (e) => {
  if (e.target === renderer.domElement) propDownAt = { x: e.clientX, y: e.clientY };
}, true);
container.addEventListener('click', (e) => {
  if (e.target !== renderer.domElement) return;
  if (propPicker.consumeClick(e.clientX, e.clientY)) {
    e.stopPropagation(); // 点中物体 / 刚拖完：不交给参考图拾取，也不触发「点空白 = 退出姿势模式」
    return;
  }
  if (propDownAt && Math.hypot(e.clientX - propDownAt.x, e.clientY - propDownAt.y) > 5) return; // 拖出来的合成 click
  if (propGizmo.axis) return; // 点在 gizmo 手柄上
  if (propPicker.hoverAt(e.clientX, e.clientY)) return; // 点在物体上（选中已由 pointerdown 完成）
  if (!propPicker.selected) return;
  propPicker.setSelected(null);
  lastPropSelected = null;
  ui?.propPanel?.select?.(null);
}, true);
/* 双击 gizmo 手柄 / 双击物体 = 换档（移动 → 旋转 → 缩放 → 移动），省得去面板点按钮 */
const PROP_MODE_NEXT = { translate: 'rotate', rotate: 'scale', scale: 'translate' };
const PROP_MODE_LABEL = { translate: '移动', rotate: '旋转', scale: '缩放' };
container.addEventListener('dblclick', (e) => {
  if (e.target !== renderer.domElement) return;
  const onGizmo = propGizmo.visible && !!propGizmo.axis;
  if (!onGizmo && !propPicker.hoverAt(e.clientX, e.clientY)) return; // 双击空白：交给姿势 / 其它逻辑
  const next = PROP_MODE_NEXT[propGizmo.mode] ?? 'translate';
  if (ui?.propPanel?.setGizmoMode) ui.propPanel.setGizmoMode(next);
  else propGizmo.setMode(next);
  ui?.toast.show(`物体操作：${PROP_MODE_LABEL[next]}（再双击继续切档）`);
  e.stopPropagation();
}, true);

/* ── 3D 里点选参考图平面 ──
   监听挂在容器（canvas 的父节点）的**捕获阶段**：先于 canvas 上的角色拾取，
   点到参考图就选中它并拦住事件，不顺手把身后的角色也换了。
   用 click 而不是 pointerdown —— OrbitControls 只吃 pointer*，拖拽转视角不受影响。 */
container.addEventListener(
  'click',
  (e) => {
    const id = refPlanes.pickAt(e.clientX, e.clientY, renderer.domElement);
    if (!id) return;
    e.stopPropagation();
    ui?.syncRefPlaneUI?.();
    ui?.toast.show(`已选中参考图「${refPlanes.get(id)?.label ?? id}」`);
  },
  true,
);

/** 模型包围盒（调试 / 校验取景用） */
function boundsOf(obj) {
  if (!obj) return null;
  obj.updateWorldMatrix(true, true);
  const box = new THREE.Box3().setFromObject(obj);
  return {
    min: box.min.toArray(),
    max: box.max.toArray(),
    size: box.getSize(new THREE.Vector3()).toArray(),
  };
}

/** 场上全部素体在世界 XZ 上的占地（包围盒投影）：道具落点要避开人，见 propKit.freeSpotOf */
function characterFootprints() {
  const out = [];
  for (const inst of instances) {
    const b = boundsOf(inst?.char?.root ?? inst?.holder);
    if (!b) continue;
    out.push({
      x: (b.min[0] + b.max[0]) / 2,
      z: (b.min[2] + b.max[2]) / 2,
      w: b.size[0],
      d: b.size[2],
    });
  }
  return out;
}

// ── 5. 调试 / 测试钩子：暴露内部状态，便于自动化验证 ──
if (stageOpts.debug) window.__poseDebug = {
  /** 验收 / 参考视频导出（与 stageApi.exportPreviewVideo 同一条，供 e2e / CLI 直连） */
  exportPreviewVideo: (opts) => exportPreviewVideo(opts),
  /** 首个素体与控制器就绪（异步加载门禁） */
  ready,
  isReady: () => !!controller,
  /** 矫正 shape key 总开关（A/B 对比用）：0 全关、1 按弯量驱动 */
  setCorrectives: (v) => { corrScale = v ? 1 : 0; renderDirty = true; },
  /** NatuPy 胸部惯性（NatuPy 移植）：查询 / 开关 / 调体积·内衣·软硬 */
  natupy: natupyApi,
  /** 主动标脏一帧：按需渲染下，面板套姿势这类「只改骨骼不碰指针」的动作
   *  没有别的脏源（素体没 morph 键时矫正键检测也兜不住），不标画布停在旧帧 */
  invalidate: () => { renderDirty = true; },
  /** 各成员矫正键当前 influence（核对驱动是否生效） */
  corrState: () => instances.map((i) => ({
    dict: Object.keys(i.char?.skinnedMeshes?.[0]?.morphTargetDictionary ?? {}),
    infl: [...(i.char?.skinnedMeshes?.[0]?.morphTargetInfluences ?? [])],
  })),
  get mode() {
    return controller ? controller.poseMode : false;
  },
  get drag() {
    return controller ? controller.drag : null;
  },
  get controller() {
    return controller;
  },
  get hips() {
    return controller ? controller.hips : null;
  },
  get handleSpheres() {
    return controller ? controller.handleSpheres : [];
  },
  get characterKey() {
    return active ? active.char.cfg.key : null;
  },
  get character() {
    return active ? active.char : null;
  },
  /* 多人：场上全部角色（轻量视图，避免序列化整个场景图） */
  get instances() {
    return instances.map((i) => ({
      id: i.id,
      key: i.char.cfg.key,
      active: i === active,
      x: i.holder.position.x,
      y: i.holder.position.y,
      z: i.holder.position.z,
    }));
  },
  get activeId() {
    return active ? active.id : null;
  },
  setPoseMode: (on) => (controller ? controller.setPoseMode(on) : false),
  togglePoseMode: () => (controller ? controller.togglePoseMode() : false),
  resolveIKRoute: (bone) => (controller ? controller.resolveIKRoute(bone) : null),
  boneByShortName: (name) => (controller ? controller.boneByShortName(name) : null),
  switchCharacter,
  addMember,
  removeMember,
  /* 多人批量入库：素体清单与「裁到 N 个」都走既有 addMember / removeMember */
  setMembers,
  memberHips: () => instances.map((i) => i.char.hips),
  members: () => instances.map((i) => ({ id: i.id, key: i.char.cfg.key, x: i.holder.position.x })),

  getLanes,
  getPlayerTime: () => (active?.player ? active.player.time : -1),
  getClips: () => (active ? active.clips : []),
  getPlayerClip: () => active?.player?.clip ?? null,
  recordKeyframe,
  addCustomAnimation,
  removeAnimation,
  getClipSpan,
  setClipDuration,
  trimClipFloor,
  serializeAnimation,
  serializeAllAnimations,
  importAnimationText,
  importAnimationToTimeline,
  recordPoseKeyframes,
  recordPoseKeyframe,
  captureSkeletonPose,
  setTimelineEase,
  getTimelineEase,
  applyPresetAsKeyframe,
  setAutoKey,
  getAutoKey,
  clipTimeOfActive: () => currentClipTime(active),
  addLane,
  removeLane,
  updateLane,
  /** 显式接管 / 解除接管动画（'' 或 null = 解除） */
  selectAnimation,
  /** 动作片段：原语 → 可复用 Clip 挂到当前角色并接管（agent 经 motion/clip 驱动） */
  addMotionClip,
  /** 泳道静音：静音的动画不再每帧写骨骼（导入的姿态留着） */
  setLaneMute: (laneId, muted) => updateLane(laneId, { muted: !!muted }),
  /** 当前角色的动画接管状态 */
  animStatus: () => animStatusOf(active),
  seekGlobalTime,
  setGlobalPlaying,
  setGlobalLoop,
  getGlobalTime,
  switchLook: () => {
    const key = applyLook(getLook() === 'studio' ? 'dark' : 'studio');
    if (hdriBg.mode === 'hdri') hdriBg.refresh();
    return key;
  },
  getLook: () => getLook(),
  bounds: () => boundsOf(active ? active.char.root : null),
  camera,
  renderer,
  scene,
  group,
  /** 轨道控制器（测试要能真的转视角：billboard 跟随 / 取景断言靠它） */
  orbit,
  // OpenPose 导入/导出（测试钩子）
  importOpenPose: (input, opts) => (controller ? controller.importOpenPose(input, opts) : null),
  exportOpenPose: (opts) => (controller ? controller.exportOpenPose(opts) : null),
  // ── 关节活动域（标定脚本、动画生成脚本与测试共用这一条入口）──
  presets: () => PRESETS,
  /** 宿主命令通道与状态快照：E2E 直接对着面板那条入口断言，不碰面板的 DOM */
  hostCommands,
  hostState,
  get hostUi() {
    return document.documentElement.hasAttribute(HOST_UI_ATTR);
  },
  applyRecords: (records, opts) => (controller ? controller.applyRecords(records, opts) : null),
  clampPoseLimits: () => (controller ? controller.clampPoseLimits() : null),
  /** 角色加载时量好的网格表面半径（关节球半径来源） */
  bodyRadii: () => (controller ? controller.hips?.userData?.bodyRadii ?? null : null),
  /** 关节手柄：颜色 / 尺寸（「手柄 = 人体显示比例」的验证入口：
      sizeK = 身体粗细系数，worldR = 目标世界半径（米），effR = 世界矩阵里的实际世界半径，
      bodyR = 该处网格表面半径 —— 断言 effR 对 bodyR 的比例与缩放无关，就看这四个数。
      ⚠ effR 取世界矩阵第一列的**长度**：`elements[0]` 只是 x 分量，旋转骨（手臂/肩这类
      轴被转 90° 的骨）读出来是 0，旧口径量不到真实世界半径。 */
  handleScales: () => (controller
    ? controller.handleSpheres.map((s) => {
        s.updateMatrixWorld(true);
        const e = s.matrixWorld.elements;
        const short = String(s.userData.bone?.name ?? '').replace(/^mixamorig\d*[:._-]*/i, '');
        return {
          bone: s.userData.bone?.name ?? null,
          sizeK: +(s.userData.sizeK ?? 1).toFixed(3),
          scale: +s.scale.x.toFixed(3),
          color: `#${s.material.color.getHexString()}`,
          visible: s.visible,
          worldR: +(s.userData.worldR ?? 0).toFixed(4),
          effR: +(Math.hypot(e[0], e[1], e[2]) * 0.018 * controller.unitComp).toFixed(4),
          boneScale: +(s.userData.bone?.scale.x ?? 1).toFixed(4),
          bodyR: +((s.userData.bodyR ?? controller.hips?.userData?.bodyRadii?.[short]) ?? 0).toFixed(4),
        };
      })
    : []),
  /** 拖人物走位状态（真实指针链路验证用） */
  get bodyDrag() {
    return controller?.bodyDrag ?? null;
  },
  get pendingDrag() {
    return controller?.pending ?? null;
  },
  /** 这一笔落在哪：拖关节 / 拖整个人 / 没点到（point 取成数组，别把 THREE 对象丢给 CDP） */
  pickBodyTarget: (x, y) => {
    const t = controller?.pickBodyTarget({ clientX: x, clientY: y }) ?? null;
    return t ? { kind: t.kind, dist: +(t.dist ?? 9999).toFixed(1), point: t.point ? t.point.toArray() : null } : null;
  },
  setBodyRadii: (radii) => (controller ? controller.setBodyRadii(radii) : null),

  solveCCD: (chain, effector, target) => (controller ? controller.solveIK(chain, effector, target) : null),
  // 姿态参考图导出（骨架图 / 剪影图 / 深度图）
  exportPoseImages: (opts) => exportPoseImages(opts),
  /** 库预览的透明黏土图：批量入库（scripts/batchPoseImages.mjs）与 preview 命令
      （scripts/poseLib.mjs）共用这一条，画面上只有场上这些角色与物体 */
  exportClayImage: (opts) => renderClayPose({
    renderer,
    scene,
    camera,
    group,
    subjects: instances.map((i) => i.holder),
    hipsList: instances.map((i) => i.char.hips),
    props: propRuntime?.objects?.() ?? [],
    hide: controller ? [controller.tcHelper, controller.moveGizmoHelper, ...controller.handleSpheres].filter(Boolean) : [],
    ...opts,
  }),
  // ── rig 主体：导出 / 套用（UI、关键帧、测试共用这一条入口）──
  exportSelfSubject: (opts) => (controller ? controller.exportSelfSubject(opts) : null),
  applySubject: (subject, opts) => (controller ? controller.applySubject(subject, opts) : null),
    /** 接地（脚本生成姿态时用） */
    groundPose: () => (controller ? controller.ground() : null),
  /** 姿势库面板实例（E2E 测试 / 调试用） */
  get library() {
    return ui?.library ?? null;
  },
  // ── 场景文件 v2：整场导出 / 套用（N 副骨架 + M 个物体 + 机位），UI / E2E / 脚本共用这一条入口 ──
  exportSceneFile: (opts) => exportSceneFile(opts),
  /** 整场 → binary glb（Blender 交换口径：相机 + 角色蒙皮）。 */
  exportSceneGLB: () => exportSceneGLB(),
  applySceneFile: (file, opts) => applySceneFile(file, opts),
  /** 场景文件文本 → 文件对象（解析 + 校验，套用前的门禁） */
  parseSceneText: (text) => parseSceneFile(text),
  sceneFileToText,
  summarizeSceneFile,
  /** Neo Studio 宿主桥状态：单机部署 null，被宿主装进 iframe 时是 {caps} */
  get neo() {
    return neoBridge ? { caps: neoBridge.caps } : null;
  },
  /** 部署根（public/ 产物 URL 的前缀）：站点根 '/'，宿主前缀 '/pose-dist/' —— 素体 404 的回归锁 */
  deployBase: DEPLOY_BASE,
  assetUrl: (p) => assetUrl(p),
  /** 工具条收起状态：true = 只留第一行（T 键 / 左下角开关） */
  get chrome() {
    return ui?.chromeCollapsed ?? null;
  },
  /** 物体运行时（E2E 直接查「道具真的进了场景」） */
  get props() {
    return propRuntime;
  },
  listProps: () => propRuntime.list(),
  // ── 参考图层：E2E 上传 / 变换 / billboard / 「导出图不含它」断言的口子 ──
  refPlanes: {
    add: (subject) => refPlanes.add(subject),
    list: () => refPlanes.list(),
    count: () => refPlanes.count(),
    get: (id) => refPlanes.get(id),
    update: (id, patch) => refPlanes.update(id, patch),
    remove: (id) => refPlanes.remove(id),
    clear: () => refPlanes.clear(),
    select: (id) => refPlanes.select(id),
    get selectedId() {
      return refPlanes.selectedId;
    },
    setVisibleAll: (on) => refPlanes.setVisibleAll(on),
    get allVisible() {
      return refPlanes.allVisible;
    },
    setAimToCamera: () => refPlanes.setAimToCamera(),
    setGridVisible: (on) => refPlanes.setGridVisible(on),
    exportSubjects: () => refPlanes.exportSubjects(),
    applySubjects: (subjects) => refPlanes.applySubjects(subjects),
    /** 场景里的参考图子树（e2e 判「导出时整层隐藏」的可见性快照） */
    get object3D() {
      return refPlanes.group;
    },
  },
  propOptions: () => propRuntime.options(),
  // ── 素人显隐：全景「只看全景」的 E2E 断言口子（隐藏后所有 holder 不可见） ──
  get subjectsVisible() {
    return subjectsVisible;
  },
  setSubjectsVisible: (on) => setSubjectsVisible(on),
  // ── 材质档：clay 黏土 / source 源材质（出片级 PBR）；导演台「源材质/黏土」钮接这条 ──
  get materialMode() {
    return materialMode;
  },
  setMaterialMode: (mode) => setMaterialMode(mode),
  /**
   * 视口取像素（测试探针）：离屏渲染目标 + GPU 读回，绕开画布回读在 headless 下的黑帧。
   * 渲染目标按当前绘制缓冲尺寸建，中心像素 = 视口中心射线命中的那一像素（与屏幕逐像素对齐）。
   * 只读不改现场：渲染目标用完即 dispose，viewport/scissor/渲染目标全部还原。
   */
  readViewportPixels: (x = null, y = null, w = null, h = null) => {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    const full = !(w > 0) || !(h > 0);
    const pw = Math.max(1, Math.round(w ?? size.x));
    const ph = Math.max(1, Math.round(h ?? size.y));
    const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.UnsignedByteType, format: THREE.RGBAFormat });
    const prevTarget = renderer.getRenderTarget();
    const prevVp = renderer.getViewport(new THREE.Vector4());
    const prevScissor = renderer.getScissorTest();
    renderer.setScissorTest(false);
    renderer.setRenderTarget(rt);
    renderer.setViewport(0, 0, size.x, size.y);
    renderer.render(scene, camera);
    const gx = Math.max(0, Math.min(size.x - 1, Math.round(x ?? (size.x - pw) / 2)));
    const gy = Math.max(0, Math.min(size.y - 1, Math.round(y ?? (size.y - ph) / 2)));
    const rw = Math.min(pw, size.x - gx);
    const rh = Math.min(ph, size.y - gy);
    const buf = new Uint8Array(rw * rh * 4);
    renderer.readRenderTargetPixels(rt, gx, gy, rw, rh, buf);
    renderer.setRenderTarget(prevTarget ?? null);
    renderer.setViewport(prevVp.x, prevVp.y, prevVp.z, prevVp.w);
    renderer.setScissorTest(prevScissor);
    rt.dispose();
    return full ? { x: gx, y: gy, w: rw, h: rh, px: [buf[0], buf[1], buf[2]] } : { x: gx, y: gy, w: rw, h: rh, data: buf };
  },
  /** 左侧时间轴面板显/收（UI 默认收起；E2E 要点面板 DOM 时先用它打开。
      开 = 清 inline 回 CSS 的 display:flex，塞 block 会砸掉面板内部栅格） */
  openTimeline: (on = true) => {
    const el = document.getElementById('timelinePanel');
    if (!el) return false;
    el.style.display = on ? '' : 'none';
    return el.style.display !== 'none';
  },
  /** 场上全部 holder 的可见性快照（e2e 判「隐藏 = 整批不可见、恢复 = 整批可见」） */
  subjectVisibility: () => instances.map((i) => ({ id: i.id, visible: i.holder.visible })),
  // ── HDRI 全景背景：E2E「真解码进场景 / 全景↔纯色来回 / 导出后背景复原」的口子 ──
  hdri: {
    get mode() {
      return hdriBg.mode;
    },
    get loaded() {
      return hdriBg.loaded;
    },
    get label() {
      return hdriBg.label;
    },
    /** 全景档视角偏好（度数）：e2e 判「下拉选的档 = 相机落的档 = 退档记住的档」 */
    get viewFov() {
      return hdriBg.viewFov;
    },
    info: () => hdriBg.info(),
    /** 两轨分开读数：照明轨原图（PMREM 源头）与显示轨（背景真身） */
    rawInfo: () => hdriBg.rawInfo,
    /** 显示轨像素（RGBA 字节，等距柱状原图序，与背景球同一份）：面板底图 / e2e 像素级口径对表用 */
    get displayPixels() {
      return hdriBg.displayPixels;
    },
    /** 影子承接板 / 投影开关（e2e 判「HDRI 地面透视 + 有影可收」） */
    get groundCatcher() {
      return hdriBg.groundCatcher;
    },
    get shadowOn() {
      return hdriBg.shadowOn;
    },
    /** 全景档相机与走位地板（e2e 判「能向下走位 / 视线高度 / 视角滑杆作用到相机」） */
    view: () => ({
      targetY: orbit.target.y,
      maxPolarDeg: Math.round((orbit.maxPolarAngle * 180) / Math.PI),
      moveFloorY: controller?.moveFloorY ?? null,
      fov: Math.round(camera.fov),
      viewFov: hdriBg.viewFov,
    }),
    /** 模拟拖走位箭头的地板钳制结果（走 dy 后 holder 落点） */
    simMove: (dx = 0, dy = 0, dz = 0) => controller?.simMoveDrag(dx, dy, dz) ?? { ok: false },
    loadFromFile: (f) => hdriBg.loadFromFile(f),
    useHdri: () => hdriBg.useHdri(),
    useColor: () => hdriBg.useColor(),
    /** 背景球（等距柱状直采）：e2e 与标定脚本要能直接摸到球 / 它的 map */
    get skyMesh() {
      return hdriBg.skyMesh;
    },
    syncSky: () => hdriBg.syncSky(),
    toggle: () => hdriBg.toggle(),
    refresh: () => hdriBg.refresh(),
    setViewFov: (deg) => hdriBg.setViewFov(deg),
    rebuildDisplay: (opts) => hdriBg.rebuildDisplay(opts),
    dispose: () => hdriBg.dispose(),
  },
  /** 场地资产（全景产物 → 点云装填）：e2e 与调试要能直接读闸门结果 / 标定 / 场景里的点云 */
  location: {
    /** 装填层现场（isPoints / 顶点数 / 是否在场景里 / 线框 / 显隐） */
    info: () => locationStage.info(),
    /** 装填出来的点云对象（e2e 判「__poseSplat__ 真进了场景 + 顶点数对表 meta」） */
    get pointsMesh() {
      return scene.getObjectByName('__poseSplat__') ?? null;
    },
    get boxMesh() {
      return scene.getObjectByName('__poseSplatBox__') ?? null;
    },
    /** 当前标定记录（写进场景文件 location 主体的那一份） */
    calibration: () => locationStage.calibration,
    /** 写进场景文件的 location 主体（无 = null） */
    subject: () => locationImport.subject(),
    /** 面板读数（闸门 / 标定 / 深度体检的同一份文本行） */
    report: () => locationImport.info().report,
    /** 面板完整读数（label / 深度体检结果 / 上一次拒收原因），e2e 判深度 EXR 用 */
    panelInfo: () => locationImport.info(),
    /** 直接喂 panoramaToSplat 产物装填（e2e 绕过文件框用） */
    load: (res, opts) => locationStage.load(res, opts),
    setVisible: (v) => locationStage.setVisible(v),
    setBoxVisible: (v) => locationStage.setBoxVisible(v),
    setPointSize: (s) => locationStage.setPointSize(s),
    clear: () => locationStage.clear(),
    dispose: () => locationStage.dispose(),
  },

  /**
   * 全景框选 → 机位（全景标定 P0-2，见 ui/panoCropPanel.js）。
   * e2e 要判「拖框出来的数字对表 panoMath」「写机位后相机真变了」「反查闭合」，
   * 全部走面板本体，不在钩子里重算一遍几何。
   */
  panoCrop: {
    /** 面板完整读数（底图 / 框 / 内参 / 地平线拟合 / 现机位 / 报告文本） */
    info: () => ui?.panoCropPanel?.info?.() ?? null,
    /** 底图（e2e 用 dataURL 喂合成全景，不必真点文件框） */
    setSourceDataUrl: async (url, label) => (await ui?.panoCropPanel?.loadSourceFromDataUrl?.(url, label)) ?? null,
    /** 直接喂框（拖框的等价物，坐标是 pano-u） */
    setCrop: (crop) => ui?.panoCropPanel?.setCrop?.(crop) ?? null,
    /** 框 → 机位（写 three 相机 + orbit 目标） */
    applyCrop: () => ui?.panoCropPanel?.applyCrop?.() ?? null,
    /** 现机位 → 框（反查，按方向） */
    reverse: () => ui?.panoCropPanel?.reverseLookup?.() ?? null,
    /** 现机位读数 { camera, target, fovDeg } */
    view: () => ui?.panoCropPanel?.liveView?.() ?? null,
    /** 清框 / 清描点（e2e 每一步从干净状态开始） */
    clear: () => (ui?.panoCropPanel?.clear?.(), null),
    /** 描点拟合（画布坐标点列表 → panoMath 闭式拟合） */
    fitHorizon: (points) => {
      const panel = ui?.panoCropPanel;
      if (!panel) return null;
      panel.clear?.();
      const size = panel.info?.().canvas;
      const canvas = document.querySelector('#panoCropPanel canvas');
      const rect = canvas?.getBoundingClientRect?.();
      (points ?? []).forEach((p) => {
        canvas?.dispatchEvent?.(new PointerEvent('pointerdown', {
          bubbles: true, pointerId: 1, pointerType: 'mouse', isPrimary: true, button: 0,
          clientX: rect.left + (p.x * rect.width) / (size?.width || rect.width),
          clientY: rect.top + (p.y * rect.height) / (size?.height || rect.height),
        }));
      });
      return panel.fitHorizon?.() ?? null;
    },
    /** 地平线拟合 → 写机位俯角 */
    applyHorizon: () => ui?.panoCropPanel?.applyHorizon?.() ?? null,
    /** 相机现状（e2e 判「写机位后相机真动了」） */
    camera: () => ({
      position: camera.position.toArray(),
      target: orbit.target.toArray(),
      fov: camera.fov,
      aspect: camera.aspect,
      /** 视角控制是否开着（e2e 判「拖框期间全景冻住、松手交还」） */
      orbitEnabled: !!orbit.enabled,
    }),
    /** 相机位姿 + 画布 rect（e2e 在 Node 侧用同一份位姿复算屏幕矩形 → 框，逐值对表视口框选） */
    cameraPose: () => {
      const rect = renderer.domElement.getBoundingClientRect();
      return {
        position: camera.position.toArray(),
        quaternion: camera.quaternion.toArray(),
        fov: camera.fov,
        aspect: camera.aspect,
        rect: { left: rect.left, top: rect.top, width: rect.width, height: rect.height },
        rotationYDeg: ui?.panoCropPanel?.info?.()?.rotationYDeg ?? 0,
      };
    },
    /** 上下翻转：读（不传参）/ 写（传 true/false） */
    flipV: (on) =>
      (on === undefined ? ui?.panoCropPanel?.flipV?.() ?? null : ui?.panoCropPanel?.setFlipV?.(on) ?? null),
    /** 底图 u 起点口径：读（不传参）/ 写（传 PANOMATH_U_ORIGIN 里的数） */
    uOrigin: (origin) =>
      (origin === undefined ? ui?.panoCropPanel?.uOrigin?.() ?? null : ui?.panoCropPanel?.setUOrigin?.(origin) ?? null),
    /** 视口框选：开关（读传 undefined，写传 true/false） */
    viewPick: (on) =>
      (on === undefined ? panoViewPick.active() : panoViewPick.setActive(on)),
    /** 视口框选控制器现状（active / 拖到哪 / 最后落框与失败原因） */
    viewPickInfo: () => panoViewPick.info(),
    /** 直接把屏幕矩形（client 坐标两点）算成框落进面板 —— 与真拖框同一条数学，e2e 判数值用 */
    viewPickRect: (a, b) => panoViewPick.pickRect(a, b),
  },

  /** 加道具（propKey 例：builtin:chair / builtin:table / glb:sword.glb） */
  addProp: (opts) => propRuntime.addProp(opts),
  removeProp: (id) => propRuntime.removeProp(id),
  clearProps: () => propRuntime.clearAll(),
  setPropTransform: (id, t) => propRuntime.setTransform(id, t),
  attachProp: (opts) => propRuntime.attachToBone(opts),
  detachProp: (id) => propRuntime.detach(id),
  propBones: (hips = null) => propRuntime.boneListOf(hips ?? active?.char?.hips ?? null),
  get propRegistryInfo() {
    return propRuntime.registryInfo;
  },
  /** 物体面板实例（E2E 断言下拉框条目数 / 选中项用） */
  get propPanel() {
    return ui?.propPanel ?? null;
  },
  /** 视口物体点选 / 拖拽实例（E2E 判「面板收起时不拾取」「选中圈在不在场景」用） */
  get propPicker() {
    return propPicker;
  },
  /** 物体变换 gizmo（E2E 判「几档模式 / 手柄可见 / 挂点物体不出 gizmo」用） */
  get propGizmo() {
    return propGizmo;
  },
  /** 物体包围盒的屏幕位置（E2E 真实鼠标点选/拖拽的落点；圆环不参与测量） */
  screenPosOfProp(id) {
    const obj = propRuntime.objectOf(id);
    if (!obj) return null;
    obj.updateWorldMatrix(true, true);
    const box = new THREE.Box3();
    obj.traverse((o) => {
      if (o.isMesh && o.geometry?.attributes?.position) box.expandByObject(o);
    });
    if (!Number.isFinite(box.min.x)) return null;
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    center.project(camera);
    const rect = renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + (center.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-center.y * 0.5 + 0.5) * rect.height,
      center: box.getCenter(new THREE.Vector3()).toArray(),
      size: size.toArray(),
      min: box.min.toArray(),
      max: box.max.toArray(),
    };
  },
  /** 参考图面板实例（E2E 断言「上传后 DOM 列表与运行时同源」用） */
  get refPlanePanel() {
    return ui?.refPlanePanel ?? null;
  },
  // 屏幕坐标：某骨骼 / 关节球在页面中的像素位置（E2E 测试用）
  screenPosOf(boneName) {
    if (!controller) return null;
    const b =
      typeof boneName === 'string' ? controller.boneByShortName(boneName) : boneName;
    if (!b) return null;
    const p = new THREE.Vector3();
    b.getWorldPosition(p);
    p.project(camera);
    const rect = renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + (p.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-p.y * 0.5 + 0.5) * rect.height,
    };
  },
  // 屏幕坐标：指定角色（实例 id）的某骨骼在页面中的像素位置（多人 E2E 测试用）
  screenPosOfInstance(id, boneName) {
    const inst = instances.find((i) => i.id === id);
    if (!inst) return null;
    let b = null;
    inst.char.hips.traverse((o) => {
      if (!o.isBone) return;
      if (o.name.replace('mixamorig', '') === boneName) b = o;
    });
    if (!b) return null;
    const p = new THREE.Vector3();
    b.getWorldPosition(p);
    p.project(camera);
    const rect = renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + (p.x * 0.5 + 0.5) * rect.width,
      y: rect.top + (-p.y * 0.5 + 0.5) * rect.height,
    };
  },
  // 世界坐标：某骨骼当前世界位置（E2E 测试用）
  worldPosOf(boneName) {
    if (!controller) return null;
    const b =
      typeof boneName === 'string' ? controller.boneByShortName(boneName) : boneName;
    if (!b) return null;
    const p = new THREE.Vector3();
    b.getWorldPosition(p);
    return { x: p.x, y: p.y, z: p.z };
  },
  simDrag: (sphere, dx, dy) => (controller ? controller.simDrag(sphere, dx, dy) : { ok: false }),
  /* 照片 → 3D 网格：参考网格查看器（E2E 用它断言 GLB 真的进了场景）+ 当前引擎 */
  get meshViewer() {
    return ui ? ui.meshViewer : null;
  },
  get photoEngine() {
    return ui ? ui.photoEngine : null;
  },
  /* 照片 → 素体（网页导入）：E2E 断言「闸门报什么 / 登记簿几条 / 自定义条目能否切换」 */
  get bodyImport() {
    return ui ? ui.bodyImport : null;
  },
  get bodyPanel() {
    return ui ? ui.bodyPanel : null;
  },
  /* ── 身材形变（P1）：面板实例 + 活动角色形变状态 + 直接套用（E2E 断言「滑杆 → 顶点真的动」）── */
  get bodyShapePanel() {
    return ui ? ui.bodyShapePanel : null;
  },
  /* ── 手部手势：面板实例 + 直接落手势 + 两侧手骨现状（E2E 断言「手势 → 指骨真的动」）── */
  get handPanel() {
    return ui ? ui.handPanel : null;
  },
  handStatus: () => controller?.handStatus?.() ?? null,
  handParams: (side = 'Left') => controller?.handParams?.(side) ?? null,
  /* 道具柄轴 vs 身体胶囊（E2E 断言「握进手里不穿模」：与 attachGrip 共用同一套胶囊口径）*/
  capsuleKeys: () => (active?.char?.hips ? detectSelfIntersection(active.char.hips).capsules.map((c) => c.key) : []),
  propProbe: (shaft, excludeKeys = []) =>
    active?.char?.hips
      ? checkPropPenetration([propCapsule(shaft, 'probe')], detectSelfIntersection(active.char.hips).capsules, { excludeKeys })
      : null,
  /** 照参数落手骨（握姿：屈/展照柄半径量测的那份）。只写指骨，绝不碰腕骨 ——
      走 gestureBoneEulers 时手势表里的 palmTilt/palmRoll 缺省值是 0，会把腕骨欧拉写成 0，
      导出时两腕退化成绑定值被跳过，卡片再打开就没有腕姿态（手跟着前臂走，看着就没握住）。 */
  applyHandCurl: ({ side = 'both', curl = null, spread = null } = {}) => {
    const shape = handBoneEulers({ side, curl, spread });
    const keys = Object.keys(shape?.bones ?? {});
    if (!keys.length) return { ok: false, error: '没有手骨参数（curl/spread 为空）' };
    const res = controller?.applyHandPose(shape, { history: false, label: '握姿' });
    ui?.syncHandUI?.();
    /* applyHandPose 没有返回值（void）：照骨数判成，不能把 undefined 当失败 */
    return res?.ok === false ? res : { ok: true, bones: keys.length };
  },
  /** 一键手势落骨（不经 UI：只动手骨，身体姿态与走位照旧不动） */
  applyHandGesture: (key, side = 'Left') => {
    const shape = gestureBoneEulers(side, key);
    if (!shape) return { ok: false, error: `没有这个手势：${key}` };
    const res = controller?.applyHandPose(shape, { history: false, label: '手势' });
    ui?.syncHandUI?.();
    return res ?? { ok: false, error: '当前角色还没有装载好' };
  },
  /** 手部复位（只动手骨：身体姿态与走位照旧不动） */
  resetHandPose: (opts = {}) => controller?.resetHandPose(opts) ?? false,

  bodyShapeState: () => active?.morph?.state?.() ?? null,
  applyBodyShape: (morph) => applyActiveMorph(morph),
  /** 活动角色蒙皮网格信息（E2E 取样比对形变前后顶点位移） */
  bodyMeshInfo: () => {
    const inst = active;
    if (!inst?.char?.skinnedMeshes?.length) return null;
    const mesh = inst.char.skinnedMeshes[0];
    const a = mesh.geometry.attributes.position.array;
    /* 抽样校验和：判「形变真的落到顶点上 / 复位真的回到原样」。全量求和没必要，抽样足够判等 */
    let sum = 0;
    for (let i = 0; i < a.length; i += 97) sum += a[i];
    return {
      verts: mesh.geometry.attributes.position.count,
      checksum: Math.round(sum * 1e4) / 1e4,
      soleLiftM: inst.morph?.soleLiftM ?? 0,
      supported: inst.morph?.supported ?? false,
      reason: inst.morph?.reason ?? null,
    };
  },

  /** 形变上下文（锚点 / 单位口径）—— E2E 与排障要能核对「锚点落在哪、单位是米还是厘米」 */
  bodyMorphDebug: () => {
    const ctx = active?.morph?.ctx;
    if (!ctx) return null;
    const out = { unitScale: ctx.unitScale, joints: {} };
    for (const [n, p] of Object.entries(ctx.joints)) out.joints[n] = p.map((v) => +v.toFixed(4));
    for (const k of ['hipsY', 'waistY', 'chestY', 'pelvisY', 'shoulderY', 'shoulderX', 'neckY', 'chestFrontZ']) out[k] = +ctx[k].toFixed(4);
    return out;
  },

  /** 自定义素体键名（localStorage 登记簿口径） */
  customCharacterKeys: () => customCharacterKeys(),
  /** 素体下拉全量条目（内置 + 自定义） */
  characterOptions: () => characterOptions(),
  /** 登记自定义素体（persist = 是否写 localStorage） */
  registerCharacter: (entry, opts) => registerCharacter(entry, opts),
  /** 从注册表删自定义素体（内置删不掉） */
  unregisterCharacter: (key, opts) => unregisterCharacter(key, opts),
};


// ── 6. 启动：加载默认素体 → 接线 UI → 进入渲染循环 ──
/* localStorage 里的自定义素体先进注册表，UI 建下拉时才有它们（脏条目静默忽略，不炸启动） */
loadCustomBodies();

/** 启动素体：`?char=bodyFemale` 指定（无头入库 / 按基座分组重渲染预览时用），认不出就默认第一项 */
function startupCharacterKey() {
  try {
    const key = new URLSearchParams(location.search).get('char');
    if (key && (CHARACTER_KEYS.includes(key) || customCharacterKeys().includes(key))) return key;
  } catch {
    /* 非浏览器环境 / 参数解析失败：走默认 */
  }
  return CHARACTER_KEYS[0];
}

if (stageOpts.autoStart) mount(startupCharacterKey())

  .then(() => {
    if (stageOpts.ui) setupUIEnv();
    animate();
    resolveReady(true);
  })
  .catch((err) => {
    /* 资源缺失等加载失败：回退到程序化骨架，保证编辑器可用 */
    console.warn('素体加载失败，回退程序化骨架：', err);
    return mount('rig')
      .then(() => {
        if (stageOpts.ui) setupUIEnv();
        animate();
        resolveReady(true);
      })
      .catch((err2) => {
        resolveReady(false);
        console.warn('初始化失败：', err2);
      });
  });

  // ── 库出口：销毁 + 控制器 ──
  function destroy() {
    disposed = true;
    window.removeEventListener("keydown", wasdKeyDown);
    window.removeEventListener("keyup", wasdKeyUp);
    window.removeEventListener("blur", wasdBlur);
    try { disposeScene?.(); } catch { /* ResizeObserver 已断 */ }
    try { orbit?.dispose?.(); } catch { /* 控制器已销毁 */ }
    try { renderer.dispose(); } catch { /* renderer 已释放 */ }
  }

  /* iframe-free 消费方（导演台 / 姿势页）直接要用的面。hostRuntime 只覆盖「宿主命令层对着的
     那份 runtime」，不含命令通道本身、相机句柄、多人清单与场景文件出入口 —— 那些原先只挂在
     debug 钩子上（opts.debug 才挂 window.__poseDebug），消费方拿不到，动作与机位全是静默失效。
     这里把它们正式出口；调试探针（readViewportPixels / handleScales / pickBodyTarget …）仍只在
     __poseDebug 上，不进公开面。 */
  const stageApi = {
    /** 验收 / 参考视频导出：逐帧多通道（黏土/深度/剪影/骨架）→ h264 mp4，给生成引擎做运动参考 */
    exportPreviewVideo: (opts) => exportPreviewVideo(opts),
    /** 宿主命令通道：动作分发器（dispatch(action, args) → {ok, data|error}），面板动作的唯一入口 */
    hostCommands,
    /** 画布状态快照（素体 / 人数 / 道具数 / 姿势模式 …），与 hostCommands 的 state 动作同一份 */
    hostState,
    /* ── 多人调度 ── */
    members: () => instances.map((i) => ({ id: i.id, key: i.char.cfg.key, x: i.holder.position.x })),
    memberHips: () => instances.map((i) => i.char.hips),
    setMembers,
    /* ── 相机与渲染句柄：机位（fov / 重置视角）与自取截图都要这三个 ── */
    camera,
    orbit,
    renderer,
    scene,
    group,
    bounds: () => boundsOf(active ? active.char.root : null),
    /* ── 场景文件 v2：整场导出 / 套用 / 解析（存为姿势、读回姿势、库卡片套场） ── */
    exportSceneFile: (opts) => exportSceneFile(opts),
    /** 整场 → binary glb（Blender 交换口径：相机 + 角色蒙皮）。导演台「送 Blender 渲染」用这条。 */
    exportSceneGLB: () => exportSceneGLB(),
    parseSceneText: (text) => parseSceneFile(text),
    sceneFileToText,
    summarizeSceneFile,
    /* ── 物体层 ── */
    get props() {
      return propRuntime;
    },
    listProps: () => propRuntime.list(),
    propOptions: () => propRuntime.options(),
    /* ── 外观 ── */
    applyLook,
    getLook: () => getLook(),
    switchLook: () => {
      const key = applyLook(getLook() === 'studio' ? 'dark' : 'studio');
      if (hdriBg.mode === 'hdri') hdriBg.refresh();
      return key;
    },
    /* ── 素体注册表（自定义基座） ── */
    customCharacterKeys: () => customCharacterKeys(),
    registerCharacter: (entry, opts) => registerCharacter(entry, opts),
    unregisterCharacter: (key, opts) => unregisterCharacter(key, opts),
    /* ── NatuPy 胸部惯性：查询 / 开关 / 调体积·内衣·软硬（仅成年女性体型自动启用） ── */
    natupy: natupyApi,
    /* ── 资源地址：assetBase 覆盖后的取数口径（消费方拼预览图 / 道具图用） ── */
    assetUrl: (p) => assetUrl(p),
    deployBase: DEPLOY_BASE,
    /* ── 姿态原语（控制器在素体就绪前是 null，一律给 false / null 不抛） ── */
    setPoseMode: (on) => (controller ? controller.setPoseMode(on) : false),
    togglePoseMode: () => (controller ? controller.togglePoseMode() : false),
    resolveIKRoute: (bone) => (controller ? controller.resolveIKRoute(bone) : null),
    boneByShortName: (name) => (controller ? controller.boneByShortName(name) : null),
    /* ── rig 主体（导出 / 套用单副骨架）与接地 ── */
    exportSelfSubject: (opts) => (controller ? controller.exportSelfSubject(opts) : null),
    applySubject: (subject, opts) => (controller ? controller.applySubject(subject, opts) : null),
    groundPose: () => (controller ? controller.ground() : null),
    /** 删画布上当前选中的一样东西：点中的物体优先，没物体选中时删当前素体（只剩一个不删）。
        返回 true = 删掉了东西，调用方该吃掉这个按键。键不在库里绑（ui:false 时 controls.js
        不挂），由 iframe-free 宿主页面自己绑 Delete / Backspace 调这条。 */
    deleteSelected: () => deleteSelected(),
    /* ── OpenPose 导入 / 导出 ── */
    importOpenPose: (input, opts) => (controller ? controller.importOpenPose(input, opts) : null),
    exportOpenPose: (opts) => (controller ? controller.exportOpenPose(opts) : null),
    /** 透明黏土图（库预览口径：只有场上这些角色与物体，不含编辑器辅助物） */
    exportClayImage: (opts) => renderClayPose({
      renderer,
      scene,
      camera,
      group,
      subjects: instances.map((i) => i.holder),
      hipsList: instances.map((i) => i.char.hips),
      props: propRuntime?.objects?.() ?? [],
      hide: controller ? [controller.tcHelper, controller.moveGizmoHelper, ...controller.handleSpheres].filter(Boolean) : [],
      ...opts,
    }),
    /* ── 走位（D8）：多人时改 holder 的平移 / 朝向。layout() 按人数重排 x，
       所以是「排完再改」；改完 updateMatrixWorld，挂点 / 拾取 / 导出才跟得上。 ── */
    memberTransforms: () => instances.map((i) => ({
      id: i.id,
      key: i.char.cfg.key,
      x: i.holder.position.x,
      y: i.holder.position.y,
      z: i.holder.position.z,
      rotationY: i.holder.rotation.y,
      active: i === active,
      visible: i.holder.visible,
    })),
    /* ── 单成员显隐：隐藏 = 该角色 holder 不可见（拾取也跳过它）；
       全场开关仍是 setSubjectsVisible，两者独立、互不覆盖成员位。 ── */
    setMemberVisible: (id, on) => {
      const inst = instances.find((x) => x.id === Number(id));
      if (!inst) return false;
      inst.holder.visible = !!on;
      return true;
    },
    /* ── 按 id 删成员（多人组裁人用）：与 removeMember 同清理口径，但删非活动实例
       不动 controller / active（removeMember 只删活动那个）；允许删到空场。 ── */
    removeMemberById: (id) => {
      const inst = instances.find((x) => x.id === Number(id));
      if (!inst) return false;
      const wasActive = inst === active;
      if (wasActive && controller) {
        controller.dispose();
        controller = null;
      }
      const dropped = propRuntime.dropAttachedTo(inst.char.hips);
      inst.morph?.dispose();
      disposeCharacter(inst.char);
      group.remove(inst.holder);
      instances = instances.filter((x) => x !== inst);
      lanes = lanes.filter((l) => String(l.instId) !== String(inst.id));
      if (wasActive) {
        active = null;
        if (instances.length) {
          activate(instances[0], false);
          ui?.setModelSelect(instances[0].char.cfg.key);
        }
      }
      layout();
      ui?.toast.show(`已删除素体（剩余 ${instances.length} 个）${dropped ? ` · 摘下 ${dropped} 个物体` : ''}`);
      return true;
    },
    /* ── 切换当前角色（角色面板成员卡走这条腿）：与点场景中人像同走 activate，
     *    姿势沿用不重置；目标已是当前则不动、返回 false。 ── */
    selectMember: (id) => {
      const inst = instances.find((x) => x.id === Number(id));
      if (!inst || inst === active) return false;
      activate(inst, false);
      ui?.toast.show(`已切换当前角色：${inst.char.cfg.label}`);
      return true;
    },
    setMemberTransform: (id, patch = {}) => {
      const inst = instances.find((x) => x.id === Number(id))
        ?? (Number.isInteger(id) ? instances[id] : null);
      if (!inst) throw new Error(`素体不存在：${id}`);
      const h = inst.holder;
      if (patch.x !== undefined) h.position.x = Number(patch.x);
      if (patch.y !== undefined) h.position.y = Number(patch.y);
      if (patch.z !== undefined) h.position.z = Number(patch.z);
      if (patch.rotationY !== undefined) h.rotation.y = Number(patch.rotationY);
      h.updateMatrixWorld(true);
      /* 走位改的是 holder 平移：不标脏的话指针停在面板上（容器收不到 pointermove）
         画布就停在旧帧，看着像「点完半天才动」 */
      renderDirty = true;
      return { id: inst.id, x: h.position.x, y: h.position.y, z: h.position.z, rotationY: h.rotation.y };
    },
    fitMembers: () => fitCurrentLayout(),
    /* ── 座位自动落座：给指定成员套姿态预设（setMemberTransform 摆到位之后套坐姿）。
       预设走 controller，而 controller 只绑活动实例 —— 先 activate 切过去（与
       点中人像同一条路），套完调用方接着走位下一位。 ── */
    applyPresetToMember: (id, key) => {
      const inst = instances.find((x) => x.id === Number(id))
        ?? (Number.isInteger(id) ? instances[id] : null);
      if (!inst) throw new Error(`素体不存在：${id}`);
      if (inst !== active) activate(inst, false);
      return controller ? controller.applyPreset(key) : false;
    },
    /* ── 参考图平面（D10）：描图板层。与 __poseDebug 的 refPlanes 是同一份运行时，
       这里只出口编辑要用的口子（上传 / 变换 / 显隐 / 删），导出时整层照旧隐藏。 ── */
    refPlanes: {
      add: (subject) => refPlanes.add(subject),
      list: () => refPlanes.list(),
      count: () => refPlanes.count(),
      update: (id, patch) => refPlanes.update(id, patch),
      remove: (id) => refPlanes.remove(id),
      clear: () => refPlanes.clear(),
      select: (id) => refPlanes.select(id),
      setVisibleAll: (on) => refPlanes.setVisibleAll(on),
    },
    /* ── HDRI 全景背景：载 .exr/.hdr 当环境、全景/纯色来回切。
       与 __poseDebug 的 hdri 是同一份 hdriBg 运行时；look（studio/dark）管纯色底，
       HDRI 管环境贴图 + 照明，两回事。 ── */
    hdri: {
      get mode() { return hdriBg.mode; },
      loadFromFile: (f) => hdriBg.loadFromFile(f),
      useHdri: () => hdriBg.useHdri(),
      useColor: () => hdriBg.useColor(),
      toggle: () => hdriBg.toggle(),
    },
    /* ── 素人显隐：全景档默认把素体藏了（灰模人与实拍同框不搭），导演台 ui:false 自己给开关，
       所以这对键必须在公开面上，不能只留 __poseDebug。 ── */
    get subjectsVisible() {
      return subjectsVisible;
    },
    setSubjectsVisible: (on) => setSubjectsVisible(on),
    /* ── 材质档：clay 黏土（previz）/ source 源材质（出片级 PBR），导演台「源材质/黏土」钮接这条 ── */
    get materialMode() {
      return materialMode;
    },
    setMaterialMode: (mode) => setMaterialMode(mode),
  };

  const api = { ...hostRuntime, ...stageApi, ready, destroy, isDisposed: () => disposed };
  /* 对象展开会把 getter 当场求值成常量 —— subjectsVisible / materialMode 是**状态**不是句柄，
     拍平后消费方读到的是创建那一刻的快照（导演台「人物显」按一下就再也不动了）。
     展开完再用 defineProperties 装回活访问器；stageApi 里的同名 getter 保留给 __poseDebug 侧同源。 */
  Object.defineProperties(api, {
    subjectsVisible: { get: () => subjectsVisible, enumerable: true },
    materialMode: { get: () => materialMode, enumerable: true },
  });
  return api;
}
