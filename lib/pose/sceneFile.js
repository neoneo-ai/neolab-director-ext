/**
 * 场景文件（`3dpose.scene/1`）——页面与库里的唯一文件格式：**1 个文件 = 1 张照片 = N 副骨架姿势 + M 个物体**。
 *
 * 单人也按场景存：一张照片一个人 = 一个 rig 主体的场，索引层「1 文件 = 1 卡片」，
 * 多人（HMR2 一次回传 N 个人、场上 N 个素体）与道具在同一份文件里 → 保存与套用都是整场。
 *
 * 骨骼差值语义、骨架指纹、canonical 指纹算法**全部复用 boneCodec.js**（同一套编解码，
 * 浏览器与 Node 脚本共用 —— 沿用 src/core/boneFilter.js 的规矩：本文件不 import three、
 * 不碰 DOM，THREE 对象 ↔ 纯记录的换算在 poseController.js / main.js 里做）。
 *
 * 格式（subjects 顺序无关：rig 靠 root.position.x 定左右，prop 靠 id 唯一）：
 * {
 *   format: '3dpose.scene/1',
 *   meta: { id, label, categories, tags, notes, source, author, charKey, peopleCount, propCount },
 *   view: { camera, target, fov } | null,
 *   subjects: [
 *     { kind:'rig',  id, label, charKey, personIndex, rig:{指纹}, bones:{差值}, root:{走位}, derived, source },
 *     { kind:'prop', id, label, propKey, transform:{position,quaternion,rotationY,scale}, attach|null },
 *     { kind:'location', id, label, calibration, stats, files, source }   // 场地：只存标定 + 引用，不嵌点云
 *   ],
 *   integrity: { hash, subjects, rigs, props, images, locations }

 * }
 *
 * 物体的旋转：`transform.quaternion`（**世界**四元数）是权威值，`rotationY` 是它反算出来的
 * 偏航（给人读、给不认识 quaternion 的老版本读）。只给了 `rotationY` 的文件（老版本导出）
 * 照样能用 —— 按纯偏航构造四元数，倾斜为 0。挂点物体的权威旋转仍是 `attach.quaternion`
 * （相对骨骼的局部四元数），`transform` 那一份只是它此刻的世界位置 / 旋转快照。
 *
 * 场地主体（`kind:'location'`，见 docs/location-pipeline.md）只存**标定记录 + 产物引用**：
 *  · 点云 / 深度图是 6–22MB 的本地产物文件，进不了 4MB 内嵌上限的索引层（同 HDRI 的「刷新即失」口径），
 *    所以这里一个字节都不嵌，只存 `calibration`（尺度 / 轴 / 地面 / 锚点）+ `stats`（点数 / 包围盒）+ `files`（产物文件名）。
 *  · `calibration` 一律过 `locationCalib.validateCalibration` 验收：**没有锚就是硬伤**，
 *    「1:1 静默落地」的产物不许出现在场景文件里（闸门口径唯一实现处在 locationCalib.js）。
 */

import {
  canonJSON,
  fingerprint16,
  normalizeSource,
  poseDiff,
  rigFingerprint,
  bindFingerprint,
  validateRigPayload,
  roundNumber,
} from './boneCodec.js';
import { validateCalibration } from '../core/locationCalib.js';


export const SCENE_FILE_FORMAT = '3dpose.scene/1';
/** 场景文件后缀（库目录与索引只认这一种文件；reindex / UI / 下载共用） */
export const SCENE_FILE_EXT = '.scene.json';
/** 主体种类：rig = 可摆姿势骨架；prop = 场景物体（内置道具 / 本地 GLB） */
/** 合法主体类型：rig = 人物（整副骨架）；prop = 道具物体；image = 参考图平面（编辑器辅助，不上渲染成图）；
 *  location = 场地（全景点云的标定记录 + 产物引用，点云字节不进文件） */
export const SUBJECT_KINDS = ['rig', 'prop', 'image', 'location'];
/** 与 HMR2 多人通路上限一致（src/ui/controls.js 的 MAX_MESH_PERSONS） */
export const MAX_SCENE_RIGS = 4;
/** 物体数上限：场景文件要整份进索引与预览，给明确上限比「无上限」好 */
export const MAX_SCENE_PROPS = 24;
/** 场地主体上限：一场照片只对应一个拍摄场地，两个是「室内外各一份」的余量 */
export const MAX_SCENE_LOCATIONS = 2;


/** 参考图平面数量上限：再多就不是「对着照片摆姿势」而是拼贴墙了 */
export const MAX_SCENE_IMAGES = 6;

/**
 * 内嵌图片的 base64 长度上限（字符数）。
 * 超出的图要求走 pose-lib 的文件引用（mode:'file' + ref 字段）——
 * 一张 4MB 的参考图内嵌进场景文件，索引表会变成 4MB 一个的 JSON 炸弹，
 * 列表加载与哈希都吃不消。
 */
export const MAX_SCENE_IMAGE_CHARS = 4 * 1024 * 1024;

const nowISO = () => new Date().toISOString();
const round = roundNumber;

const isVec3 = (v) => Array.isArray(v) && v.length === 3 && v.every((n) => Number.isFinite(n));
const isQuat = (v) => Array.isArray(v) && v.length === 4 && v.every((n) => Number.isFinite(n));

export function normalizeVec3(v, fallback = [0, 0, 0]) {
  return (isVec3(v) ? v : fallback).map(round);
}

