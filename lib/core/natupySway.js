/**
 * NatuPy 乳揺れ运行时：把 NatuPy（胸腔驱动 → 19 点乳房表面位移）接到舞台角色上。
 *
 * 链路（与 NatuPy docs/USAGE.md §7.A「移动顶点」同口径）：
 *   1. 静止（T-pose）时在几何空间找左胸最前顶点（N3 落点）→ 按模型身高校准 size；
 *   2. 每个网格顶点按到 19 个 rest 点的距离算高斯权重（左右各一套，reach 外为 0）；
 *   3. 每帧从 Spine2 世界位姿算 9 数驱动（比力 / 角速度 / 角加速度，体轴 = 左/上/前），
 *      另按上臂方向算摆臂 arm；左右各建一个 SwayModel；
 *   4. 19 点位位移乘以顶点权重（再经胸腔旋转与 size 换算），写进顶点属性 aNatupyDisp，
 *      在蒙皮 shader 的 skinning_vertex 之后加到 transformed 上（黏土与轮廓壳都加）。
 *
 * 仅限成年女性体型（原作者要求）：默认只在体型侧车（<key>.json 的 params.gender<=0.35
 * 且 age>=0.5）确认后才自动启用；其余素体需调用方显式 enable({ adult: true }) 声明。
 */

import * as THREE from 'three';
import { assetUrl } from './appBase.js';
import {
  SwayModel, POINTS, AT_REST, GRAVITY, PACKAGED_PRESETS, ARM_SWING_DEG, loadSwayData,
} from './natupy.js';
import { geometryUnitsPerMeter, boneShortName } from './bodyMorphApply.js';

export const NATUPY_SWAY_DEFAULTS = Object.freeze({
  volume: 400,
  condition: 'none',
  softness: 1.25,
  damping: 1.0,
  /* spread 0.022 是上游按更高面数的网格给的；本项目素体胸部顶点间距 ~1cm，
     用 0.022 会把 N3（乳头尖端）和 M3/B3/N2 混成 0.54 权重（尖端位移只剩模型值的 89%，
     整块胸看起来一起平移）。降到 0.012 后尖端权重 ~0.97，位移随离胸壁距离衰减、
     最大点在尖端（N3 5.6cm 时尖端 5.6cm，其它点按 NatuPy 原值递减）。 */
  spread: 0.012,
  reach: 0.05,
});

const MODEL_HEIGHT = 1.70;
const ATTR_NAME = 'aNatupyDisp';

const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _qA = new THREE.Quaternion();
const _qB = new THREE.Quaternion();
const _qInv = new THREE.Quaternion();
const _qMesh = new THREE.Quaternion();
const _qMeshInv = new THREE.Quaternion();
const _mB = new THREE.Matrix4();
const _mT = new THREE.Matrix4();
const _mTmp = new THREE.Matrix4();
const _mM0 = new THREE.Matrix4();
const _mMInv = new THREE.Matrix4();

function clamp(v, lo, hi) {
  return Math.max(lo, Math.min(hi, v));
}

function shortBoneMap(char) {
  const map = new Map();
  char.root?.traverse((o) => {
    if (!o.isBone) return;
    const s = boneShortName(o.name);
    if (s && !map.has(s)) map.set(s, o);
  });
  return map;
}