export function normalizeQuat(q, fallback = [0, 0, 0, 1]) {
  return (isQuat(q) ? q : fallback).map(round);
}

const vec3Issues = (label, v) =>
  (isVec3(v) ? [] : [`${label}: 需要 3 个有限数值`]);

const quatIssues = (label, q) =>
  (isQuat(q) ? [] : [`${label}: 需要 4 个有限数值`]);

/** 四元数 → 偏航（YXZ 的 y）。与 props.js 的 transformOf 同一套算法；本文件不引 three，手写一遍 */
function yawOfQuat(q) {
  const [x, y, z, w] = q;
  return Math.atan2(2 * (w * y + x * z), 1 - 2 * (y * y + x * x));
}

/** 偏航 → 四元数（只转 Y）。老文件 / 只给 rotationY 的调用方用它构造权威值 */
function quatOfYaw(yaw) {
  return [0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2)];
}

// ════════════════════════════════════════════════════════════
// 主体构造：rig 用绑定姿态差值，prop 用变换 + 可选骨骼挂点
// ════════════════════════════════════════════════════════════

/**
 * 组装一个 rig 主体（一副骨架的姿势）。
 * @param {object} o
 * @param {Array} o.bind          绑定姿态记录（基线）
 * @param {Array} o.pose          当前姿态记录
 * @param {object} [o.rig]        { characterKey, shape, unitComp }
 * @param {object} [o.meta]       { id, label, charKey, personIndex, source }
 * @param {object} [o.root]       { position, rotationY, groundShift } 走位（holder 世界位置）
 * @param {object} [o.derived]    { openpose, bounds, height, grounded }
 * @param {boolean} [o.absolute]  全量写出（默认只写与绑定姿态的差值）
 */
export function buildRigSubject({ bind = [], pose = [], rig = {}, meta = {}, root = null, derived = null, absolute = false } = {}) {
  return {
    kind: 'rig',
    id: meta.id ?? `rig-${String(meta.charKey ?? 'rig').replace(/[^\w-]/g, '_')}-${Date.now().toString(36)}`,
    label: meta.label ?? meta.charKey ?? '素体',
    /** 照片里的人序（HMR2 people 下标）：套用时据此对回「画面左→右」的分配 */
    personIndex: Number.isFinite(meta.personIndex) ? meta.personIndex : null,
    charKey: rig.characterKey ?? meta.charKey ?? null,
    rig: {
      characterKey: rig.characterKey ?? null,
      shape: rig.shape ?? null,
      unitComp: rig.unitComp ?? 1,
      boneCount: pose.length,
      shortNames: pose.map((r) => r.key),
      rigFingerprint: rigFingerprint(bind),
      bindFingerprint: bindFingerprint(bind),
    },
    bones: poseDiff(bind, pose, absolute),
    root: root
      ? {
          position: normalizeVec3(root.position),
          rotationY: round(root.rotationY ?? 0),
          groundShift: round(root.groundShift ?? 0),
        }
      : null,
    derived: derived ?? null,
    source: meta.source ? normalizeSource(meta.source) : null,
  };
}

/**
 * 组装一个 prop 主体（场景里的物体）。
 * @param {object} o { id, label, propKey, transform:{position,quaternion?,rotationY?,scale}, attach }
 *   propKey  'builtin:chair'（内置程序化道具） | 'glb:sword.glb'（public/models/props 注册表）
 *   transform 的旋转三轴权威值是 quaternion（世界四元数）；只给 rotationY 时按纯偏航构造，
 *   倾斜为 0 —— 老调用方（只认识 rotationY 的地方）不用改。
 *   attach   null = 自由摆放；{ subject, bone, position, quaternion } = 挂到某副骨架的骨骼局部系
 */
export function buildPropSubject({ id = null, label = null, propKey = null, transform = null, attach = null } = {}) {
  /* 权威旋转：给了四元数就用它，否则用 rotationY 造纯偏航四元数；
     rotationY 一律由四元数反算，保证「人读的那一列」永远和权威值一致 */
  const quat = isQuat(transform?.quaternion)
    ? normalizeQuat(transform.quaternion)
    : quatOfYaw(Number.isFinite(transform?.rotationY) ? transform.rotationY : 0);
  const subject = {
    kind: 'prop',
    id: id ?? `prop-${String(propKey ?? 'prop').replace(/[^\w:.-]/g, '_')}-${Date.now().toString(36)}`,
    label: label ?? propKey ?? '物体',
    propKey,
    transform: {
      position: normalizeVec3(transform?.position),
      quaternion: normalizeQuat(quat),
      rotationY: round(yawOfQuat(quat)),
      scale: Number.isFinite(transform?.scale) ? round(transform.scale) : 1,
    },
    attach: null,
  };
  if (attach && typeof attach === 'object') {
    subject.attach = {
      subject: attach.subject ?? null,
      bone: attach.bone ?? null,
      position: normalizeVec3(attach.position),
      quaternion: normalizeQuat(attach.quaternion),
    };
  }
  return subject;
}
/**
 * 参考图引用归一：内嵌 data URL（自包含，推荐）或文件引用（pose-lib 的 images/ 路径）。
 * 接受 { mode, value }、裸 dataURL 字符串、裸 'pose-lib/...' 路径、null。
 * @returns {null | { mode: 'data' | 'file', value: string }}
 */
export function normalizeImageSrc(src) {
  if (!src) return null;
  if (typeof src === 'string') {
    return { mode: src.startsWith('data:') ? 'data' : 'file', value: src };
  }
  if (typeof src !== 'object') return null;
  const value = typeof src.value === 'string' ? src.value : '';
  if (!value) return null;
  const mode =
    src.mode === 'file' || src.mode === 'data' ? src.mode : value.startsWith('data:') ? 'data' : 'file';
  return { mode, value };
}

/**
 * 组装一个 image 主体（参考图平面）。
 *
 * 它是**编辑器辅助层**：对着照片摆姿势用的半透明图平面，
 * 导出参考图与截图里一律不出现（渲染时靠 render order + 导出相机隔离，见 core/refPlanes.js）。
 *
 * @param {object} o
 * @param {object} o.transform { position:[x,y,z], rotation:[rx,ry,rz]（弧度）, scale=平面高度（米，宽 = 高 × aspect）}
 * @param {boolean} [o.billboard=false] true = 始终正对相机（照片视角不变时用）
 * @param {number} [o.opacity=1] 不透明度 0..1
 * @param {number} [o.aspect=1] 宽 / 高（贴图宽高比，用来按原图比例出平面）
 */
export function buildImageSubject({
  id = null,
  label = null,
  src = null,
  transform = null,
  billboard = false,
  opacity = 1,
  aspect = 1,
  source = null,
} = {}) {
  return {
    kind: 'image',
    id: id ?? `img-${Date.now().toString(36)}`,
    label: label ?? '参考图',
    src: normalizeImageSrc(src),
    transform: {
      position: normalizeVec3(transform?.position),
      rotation: normalizeVec3(transform?.rotation),
      scale: Number.isFinite(transform?.scale) ? round(transform.scale) : 1,
    },
    billboard: !!billboard,
    opacity: Number.isFinite(opacity) ? round(opacity) : 1,
    aspect: Number.isFinite(aspect) && aspect > 0 ? round(aspect) : 1,
    source: source ? normalizeSource(source) : null,
  };
}



/**
 * 标定记录归一（场景文件专用）：字段顺序与数值精度钉死。
 * 指纹覆盖整份文件，标定里带着 `Math.hypot` 级别的长小数时，同一场景两次导出就会得到两个 hash；
 * 这里统一 round 一遍，顺便把形状补齐（缺 ground / capture 一律写成 null，不留 undefined）。
 * 口径判定不在这里做 —— 合法性由 locationCalib.validateCalibration 在校验层负责。
 */
export function normalizeCalibrationRecord(cal) {
  if (!cal || typeof cal !== 'object' || Array.isArray(cal)) return null;
  const r3 = (v) => (isVec3(v) ? v.map(round) : null);
  const r4 = (v) => (isQuat(v) ? v.map(round) : null);
  const g = cal.ground && typeof cal.ground === 'object' ? cal.ground : null;
  const view = cal.view && typeof cal.view === 'object' ? cal.view : null;
  return {
    axes: typeof cal.axes === 'string' ? cal.axes : null,
    scale: Number.isFinite(cal.scale) ? round(cal.scale) : null,
    anchor: typeof cal.anchor === 'string' ? cal.anchor : null,
    anchorDetail: typeof cal.anchorDetail === 'string' ? cal.anchorDetail : null,
    rotationY: Number.isFinite(cal.rotationY) ? round(cal.rotationY) : 0,
    offset: r3(cal.offset) ?? [0, 0, 0],
    ground: g
      ? {
          y: Number.isFinite(g.y) ? round(g.y) : null,
          normal: r3(g.normal),
          residualRatio: Number.isFinite(g.residualRatio) ? round(g.residualRatio) : null,
          inlierRatio: Number.isFinite(g.inlierRatio) ? round(g.inlierRatio) : null,
        }
      : null,
    view: view
      ? { position: r3(view.position), quaternion: r4(view.quaternion), viewDir: r3(view.viewDir), target: r3(view.target) }
      : null,
    capture: cal.capture && typeof cal.capture === 'object' ? cal.capture : null,
    source: cal.source && typeof cal.source === 'object' ? cal.source : null,
  };
}

/** 场地几何统计归一（点数 / 包围盒，面板与索引摘要读它；点云本体不进文件） */
function normalizeLocationStats(s) {
  const src = s && typeof s === 'object' ? s : {};
  const bb = src.bbox && typeof src.bbox === 'object' ? src.bbox : null;
  return {
    points: Number.isFinite(src.points) ? Math.round(src.points) : 0,
    kept: Number.isFinite(src.kept) ? Math.round(src.kept) : null,
    dropped: Number.isFinite(src.dropped) ? Math.round(src.dropped) : null,
    sanitizeRatio: Number.isFinite(src.sanitizeRatio) ? round(src.sanitizeRatio) : 0,
    hasRgb: src.hasRgb === true,
    bbox: bb && isVec3(bb.min) && isVec3(bb.max) ? { min: bb.min.map(round), max: bb.max.map(round), diagonal: Number.isFinite(bb.diagonal) ? round(bb.diagonal) : null } : null,
    ground: src.ground && typeof src.ground === 'object'
      ? {
          y: Number.isFinite(src.ground.y) ? round(src.ground.y) : null,
          shifted: Number.isFinite(src.ground.shifted) ? round(src.ground.shifted) : null,
          inlierRatio: Number.isFinite(src.ground.inlierRatio) ? round(src.ground.inlierRatio) : null,
          residualRatio: Number.isFinite(src.ground.residualRatio) ? round(src.ground.residualRatio) : null,
        }
      : null,
  };
}