async function loadBodyMeta(key) {
  if (!key) return null;
  try {
    const res = await fetch(assetUrl(`/models/${key}.json`));
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

/** 体型参数侧车 → 是否成年女性（NatuPy 只允许成年体型）。 */
export function adultFemaleCheck(meta) {
  const p = meta?.params;
  if (!p || typeof p !== 'object') {
    return { ok: false, known: false, reason: '缺少体型参数侧车（无法确认成年体型；需显式 enable({ adult: true })）' };
  }
  const gender = Number(p.gender);
  const age = Number(p.age);
  if (!Number.isFinite(gender) || !Number.isFinite(age)) {
    return { ok: false, known: false, reason: '体型参数缺 gender / age（需显式 enable({ adult: true })）' };
  }
  if (gender > 0.35) return { ok: false, known: true, reason: `非女性体型（gender ${gender}）` };
  if (age < 0.5) return { ok: false, known: true, reason: `非成年体型（age ${age} < 0.5，NatuPy 仅限成年）` };
  return { ok: true, known: true, reason: '' };
}

function weightsForVertex(vM, tipM, rest, size, spread, reach) {
  const n3 = rest.N3;
  const lx = (vM[0] - tipM[0]) / size + n3[0];
  const ly = (vM[1] - tipM[1]) / size + n3[1];
  const lz = (vM[2] - tipM[2]) / size + n3[2];
  let total = 0;
  let dmin = Infinity;
  const ws = new Array(POINTS.length);
  for (let k = 0; k < POINTS.length; k++) {
    const p = rest[POINTS[k]];
    const dx = lx - p[0];
    const dy = ly - p[1];
    const dz = lz - p[2];
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    if (d < dmin) dmin = d;
    const w = Math.exp(-0.5 * (d / spread) * (d / spread));
    ws[k] = w;
    total += w;
  }
  let q = Math.max(0, 1 - dmin / reach);
  if (q <= 0) return null;
  q = q * q * (3 - 2 * q);
  const out = [];
  for (let k = 0; k < POINTS.length; k++) {
    const w = (q * ws[k]) / (total || 1);
    if (w > 1e-4) out.push([k, w]);
  }
  return out.length ? out : null;
}

function patchMaterial(mat) {
  if (!mat) return;
  if (!mat.userData) mat.userData = {};
  if (mat.userData.__natupyPatched) return;
  const origCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = function onBeforeCompile(shader, renderer) {
    if (typeof origCompile === 'function') origCompile.call(this, shader, renderer);
    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      '#include <common>\nattribute vec3 aNatupyDisp;',
    );
    shader.vertexShader = shader.vertexShader.replace(
      '#include <skinning_vertex>',
      '#include <skinning_vertex>\n\ttransformed += aNatupyDisp;',
    );
  };
  const origKey = mat.customProgramCacheKey;
  mat.customProgramCacheKey = function customProgramCacheKey() {
    const base = typeof origKey === 'function' ? origKey.call(this) : '';
    return `${base}|natupy1`;
  };
  mat.userData.__natupyPatched = true;
  mat.needsUpdate = true;
}

export function createNatupySway(char, opts = {}) {
  const cfg = char?.cfg ?? {};
  const key = cfg.key ?? null;
  const options = { ...NATUPY_SWAY_DEFAULTS, ...opts };

  const mesh = (char?.skinnedMeshes ?? []).find(
    (m) => m?.isSkinnedMesh && m.geometry?.attributes?.position && m.skeleton?.bones?.length,
  ) ?? null;

  const state = {
    supported: false,
    reason: '',
    active: false,
    enabled: false,
    forcedAdult: false,
    meta: null,
    adultCheck: null,
    lastMaxDispM: 0,
  };
  let disposed = false;
  let rest = null;
  let models = null;
  let entries = [];
  let attr = null;
  let patchedMats = [];
  let chestBone = null;
  let armBones = null;
  let tracking = null;
  let readyResolve = null;
  const ready = new Promise((r) => { readyResolve = r; });
  let metaPromise = loadBodyMeta(key);

  const trackingNew = () => ({
    init: false,
    prevPos: new THREE.Vector3(),
    prevQuat: new THREE.Quaternion(),
    prevTime: -1,
    smPos: new THREE.Vector3(),
    smQuat: new THREE.Quaternion(),
    prevSmPos: new THREE.Vector3(),
    prevSmQuat: new THREE.Quaternion(),
    vel: new THREE.Vector3(),
    prevVel: new THREE.Vector3(),
    acc: new THREE.Vector3(),
    omega: new THREE.Vector3(),
    prevOmega: new THREE.Vector3(),
    alpha: new THREE.Vector3(),
    rawPos: new THREE.Vector3(),
    rawQuat: new THREE.Quaternion(),
    origin: new THREE.Vector3(),
    arm: 0,
  });

  /* ── 静止快照：必须在 T-pose 时调用（stage.makeInstance 刚挂上 root 时） ── */
  if (mesh && !char?.procedural && !char?.cfg?.procedural) {
    try {
      char.root.updateWorldMatrix(true, true);
      const byShort = shortBoneMap(char);
      chestBone = byShort.get('Spine2') || byShort.get('Spine1') || byShort.get('Spine') || null;
      if (!chestBone) {
        state.reason = '骨架里没有 Spine / Spine1 / Spine2 骨';
      } else {
        chestBone.updateWorldMatrix(true, false);
        const restChestPos = new THREE.Vector3();
        const restChestQuat = new THREE.Quaternion();
        chestBone.getWorldPosition(restChestPos);
        chestBone.getWorldQuaternion(restChestQuat).normalize();

        const posAttr = mesh.geometry.attributes.position;
        const count = posAttr.count;
        const restGeom = Float32Array.from(posAttr.array);
        const gupm = geometryUnitsPerMeter(mesh, 1);
        const unitToM = 1 / gupm;

        /* 身高 / 左胸最前顶点（几何空间：x=左, y=上, z=前；模型须朝 +Z） */
        let minY = Infinity;
        let maxY = -Infinity;
        for (let i = 0; i < count; i++) {
          const y = restGeom[i * 3 + 1] * unitToM;
          if (y < minY) minY = y;
          if (y > maxY) maxY = y;
        }
        const height = maxY - minY;
        const size = height / MODEL_HEIGHT;
        const scaleH = height / 1.66;
        const xLo = 0.02 * scaleH;
        const xHi = 0.22 * scaleH;
        const yLo = minY + 0.55 * height;
        const yHi = minY + 0.80 * height;
        let bestIdx = -1;
        let bestZ = -Infinity;
        for (let i = 0; i < count; i++) {
          const x = restGeom[i * 3] * unitToM;
          const y = restGeom[i * 3 + 1] * unitToM;
          const z = restGeom[i * 3 + 2] * unitToM;
          if (x < xLo || x > xHi || y < yLo || y > yHi) continue;
          if (z > bestZ) {
            bestZ = z;
            bestIdx = i;
          }
        }
        if (bestIdx < 0 || bestZ < 0.03) {
          state.reason = '没有找到左胸最前顶点（素体需要直立、朝 +Z、T-pose）';
        } else {
          /* 单点最前顶点不能直接当 N3 落点：胸部正前方是一片近乎等高的平台（z 差 ~1mm），
             取 max-z 那一个顶点会落在平台靠内侧的边缘，NatuPy 19 点网格整体内移 ~2cm，
             结果内象限位移最大、真正的乳头反而只动一半。改取平台质心：与最前点水平距
             5cm 内、z 差 4mm 内的顶点求平均，锚点落在乳头/顶端中心。 */
          const frontX = restGeom[bestIdx * 3] * unitToM;
          const frontY = restGeom[bestIdx * 3 + 1] * unitToM;
          const zoneR = 0.05 * scaleH;
          const zBand = 0.004 * scaleH;
          let sx = 0;
          let sy = 0;
          let sz = 0;
          let sn = 0;
          for (let i = 0; i < count; i++) {
            const x = restGeom[i * 3] * unitToM;
            const y = restGeom[i * 3 + 1] * unitToM;
            const z = restGeom[i * 3 + 2] * unitToM;
            if (z < bestZ - zBand) continue;
            if (Math.hypot(x - frontX, y - frontY) > zoneR) continue;
            sx += x;
            sy += y;
            sz += z;
            sn++;
          }
          const tipM = sn > 0 ? [sx / sn, sy / sn, sz / sn] : [frontX, frontY, bestZ];
          const meshInitMatrix = mesh.matrixWorld.clone();
          const meshRestQuat = new THREE.Quaternion();
          mesh.matrixWorld.decompose(new THREE.Vector3(), meshRestQuat, new THREE.Vector3());
          const chestGeomUnits = restChestPos.clone().applyMatrix4(meshInitMatrix.clone().invert());
          const chestGeomM = [
            chestGeomUnits.x * unitToM,
            chestGeomUnits.y * unitToM,
            chestGeomUnits.z * unitToM,
          ];
          rest = {
            count,
            restGeom,
            gupm,
            unitToM,
            height,
            size,
            tipM,
            chestGeomM,
            restChestPos,
            restChestQuat,
            restChestQuatInv: restChestQuat.clone().invert(),
            meshInitMatrix,
            meshRestQuat,
            offsetWorld: new THREE.Vector3(),
          };
          armBones = {
            l1: byShort.get('LeftArm'), l2: byShort.get('LeftForeArm'),
            r1: byShort.get('RightArm'), r2: byShort.get('RightForeArm'),
          };
          state.supported = true;
          tracking = trackingNew();
        }
      }
    } catch (err) {
      state.reason = `NatuPy 初始化失败：${err?.message ?? err}`;
    }
  } else {
    state.reason = char?.procedural ? '程序化骨架不支持 NatuPy' : '没有可用的蒙皮网格';
  }

  function computeOffsetWorld(modelL) {
    const n3 = modelL.rest.N3;
    const { tipM, size, gupm, chestGeomM, meshInitMatrix, restChestPos } = rest;
    const originM = [
      chestGeomM[0],
      tipM[1] - size * n3[1],
      tipM[2] - size * n3[2],
    ];
    _v1.set(originM[0] * gupm, originM[1] * gupm, originM[2] * gupm).applyMatrix4(meshInitMatrix);
    rest.offsetWorld.copy(_v1).sub(restChestPos);
  }

  function buildEntries() {
    const spread = options.spread;
    const reach = options.reach;
    const { restGeom, unitToM, size, tipM } = rest;
    const tipR = [-tipM[0], tipM[1], tipM[2]];
    const restL = models.left.rest;
    const restR = models.right.rest;
    const out = [];
    const vM = [0, 0, 0];
    for (let i = 0; i < rest.count; i++) {
      const x = restGeom[i * 3] * unitToM;
      const y = restGeom[i * 3 + 1] * unitToM;
      const z = restGeom[i * 3 + 2] * unitToM;
      if (x < -0.30 || x > 0.30 || y < tipM[1] - 0.25 || y > tipM[1] + 0.25 || z < tipM[2] - 0.25) continue;
      vM[0] = x; vM[1] = y; vM[2] = z;
      const wl = weightsForVertex(vM, tipM, restL, size, spread, reach);
      const wr = weightsForVertex(vM, tipR, restR, size, spread, reach);
      if (wl || wr) out.push({ i, wl, wr });
    }
    return out;
  }

  function zeroAttr() {
    if (!attr) return;
    attr.array.fill(0);
    attr.needsUpdate = true;
    state.lastMaxDispM = 0;
  }

  async function activate() {
    if (state.active || disposed) return;
    if (!state.supported) return;
    const data = await loadSwayData(options.volume, options.condition);
    if (disposed) return;
    const left = new SwayModel(options.volume, options.condition, {
      adult: true, side: 'L', softness: options.softness, damping: options.damping, data,
    });
    const right = new SwayModel(options.volume, options.condition, {
      adult: true, side: 'R', softness: options.softness, damping: options.damping, data,
    });
    models = { left, right };
    computeOffsetWorld(left);
    entries = buildEntries();

    const geo = mesh.geometry;
    let existing = geo.getAttribute?.(ATTR_NAME) ?? geo.attributes?.[ATTR_NAME] ?? null;
    if (!existing) {
      existing = new THREE.BufferAttribute(new Float32Array(rest.count * 3), 3);
      geo.setAttribute(ATTR_NAME, existing);
    }
    attr = existing;
    zeroAttr();

    patchedMats = [];
    if (char.clay) patchedMats.push(char.clay);
    for (const o of char.outlines ?? []) if (o?.material) patchedMats.push(o.material);
    const seen = new Set();
    for (const mat of patchedMats) {
      if (!mat || seen.has(mat.uuid)) continue;
      seen.add(mat.uuid);
      patchMaterial(mat);
    }
    tracking = trackingNew();
    state.active = true;
  }

  function primeModels(dt) {
    if (!models) return;
    try {
      models.left.step(dt, AT_REST, 0);
      models.right.step(dt, AT_REST, 0);
    } catch { /* 忽略 */ }
  }

  function resetTracking() {
    tracking = trackingNew();
  }

  function upperArmDeg(b1, b2, qInv) {
    if (!b1 || !b2) return null;
    b1.getWorldPosition(_v1);
    b2.getWorldPosition(_v2);
    _v3.subVectors(_v2, _v1);
    if (_v3.lengthSq() < 1e-10) return null;
    _v3.normalize().applyQuaternion(qInv);
    /* 矢状面摆臂角：前摆为正、下垂为 0。分母用 |水平| 的模长 hypot(x,y)，
       这样侧平举（T-pose）与举过头顶（开合跳）都读成 0，不会被 atan2(z,-y) 误判成 ±180°
       → 左右差爆表 ±1（NatuPy 的 arm 只描述前后摆臂，不描述侧举）。 */
    return Math.atan2(_v3.z, Math.hypot(_v3.x, _v3.y)) * (180 / Math.PI);
  }

  function update(dt, playing = true) {
    if (disposed || !state.enabled || !state.active || !models || !tracking) return false;
    const stepDt = Number.isFinite(dt) && dt > 0 ? Math.min(dt, 0.1) : 1 / 60;

    chestBone.updateWorldMatrix(true, false);
    chestBone.getWorldPosition(_v1);
    chestBone.getWorldQuaternion(_qA).normalize();

    /* 暂停 = 冻结当前形变（不再推进动力学，否则静止驱动会让它衰减回原状）。
       但暂停期间若用户拖了时间轴 / 改了姿势（胸腔位姿变了），残留的摆动位移和
       新姿势对不上，就清零重置，避免带着上一帧的偏移。 */
    if (!playing) {
      if (!tracking.init) return false;
      const jump = _v1.distanceTo(tracking.rawPos);
      const qDot = Math.abs(_qA.dot(tracking.rawQuat));
      const ang = 2 * Math.acos(clamp(qDot, -1, 1));
      if (jump < 0.002 && ang < 0.01) return false;
      resetTracking();
      models.left.reset();
      models.right.reset();
      zeroAttr();
      return true;
    }

    const rawPos = tracking.rawPos.copy(_v1);
    const rawQuat = tracking.rawQuat.copy(_qA);

    if (!tracking.init) {
      tracking.init = true;
      tracking.prevPos.copy(rawPos);
      tracking.prevQuat.copy(rawQuat);
      tracking.prevTime = 0;
      tracking.smPos.copy(rawPos);
      tracking.smQuat.copy(rawQuat);
      tracking.prevSmPos.copy(rawPos);
      tracking.prevSmQuat.copy(rawQuat);
      tracking.vel.set(0, 0, 0);
      tracking.prevVel.set(0, 0, 0);
      tracking.acc.set(0, 0, 0);
      tracking.omega.set(0, 0, 0);
      tracking.prevOmega.set(0, 0, 0);
      tracking.alpha.set(0, 0, 0);
      tracking.arm = 0;
      primeModels(stepDt);
      return false;
    }

    /* 断点（换角色 / 传送 / 大跳）：重置跟踪与模型，不把瞬移当加速度 */
    const jump = rawPos.distanceTo(tracking.prevPos);
    const qDelta = Math.abs(rawQuat.dot(tracking.prevQuat));
    const ang = 2 * Math.acos(clamp(qDelta, -1, 1));
    /* 断点阈值收紧：真实跳跃 60fps 单帧胸位移 ~3-4cm / 转角 ~1-2°，阈值留 2-3 倍余量；
       动作切换 / 姿势跳变通常会撞线 → 清零重置，而不是把姿态瞬移当成大加速度抖一下。 */
    if (stepDt > 0.2 || jump > 0.06 + 3 * stepDt || ang > 0.2 + 3 * stepDt) {
      resetTracking();
      models.left.reset();
      models.right.reset();
      zeroAttr();
      return update(stepDt);
    }

    /* 低通平滑后再差分（骨架采样有数值噪声，二阶导会放大） */
    const aPos = 1 - Math.exp(-stepDt / 0.022);
    const aRot = 1 - Math.exp(-stepDt / 0.022);
    tracking.prevSmPos.copy(tracking.smPos);
    tracking.prevSmQuat.copy(tracking.smQuat);
    tracking.smPos.lerp(rawPos, aPos);
    tracking.smQuat.slerp(rawQuat, aRot);

    _v2.subVectors(tracking.smPos, tracking.prevSmPos).multiplyScalar(1 / stepDt);
    tracking.vel.lerp(_v2, 1 - Math.exp(-stepDt / 0.020));
    _v2.copy(tracking.vel).sub(tracking.prevVel).multiplyScalar(1 / stepDt);
    tracking.prevVel.copy(tracking.vel);
    tracking.acc.lerp(_v2, 1 - Math.exp(-stepDt / 0.020));

    /* 角速度：世界系相对旋转 → axis*angle/dt */
    _qInv.copy(tracking.prevSmQuat).invert();
    _qB.copy(tracking.smQuat).multiply(_qInv);
    let qw = _qB.w;
    let qx = _qB.x;
    let qy = _qB.y;
    let qz = _qB.z;
    if (qw < 0) { qw = -qw; qx = -qx; qy = -qy; qz = -qz; }
    const sinHalf = Math.hypot(qx, qy, qz);
    if (sinHalf < 1e-9) {
      _v2.set(0, 0, 0);
    } else {
      const angle = 2 * Math.atan2(sinHalf, qw);
      const k = angle / stepDt / sinHalf;
      _v2.set(qx * k, qy * k, qz * k);
    }
    tracking.omega.lerp(_v2, 1 - Math.exp(-stepDt / 0.020));
    _v2.copy(tracking.omega).sub(tracking.prevOmega).multiplyScalar(1 / stepDt);
    tracking.prevOmega.copy(tracking.omega);
    tracking.alpha.lerp(_v2, 1 - Math.exp(-stepDt / 0.020));

    /* 当前体姿相对静止（B = qChest * qRest^-1），体轴 = 左/上/前 */
    _qB.copy(rawQuat).multiply(rest.restChestQuatInv);
    _qInv.copy(_qB).invert();

    _v2.set(-tracking.acc.x, -GRAVITY - tracking.acc.y, -tracking.acc.z).applyQuaternion(_qInv);
    _v3.copy(tracking.omega).applyQuaternion(_qInv);
    const drive = [
      clamp(_v2.x, -40, 40), clamp(_v2.y, -40, 40), clamp(_v2.z, -40, 40),
      clamp(_v3.x, -15, 15), clamp(_v3.y, -15, 15), clamp(_v3.z, -15, 15),
    ];
    _v2.copy(tracking.alpha).applyQuaternion(_qInv);
    drive.push(clamp(_v2.x, -200, 200), clamp(_v2.y, -200, 200), clamp(_v2.z, -200, 200));

    let armRaw = 0;
    if (armBones) {
      const ld = upperArmDeg(armBones.l1, armBones.l2, _qInv);
      const rd = upperArmDeg(armBones.r1, armBones.r2, _qInv);
      if (ld !== null && rd !== null) armRaw = clamp((ld - rd) / ARM_SWING_DEG, -1, 1);
    }
    tracking.arm += (armRaw - tracking.arm) * (1 - Math.exp(-stepDt / 0.03));
    const arm = tracking.arm;

    tracking.prevPos.copy(rawPos);
    tracking.prevQuat.copy(rawQuat);

    const movedL = models.left.step(stepDt, drive, arm);
    const movedR = models.right.step(stepDt, drive, arm);

    /*  displacements: moved (m, thorax axes) × size → body-frame metres → geometry-local units */
    mesh.getWorldQuaternion(_qMesh).normalize();
    _qMeshInv.copy(_qMesh).invert();
    _mB.makeRotationFromQuaternion(_qB);
    _mM0.makeRotationFromQuaternion(rest.meshRestQuat);
    _mMInv.makeRotationFromQuaternion(_qMeshInv);
    _mT.copy(_mMInv).multiply(_mB).multiply(_mM0);

    const scale = rest.size * rest.gupm;
    const ptsL = new Float64Array(POINTS.length * 3);
    const ptsR = new Float64Array(POINTS.length * 3);
    for (let k = 0; k < POINTS.length; k++) {
      const pl = movedL[POINTS[k]];
      const pr = movedR[POINTS[k]];
      _v2.set(pl[0], pl[1], pl[2]).applyMatrix4(_mT).multiplyScalar(scale);
      ptsL[k * 3] = _v2.x; ptsL[k * 3 + 1] = _v2.y; ptsL[k * 3 + 2] = _v2.z;
      _v2.set(pr[0], pr[1], pr[2]).applyMatrix4(_mT).multiplyScalar(scale);
      ptsR[k * 3] = _v2.x; ptsR[k * 3 + 1] = _v2.y; ptsR[k * 3 + 2] = _v2.z;
    }

    const arr = attr.array;
    let changed = false;
    let maxDisp = 0;
    for (let e = 0; e < entries.length; e++) {
      const ent = entries[e];
      let dx = 0;
      let dy = 0;
      let dz = 0;
      if (ent.wl) {
        for (let t = 0; t < ent.wl.length; t++) {
          const [k, w] = ent.wl[t];
          dx += w * ptsL[k * 3];
          dy += w * ptsL[k * 3 + 1];
          dz += w * ptsL[k * 3 + 2];
        }
      }
      if (ent.wr) {
        for (let t = 0; t < ent.wr.length; t++) {
          const [k, w] = ent.wr[t];
          dx += w * ptsR[k * 3];
          dy += w * ptsR[k * 3 + 1];
          dz += w * ptsR[k * 3 + 2];
        }
      }
      const idx = ent.i * 3;
      if (Math.abs(arr[idx] - dx) > 2e-6 || Math.abs(arr[idx + 1] - dy) > 2e-6 || Math.abs(arr[idx + 2] - dz) > 2e-6) {
        arr[idx] = dx;
        arr[idx + 1] = dy;
        arr[idx + 2] = dz;
        changed = true;
      }
      const m = Math.max(Math.abs(dx), Math.abs(dy), Math.abs(dz));
      if (m > maxDisp) maxDisp = m;
    }
    if (changed) attr.needsUpdate = true;
    state.lastMaxDispM = maxDisp * rest.unitToM;
    return changed;
  }

  const api = {
    ready,
    get supported() { return state.supported; },
    status() {
      return {
        key,
        supported: state.supported,
        active: state.active,
        enabled: state.enabled,
        adultVerified: state.forcedAdult || (state.adultCheck?.ok ?? false),
        reason: state.reason || state.adultCheck?.reason || '',
        meta: state.meta?.params ?? null,
        volume: options.volume,
        condition: options.condition,
        softness: options.softness,
        damping: options.damping,
        height: rest ? +rest.height.toFixed(3) : null,
        size: rest ? +rest.size.toFixed(4) : null,
        tip: rest ? rest.tipM.map((x) => +x.toFixed(4)) : null,
        verts: entries.length,
        maxDispM: +state.lastMaxDispM.toFixed(5),
        presets: PACKAGED_PRESETS,
      };
    },
    async setEnabled(on, enOpts = {}) {
      if (disposed) return api.status();
      await metaPromise;
      if (!state.adultCheck) state.adultCheck = adultFemaleCheck(state.meta);
      if (on) {
        if (!state.supported) return api.status();
        if (enOpts.adult === true) state.forcedAdult = true;
        if (!state.forcedAdult && !state.adultCheck.ok) return api.status();
        await activate();
        state.enabled = true;
        resetTracking();
        primeModels(1 / 60);
      } else {
        state.enabled = false;
        zeroAttr();
      }
      return api.status();
    },
    async setOptions(patch = {}) {
      const next = { ...options };
      for (const k of ['volume', 'condition', 'softness', 'damping', 'spread', 'reach']) {
        if (patch[k] !== undefined) next[k] = patch[k];
      }
      const needReload = next.volume !== options.volume || next.condition !== options.condition;
      const needWeights = needReload || next.spread !== options.spread || next.reach !== options.reach;
      Object.assign(options, next);
      if (disposed || !state.active) return api.status();
      if (needReload) {
        const data = await loadSwayData(options.volume, options.condition);
        models.left = new SwayModel(options.volume, options.condition, {
          adult: true, side: 'L', softness: options.softness, damping: options.damping, data,
        });
        models.right = new SwayModel(options.volume, options.condition, {
          adult: true, side: 'R', softness: options.softness, damping: options.damping, data,
        });
        computeOffsetWorld(models.left);
      } else {
        models.left.tune({ softness: options.softness, damping: options.damping });
        models.right.tune({ softness: options.softness, damping: options.damping });
      }
      if (needWeights) {
        entries = buildEntries();
        zeroAttr();
      }
      resetTracking();
      return api.status();
    },
    isActive() {
      return state.enabled && state.active && !!models && !!tracking && !disposed;
    },
    /* 暂停拖时间轴：从目标时刻往前 warm 一段重放胸腔运动（由 stage 逐帧摆好骨架），
       让位移是「这一时刻的物理结果」而不是上一帧的残留。 */
    resetForScrub() {
      if (!api.isActive()) return false;
      resetTracking();
      models.left.reset();
      models.right.reset();
      zeroAttr();
      return true;
    },
    update,
    dispose() {
      if (disposed) return;
      disposed = true;
      state.enabled = false;
      if (attr) {
        try {
          attr.array.fill(0);
          attr.needsUpdate = true;
        } catch { /* 几何体可能已释放 */ }
      }
    },
  };

  (async () => {
    try {
      state.meta = await metaPromise;
      state.adultCheck = adultFemaleCheck(state.meta);
      if (state.supported && state.adultCheck.ok) {
        await activate();
        if (state.active) {
          state.enabled = true;
          resetTracking();
          primeModels(1 / 60);
        }
      }
    } catch (err) {
      state.reason = `NatuPy 初始化失败：${err?.message ?? err}`;
    } finally {
      readyResolve(api.status());
    }
  })();

  return api;
}