/**
 * 组装一个 location 主体（场地：全景点云的标定记录 + 产物引用）。
 *
 * 一律**不嵌点云字节**：points.ply 是 6–22MB 的本地产物，场景文件要整份进索引与预览。
 * 读回场景时标定直接可用（尺度 / 轴 / 地面都在），点云要重选一次产物目录才回视口 ——
 * 与 HDRI「刷新即失、要重选文件」同一条口径，面板与套用时都如实提示，不静默。
 * @param {object} o { id, label, calibration, stats, files:{meta,points,depth}, source }
 */
export function buildLocationSubject({ id = null, label = null, calibration = null, stats = null, files = null, source = null } = {}) {
  const f = files && typeof files === 'object' ? files : {};
  return {
    kind: 'location',
    id: id ?? `loc-${String(label ?? 'loc').replace(/[^\w:.-]/g, '_')}-${Date.now().toString(36)}`,
    label: label ?? '场地',
    calibration: normalizeCalibrationRecord(calibration),
    stats: normalizeLocationStats(stats),
    files: {
      meta: typeof f.meta === 'string' ? f.meta : null,
      points: typeof f.points === 'string' ? f.points : null,
      depth: typeof f.depth === 'string' ? f.depth : null,
    },
    source: normalizeSource(source),
  };
}

/** 主体归一：补齐形状 + 数值定精度（避免「同一场景两次导出指纹不同」） */

/** 逐基座姿态条目归一（posesByChar 的每一项）：与 rig 主体同一套钉死形状 */
function normalizePoseEntry(entry) {
  const src = entry && typeof entry === 'object' && !Array.isArray(entry) ? entry : {};
  return {
    bones: src.bones && typeof src.bones === 'object' && !Array.isArray(src.bones) ? src.bones : {},
    root: src.root
      ? {
          position: normalizeVec3(src.root.position),
          rotationY: round(src.root.rotationY ?? 0),
          groundShift: round(src.root.groundShift ?? 0),
        }
      : null,
    rig: src.rig
      ? {
          characterKey: src.rig.characterKey ?? null,
          shape: src.rig.shape ?? null,
          unitComp: src.rig.unitComp ?? 1,
          boneCount: Number.isFinite(src.rig.boneCount) ? src.rig.boneCount : 0,
          shortNames: Array.isArray(src.rig.shortNames) ? src.rig.shortNames.slice() : [],
          rigFingerprint: src.rig.rigFingerprint ?? null,
          bindFingerprint: src.rig.bindFingerprint ?? null,
        }
      : null,
  };
}

export function normalizeSubject(subject) {
  if (!subject || typeof subject !== 'object') return null;
  if (subject.kind === 'rig') {
    return {
      kind: 'rig',
      id: subject.id ?? `rig-${Date.now().toString(36)}`,
      label: subject.label ?? subject.charKey ?? '素体',
      personIndex: Number.isFinite(subject.personIndex) ? subject.personIndex : null,
      charKey: subject.charKey ?? subject.rig?.characterKey ?? null,
      rig: {
        characterKey: subject.rig?.characterKey ?? subject.charKey ?? null,
        shape: subject.rig?.shape ?? null,
        unitComp: subject.rig?.unitComp ?? 1,
        boneCount: Number.isFinite(subject.rig?.boneCount) ? subject.rig.boneCount : 0,
        shortNames: Array.isArray(subject.rig?.shortNames) ? subject.rig.shortNames.slice() : [],
        rigFingerprint: subject.rig?.rigFingerprint ?? null,
        bindFingerprint: subject.rig?.bindFingerprint ?? null,
      },
      bones: subject.bones && typeof subject.bones === 'object' && !Array.isArray(subject.bones) ? subject.bones : {},
      root: subject.root
        ? {
            position: normalizeVec3(subject.root.position),
            rotationY: round(subject.root.rotationY ?? 0),
            groundShift: round(subject.root.groundShift ?? 0),
          }
        : null,
      /* 逐基座烘焙姿态：卡片进应用再导出就没了 = 逐基座套用白做，必须照形状带过去。
         缺省时整段不写 —— 老文件没有这个字段，凭空补 null 会把所有卡片的指纹改掉
         （套用时弹「文件被手工修改过」）。 */
      ...(subject.posesByChar && typeof subject.posesByChar === 'object' && !Array.isArray(subject.posesByChar)
        ? { posesByChar: Object.fromEntries(Object.entries(subject.posesByChar).map(([k, p]) => [k, normalizePoseEntry(p)])) }
        : {}),
      derived: subject.derived ?? null,
      source: subject.source ? normalizeSource(subject.source) : null,
    };
  }
  if (subject.kind === 'prop') return buildPropSubject(subject);
  /* image 同样把字段顺序与默认值钉死（data URL 很长，顺序不稳会让指纹天天变） */
  if (subject.kind === 'image') return buildImageSubject(subject);
  if (subject.kind === 'location') return buildLocationSubject(subject);
  return null;
}


// ════════════════════════════════════════════════════════════
// 场景文件：构建 / 指纹 / 序列化
// ════════════════════════════════════════════════════════════

/** 指纹覆盖「除 integrity 外的全部内容」 */
export function hashSceneFile(file) {
  const { integrity, ...rest } = file;
  return fingerprint16(canonJSON(rest));
}

/**
 * 组装场景文件。
 * @param {object} o { meta, view, subjects }
 *   meta     { id, key, label, categories, tags, notes, source, author, peopleCount, propCount }
 *   view     { camera, target, fov } 整场机位
 *   subjects 已构造好的主体数组（buildRigSubject / buildPropSubject 的产物）
 */
export function buildSceneFile({ meta = {}, view = null, subjects = [] } = {}) {
  /* 归一失败（未知 kind / 非对象）时**保留原主体**交给校验层报错，
     不在这里静默丢弃 —— 丢了就等于「导出成功、套用少一个物体」这种难查的坑 */
  const list = (Array.isArray(subjects) ? subjects : [])
    .map((s) => normalizeSubject(s) ?? (s && typeof s === 'object' ? s : null))
    .filter(Boolean);
  const rigs = list.filter((s) => s.kind === 'rig');
  const props = list.filter((s) => s.kind === 'prop');
  const images = list.filter((s) => s.kind === 'image');
  const locations = list.filter((s) => s.kind === 'location');

  const file = {
    format: SCENE_FILE_FORMAT,
    meta: {
      id: meta.id ?? `scene-${Date.now().toString(36)}`,
      key: meta.key ?? null,
      label: meta.label ?? meta.id ?? '未命名场景',
      categories: Array.isArray(meta.categories) ? meta.categories.slice() : meta.categories ? [meta.categories] : [],
      tags: Array.isArray(meta.tags) ? meta.tags.slice() : [],
      notes: meta.notes ?? '',
      source: normalizeSource(meta.source),
      author: meta.author ?? null,
      /** 主素体（第 1 副骨架的素体 key）：索引卡片与「按素体筛选」用 */
      charKey: rigs[0]?.charKey ?? null,
      peopleCount: Number.isFinite(meta.peopleCount) ? meta.peopleCount : rigs.length,
      propCount: Number.isFinite(meta.propCount) ? meta.propCount : props.length,
      /** 参考图平面数（编辑器辅助层，不进导出图） */
      imageCount: Number.isFinite(meta.imageCount) ? meta.imageCount : images.length,
      /** 场地主体数（标定 + 引用；点云不进文件，见文件头） */
      locationCount: Number.isFinite(meta.locationCount) ? meta.locationCount : locations.length,

      createdAt: meta.createdAt ?? nowISO(),
      updatedAt: nowISO(),
    },
    view: view
      ? {
          camera: normalizeVec3(view.camera),
          target: normalizeVec3(view.target),
          fov: round(view.fov ?? 45),
        }
      : null,
    subjects: list,
  };
  file.integrity = {
    hash: hashSceneFile(file),
    subjects: list.length,
    rigs: rigs.length,
    props: props.length,
    images: images.length,
    locations: locations.length,
  };

  return file;
}

export function sceneFileToText(file, pretty = true) {
  return pretty ? JSON.stringify(file, null, 2) : JSON.stringify(file);
}

/** 取某类主体（保持文件里的顺序） */
export const rigSubjectsOf = (file) => (file?.subjects ?? []).filter((s) => s?.kind === 'rig');
export const propSubjectsOf = (file) => (file?.subjects ?? []).filter((s) => s?.kind === 'prop');
/** 参考图平面主体（编辑器辅助层：套用只重建平面，不进导出图） */
export const imageSubjectsOf = (file) => (file?.subjects ?? []).filter((s) => s?.kind === 'image');
/** 场地主体（标定 + 产物引用；点云在本地产物文件里，读场景后需重选目录装填） */
export const locationSubjectsOf = (file) => (file?.subjects ?? []).filter((s) => s?.kind === 'location');


/** 面板 / CLI 用的一行摘要 */
export function summarizeSceneFile(file) {
  const m = file?.meta ?? {};
  const rigs = rigSubjectsOf(file);
  const props = propSubjectsOf(file);
  const images = imageSubjectsOf(file);
  const locations = locationSubjectsOf(file);
  return {
    id: m.id ?? null,
    label: m.label ?? '(无名称)',
    source: m.source?.type ?? 'manual',
    charKey: m.charKey ?? rigs[0]?.charKey ?? null,
    people: rigs.length,
    props: props.length,
    images: images.length,
    /** 场地数（标定记录；点云不进文件，索引里只给个数与尺度） */
    locations: locations.length,
    /** 场地尺度锚合计（一行摘要里最有用的一列：有没有米制锚） */
    locationScale: locations.length ? round(Number(locations[0]?.calibration?.scale) || 0) : null,

    /** 全场真正动了的骨骼总数（索引表里「骨头数」一列 = 多人合计） */
    bones: rigs.reduce((n, s) => n + Object.keys(s.bones ?? {}).length, 0),
    updatedAt: m.updatedAt ?? null,
    integrity: file?.integrity?.hash ?? null,
  };
}

// ════════════════════════════════════════════════════════════
// 校验 / 解析
// ════════════════════════════════════════════════════════════

/**
 * image 主体的结构与取值检查（返回带位置前缀的错误串数组）。
 * 参考图只是辅助层，取值宁严不严：src 缺失 / 内嵌超长 / scale 非正一律报错，
 * 不静默丢平面 —— 静默丢就是「导入成功、照片没出现」这种查半天的坑。
 */
function imageSubjectIssues(at, subject) {
  const out = [];
  const src = subject.src;
  if (!src || typeof src !== 'object') {
    out.push(`${at}: src 缺失（参考图需要 { mode:'data'|'file', value } 或 dataURL 字符串）`);
  } else if (src.mode !== 'data' && src.mode !== 'file') {
    out.push(`${at}: src.mode 需要是 data / file，实际 ${src.mode ?? '(缺失)'}`);
  } else if (typeof src.value !== 'string' || !src.value) {
    out.push(`${at}: src.value 缺失（内嵌 dataURL 或 pose-lib 图片路径）`);
  } else if (src.mode === 'data' && src.value.length > MAX_SCENE_IMAGE_CHARS) {
    out.push(
      `${at}: 内嵌图片 ${src.value.length} 字符 > 上限 ${MAX_SCENE_IMAGE_CHARS}，先压缩（存 pose-lib 走文件引用也可以）`,
    );
  }
  const t = subject.transform;
  if (!t || typeof t !== 'object') {
    out.push(`${at}: transform 缺失（参考图平面至少要有个位置）`);
  } else {
    out.push(...vec3Issues(`${at}: transform.position`, t.position));
    if (t.rotation !== undefined && t.rotation !== null) {
      out.push(...vec3Issues(`${at}: transform.rotation`, t.rotation));
    }
    if (!Number.isFinite(t.scale) || t.scale <= 0) {
      out.push(`${at}: transform.scale 需要是正数（平面高度，米）`);
    }
  }
  if (subject.opacity !== undefined && !(Number.isFinite(subject.opacity) && subject.opacity >= 0 && subject.opacity <= 1)) {
    out.push(`${at}: opacity 需要在 0..1`);
  }
  if (subject.aspect !== undefined && !(Number.isFinite(subject.aspect) && subject.aspect > 0)) {
    out.push(`${at}: aspect 需要是正数（宽 / 高）`);
  }
  return out;
}

/**
 * location 主体的结构与取值检查（返回带位置前缀的错误串数组）。
 * 标定口径不在这里发明：硬伤一律由 locationCalib.validateCalibration 给（**没有锚就是硬伤**），
 * 本函数只管形状与「不许把点云塞进文件」。
 */
function locationSubjectIssues(at, subject) {
  const out = [];
  const cal = subject.calibration;
  if (!cal || typeof cal !== 'object' || Array.isArray(cal)) {
    out.push(`${at}: calibration 缺失（场地的尺度 / 轴 / 地面全在这份记录里）`);
  } else {
    const cg = validateCalibration(cal);
    out.push(...cg.hard.map((e) => `${at}: calibration：${e}`));
  }
  const st = subject.stats;
  if (st && typeof st === 'object') {
    if (st.points !== undefined && !(Number.isInteger(st.points) && st.points >= 0)) {
      out.push(`${at}: stats.points 需要是非负整数`);
    }
    if (st.bbox && typeof st.bbox === 'object') {
      out.push(...vec3Issues(`${at}: stats.bbox.min`, st.bbox.min));
      out.push(...vec3Issues(`${at}: stats.bbox.max`, st.bbox.max));
    }
  }
  const f = subject.files;
  if (!f || typeof f !== 'object' || (!f.points && !f.meta)) {
    out.push(`${at}: files 缺产物引用（points / meta 至少给一个，读回来才知道去哪取点云）`);
  }
  /* 点云字节一律不进场景文件：看到内嵌字段的迹象就报错，不静默吞（6–22MB 进索引 = 列表加载直接崩） */
  for (const k of ['pointsBase64', 'plyBase64', 'plyBytes', 'xyz', 'positions']) {
    if (subject[k] !== undefined) out.push(`${at}: 不许内嵌点云（字段 ${k}）：场地资产只存标定 + 引用`);
  }
  return out;
}

/**
 * 结构校验：只判定「能不能安全导入」，不做姿态合理性判断。
 * @returns {{ ok: boolean, errors: string[], warnings: string[], changed: boolean }}
 */

export function validateSceneFile(file) {
  const errors = [];
  const warnings = [];
  if (!file || typeof file !== 'object') {
    return { ok: false, errors: ['不是对象'], warnings: [], changed: false };
  }
  if (file.format !== SCENE_FILE_FORMAT) {
    errors.push(`格式标识不符：期望 ${SCENE_FILE_FORMAT}，实际 ${file.format ?? '(缺失)'}`);
  }
  const list = Array.isArray(file.subjects) ? file.subjects : null;
  if (!list) {
    errors.push('subjects 必须是主体数组');
    return { ok: false, errors, warnings, changed: false };
  }
  if (!list.length) errors.push('subjects 为空：场景里至少要有一副骨架或一个物体');

  const ids = new Set();
  const rigIds = new Set();
  let rigs = 0;
  let props = 0;
  let images = 0;
  let locations = 0;

  list.forEach((subject, i) => {
    const at = `subjects[${i}]`;
    if (!subject || typeof subject !== 'object') { errors.push(`${at}: 不是对象`); return; }
    if (!SUBJECT_KINDS.includes(subject.kind)) {
      errors.push(`${at}: kind 需要是 ${SUBJECT_KINDS.join(' / ')}，实际 ${subject.kind ?? '(缺失)'}`);
      return;
    }
    if (typeof subject.id !== 'string' || !subject.id) {
      errors.push(`${at}: id 缺失（物体套用靠 id 去重）`);
    } else if (ids.has(subject.id)) {
      errors.push(`${at}: id 重复「${subject.id}」`);
    } else {
      ids.add(subject.id);
    }

    if (subject.kind === 'rig') {
      rigs += 1;
      if (subject.id) rigIds.add(subject.id);
      const res = validateRigPayload({ bones: subject.bones, rig: subject.rig });
      errors.push(...res.errors.map((e) => `${at}: ${e}`));
      warnings.push(...res.warnings.map((w) => `${at}(${subject.label ?? subject.charKey ?? 'rig'}): ${w}`));
      if (subject.root) {
        errors.push(...vec3Issues(`${at}: root.position`, subject.root.position));
        if (!Number.isFinite(subject.root.rotationY)) warnings.push(`${at}: root.rotationY 缺失（按 0 处理）`);
      } else {
        warnings.push(`${at}: root 缺失：套用时按场上现有走位，不搬位置`);
      }
      /* 逐基座烘焙姿态（posesByChar）：同一姿态在每个基座上的**那副骨长比例**各烘一份角度。
         每份都照自己基座校验 —— 「角度是骨长比例的函数」，bodyFemale 那份只许用在 bodyFemale 上 */
      const byChar = subject.posesByChar;
      if (byChar !== undefined && byChar !== null) {
        if (typeof byChar !== 'object' || Array.isArray(byChar)) {
          errors.push(`${at}: posesByChar 需要是「基座 → { bones, root, rig }」对象`);
        } else {
          for (const [key, pose] of Object.entries(byChar)) {
            const atp = `${at}: posesByChar.${key}`;
            if (!pose || typeof pose !== 'object' || Array.isArray(pose)) { errors.push(`${atp}: 不是对象`); continue; }
            const res2 = validateRigPayload({ bones: pose.bones, rig: pose.rig });
            errors.push(...res2.errors.map((e) => `${atp}: ${e}`));
            warnings.push(...res2.warnings.map((w) => `${atp}: ${w}`));
            if (pose.root) {
              errors.push(...vec3Issues(`${atp}: root.position`, pose.root.position));
              if (!Number.isFinite(pose.root.rotationY)) warnings.push(`${atp}: root.rotationY 缺失（按 0 处理）`);
            } else {
              warnings.push(`${atp}: root 缺失：该基座套用时按场上现有走位，不搬位置`);
            }
          }
        }
      }
      return;
    }

    if (subject.kind === 'image') {
      images += 1;
      errors.push(...imageSubjectIssues(at, subject));
      return;
    }

    if (subject.kind === 'location') {
      locations += 1;
      errors.push(...locationSubjectIssues(at, subject));
      return;
    }


    props += 1;
    if (typeof subject.propKey !== 'string' || !subject.propKey) {
      errors.push(`${at}: propKey 缺失（物体靠它找内置道具 / GLB 注册表）`);
    }
    const t = subject.transform;
    if (!t || typeof t !== 'object') {
      errors.push(`${at}: transform 缺失`);
    } else {
      errors.push(...vec3Issues(`${at}: transform.position`, t.position));
      /* 旋转：quaternion（三轴权威）与 rotationY（老字段）至少给一个。
         给了 quaternion 就必须是 4 个有限数，且套用时以它为准（rotationY 只作人读 / 老版本用） */
      if (t.quaternion !== undefined && t.quaternion !== null) {
        errors.push(...quatIssues(`${at}: transform.quaternion`, t.quaternion));
      } else if (!Number.isFinite(t.rotationY)) {
        warnings.push(`${at}: transform.rotationY 缺失（按 0 处理）`);
      }
      if (!Number.isFinite(t.scale) || t.scale <= 0) errors.push(`${at}: transform.scale 需要是正数`);
    }
    const a = subject.attach;
    if (a !== null && a !== undefined) {
      if (!a || typeof a !== 'object') errors.push(`${at}: attach 需要是对象或 null`);
      else {
        if (typeof a.subject !== 'string' || !a.subject) {
          errors.push(`${at}: attach.subject 缺失（挂到哪一副骨架）`);
        } else if (!rigIds.has(a.subject)) {
          /* 挂点必须指向本文件里的 rig 主体：指向 prop 或不存在的 id 时，套用阶段只能
             静默丢弃物体 —— 与其丢在运行时，不如在校验层就报错 */
          errors.push(`${at}: attach.subject「${a.subject}」不是本文件里的 rig 主体`);
        }
        if (typeof a.bone !== 'string' || !a.bone) errors.push(`${at}: attach.bone 缺失（挂到哪根骨骼）`);
        errors.push(...vec3Issues(`${at}: attach.position`, a.position));
        errors.push(...quatIssues(`${at}: attach.quaternion`, a.quaternion));
      }
    }
  });

  if (rigs > MAX_SCENE_RIGS) warnings.push(`rig 主体 ${rigs} 副 > 上限 ${MAX_SCENE_RIGS}：场上素体不够的部分套不上`);
  if (props > MAX_SCENE_PROPS) warnings.push(`物体 ${props} 个 > 上限 ${MAX_SCENE_PROPS}：多余的忽略`);
  if (images > MAX_SCENE_IMAGES) warnings.push(`参考图 ${images} 张 > 上限 ${MAX_SCENE_IMAGES}：多余的忽略`);
  if (locations > MAX_SCENE_LOCATIONS) warnings.push(`场地 ${locations} 个 > 上限 ${MAX_SCENE_LOCATIONS}：多余的忽略`);


  const meta = file.meta ?? {};
  if (Number.isFinite(meta.peopleCount) && meta.peopleCount !== rigs) {
    warnings.push(`meta.peopleCount=${meta.peopleCount} 与 rig 主体数 ${rigs} 不符`);
  }
  if (Number.isFinite(meta.propCount) && meta.propCount !== props) {
    warnings.push(`meta.propCount=${meta.propCount} 与物体数 ${props} 不符`);
  }
  if (Number.isFinite(meta.imageCount) && meta.imageCount !== images) {
    warnings.push(`meta.imageCount=${meta.imageCount} 与参考图数 ${images} 不符`);
  }
  if (Number.isFinite(meta.locationCount) && meta.locationCount !== locations) {
    warnings.push(`meta.locationCount=${meta.locationCount} 与场地主体数 ${locations} 不符`);
  }
  if (locations > 0) {
    /* 点云不进文件（见文件头）：读场景后视口里不会自动出现房间，必须如实说 */
    warnings.push(`场地 ${locations} 个只带标定记录：点云在本地产物文件里，套用后请点「场地资产」重选产物目录装填`);
  }


  const changed = !!file.integrity?.hash && file.integrity.hash !== hashSceneFile(file);
  if (changed) warnings.push('integrity.hash 与内容不符：文件被手工修改过');
  return { ok: errors.length === 0, errors, warnings, changed };
}

/**
 * 解析场景文件文本：结构化返回，绝不把 SyntaxError 抛给调用方（粘贴 / 手改文件是常事）。
 * @returns {{ ok: boolean, file: object|null, errors: string[], warnings: string[], changed: boolean }}
 */
export function parseSceneFile(text) {
  let obj = null;
  try {
    obj = JSON.parse(String(text));
  } catch (err) {
    return { ok: false, file: null, errors: [`不是合法 JSON：${err.message}`], warnings: [], changed: false };
  }
  const res = validateSceneFile(obj);
  return { ...res, file: obj };
}

// ════════════════════════════════════════════════════════════
// 套用语义：rig 主体 ↔ 场上素体（纯函数，UI 与测试共用同一条分配规则）
// ════════════════════════════════════════════════════════════

/**
 * 「文件里的 N 副骨架」按 root.x 左→右，对回「场上的 M 个素体」按 holder.x 左→右。
 *
 * 与 src/ui/controls.js 的 assignPeopleToTargets 同一条约定（画面左 = 世界 -x = 排序左）：
 * 两处共用一条规则才不会「导出按 x 排、套用按插入序」—— 这种错位正是「套上去左右反了」的成因。
 * @param {Array} subjects rig 主体数组
 * @param {Array} targets  场上素体 [{ index, x, active }]（index = 场上实例序号）
 * @returns {{ pairs: Array<{ subject, targetIndex }>, missing: number }} missing = 场上缺的素体数
 */
export function assignRigSubjects(subjects, targets) {
  const rigs = (Array.isArray(subjects) ? subjects : [])
    .slice()
    .sort((a, b) => (Number(a?.root?.position?.[0]) || 0) - (Number(b?.root?.position?.[0]) || 0));
  const slots = (Array.isArray(targets) ? targets : [])
    .map((t, i) => ({ index: t?.index ?? i, x: Number(t?.x) || 0, active: !!t?.active }))
    .sort((a, b) => a.x - b.x || Number(b.active) - Number(a.active));
  const pairs = [];
  for (let i = 0; i < rigs.length; i++) {
    if (i >= slots.length) break;
    pairs.push({ subject: rigs[i], targetIndex: slots[i].index });
  }
  return { pairs, missing: rigs.length - pairs.length };
}


/**
 * 一副骨架上取「当前基座的那份烘焙姿态」。
 *
 * 姿态文件存的是**骨头局部角度**，而角度是骨长比例的函数（脊柱 4 节在 MH/男/女/MPFB 上的
 * 节长比例各不同）：同一份角度挂到比例不同的身体上，脊柱弯法就变了 —— 女性基座胸椎段占比
 * +3.4% 直接表现为「胸腔前顶、腹部内凹」。所以烘的时候按基座各烘一份，套的时候按基座取用。
 * @param {object} subject rig 主体
 * @param {string} charKey 场上这个槽位的基座 key
 * @returns {{bones: object, root: object|null, rig: object|null}|null} 没有这份烘焙数据给 null
 */
export function poseForChar(subject, charKey = null) {
  if (!subject || subject.kind !== 'rig' || !charKey) return null;
  const pose = subject.posesByChar?.[charKey];
  if (!pose || !pose.bones) return null;
  return { bones: pose.bones, root: pose.root ?? null, rig: pose.rig ?? null };
}

/**
 * 逐基座解析「文件里的 N 副骨架 ↔ 场上槽位」：
 * ① 槽位当前基座有对应烘焙姿态 → **不换基座**，用那份角度（用户正在用的身体就是他要的身体）；
 * ② 没有 → 回落 legacy bones/root，基座切到 subject.charKey（卡片写谁换谁，预览对得上）。
 *
 * 入参都按 x 左→右排好（与 assignRigSubjects 同一条约定）。
 * @param {Array} o { subjects, stageKeys } stageKeys = 各槽位当前基座 key（左→右）
 * @returns {Array<{ subject, baseKey, source: 'byChar'|'legacy' }>}
 */
export function resolveSubjectPoses({ subjects = [], stageKeys = [] } = {}) {
  return (Array.isArray(subjects) ? subjects : []).map((subject, i) => {
    const pose = poseForChar(subject, stageKeys[i] ?? null);
    if (pose) {
      return {
        subject: {
          ...subject,
          bones: pose.bones,
          /* root 缺项就沿主体自己的走位（该基座没烘 root 时不硬搬位置） */
          root: pose.root ?? subject.root,
          rig: pose.rig ?? subject.rig,
          charKey: stageKeys[i],
        },
        baseKey: stageKeys[i],
        source: 'byChar',
      };
    }
    return { subject, baseKey: subject?.charKey ?? null, source: 'legacy' };
  });
}





