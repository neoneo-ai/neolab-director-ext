/**
 * motionClips.js —— 动作原语 → 可复用动作片段（纯数据 Clip）。
 *
 * 原语（MOTION）是「曲线已烘进姿态」的密帧源；这里把一段原语采样成 Clip（poseKeys），
 * 供时间轴泳道直接挂用（循环 / 变速 / 多角色叠加），不必经 LLM 现写节拍——
 * 与 scriptAnim 的分工：scriptAnim 吃 LLM 意图写多拍脚本，这里把单原语做成可复用片段。
 *
 * 循环口径：周期原语（rate 有定义）取整周期（u=0 与 u=1 同姿）→ 泳道循环无缝回绕；
 * 单次手势（无 rate）回整段动作，默认不循环（循环会跳回起点）。
 *
 * poseKeys 形状与 clip.js 一致：{ time, pose: { [骨骼短名]: { position, quaternion } }, easing }。
 */
import { MOTION, motionPose } from './primitives.js';
import { importThreeClip } from '../timeline/animImport.js';
import { Euler, Quaternion } from 'three';

const _euler = new Euler();
const _quat = new Quaternion();
const rad = (d) => (Number(d) || 0) * Math.PI / 180;

/** 欧拉度 → 四元数（与 poseController.applyPresetShape 同口径：rotation.set(X,Y,Z) 默认 XYZ 序） */
function degToQuat(deg) {
  _euler.set(rad(deg[0]), rad(deg[1]), rad(deg[2]), 'XYZ');
  _quat.setFromEuler(_euler);
  return [_quat.x, _quat.y, _quat.z, _quat.w];
}

let nextClipId = 0;

/** 原语是否周期动作（可无缝循环） */
export function isCyclicalClip(key) {
  return MOTION[key]?.rate !== undefined;
}

/**
 * 把一段原语采样成可复用动作片段。
 * @param {string} key MOTION 的键
 * @param {object} opts { seconds, speed, amp, fps }
 *   seconds 周期原语缺省取整周期（1/(speed*rate)），单次原语缺省 2s。
 * @returns {object|null} Clip（纯数据）；原语不存在 null
 */
export function makeMotionClip(key, opts = {}) {
  const def = MOTION[key];
  if (!def) return null;
  const speed = Number.isFinite(Number(opts.speed)) ? Math.min(3, Math.max(0.25, Number(opts.speed))) : 1;
  const amp = Number.isFinite(Number(opts.amp)) ? Math.min(1, Math.max(0, Number(opts.amp))) : 0.8;
  const cyclical = def.rate !== undefined;
  let seconds = Number(opts.seconds);
  if (!Number.isFinite(seconds) || seconds <= 0) {
    seconds = cyclical ? 1 / (speed * (def.rate ?? 1)) : 2;
  }
  if (cyclical) {
    /* 整周期：u=0 与 u=1 同姿，泳道循环无缝 */
    const cycles = Math.max(1, Math.round(seconds * speed * (def.rate ?? 1)));
    seconds = cycles / (speed * (def.rate ?? 1));
  }
  const fps = Number.isFinite(Number(opts.fps)) ? Math.min(60, Math.max(8, Number(opts.fps))) : 24;
  const n = Math.max(2, Math.round(seconds * fps) + 1);
  const poseKeys = [];
  for (let i = 0; i < n; i++) {
    const u = i / (n - 1);
    const frame = motionPose(key, u, { seconds, speed, amp });
    if (!frame) continue;
    /* poseKeys 的记录形状 = { [骨骼短名]: { quaternion } }（clip.js 口径）；
       原语给的是欧拉度，这里换算成四元数，否则播放器解析不到姿势通道、骨骼不动 */
    const pose = {};
    for (const [name, deg] of Object.entries(frame.bones ?? {})) {
      if (!Array.isArray(deg)) continue;
      pose[name] = { quaternion: degToQuat(deg) };
    }
    if (Array.isArray(frame.hips)) pose.Hips = { quaternion: degToQuat(frame.hips) };
    if (!Object.keys(pose).length) continue;
    poseKeys.push({ time: u * seconds, pose, easing: 'linear' });
  }
  if (!poseKeys.length) return null;
  nextClipId += 1;
  return {
    id: `motion-${key}-${nextClipId}`,
    name: `${def.label}${cyclical ? '（循环）' : ''}`,
    duration: seconds,
    tracks: [],
    poseKeys,
    source: { type: 'motion', key, cyclical },
  };
}

/** 片段词表：给控件 / LLM 挑原语用（哪些可无缝循环、建议时长） */
export function motionClipMeta() {
  return Object.entries(MOTION).map(([key, def]) => {
    const cyclical = def.rate !== undefined;
    const speed = 1;
    return {
      key,
      label: def.label,
      group: def.group,
      cyclical,
      seconds: cyclical ? +(1 / (speed * (def.rate ?? 1))).toFixed(2) : 2,
    };
  });
}

/**
 * 预烘动画（lib/public/motion/*.clip.json，scripts/bakeMotionClips.mjs 产物）→ 可挂 Clip。
 *
 * 烘好时已重定向到 canonical 目标（bodyMale：rest identity + 米制）：
 *   - 位置轨道按目标单位换算：`value_target = value_clip × targetUnitComp`（clip 单位 = 1m）
 *   - 四元数：若目标 rest 非 identity（如某些 Mixamo 素体），再做 canonical → 目标 rest 对齐
 *     （世界空间 delta：`W_tgt(t) = W_canonical(t) × W_tgt_rest`）；identity-rest 素体（bodyMale /
 *     bodyFemale / ybot / soldier）直接可用，跳过对齐。
 *
 * @param {object} rawClip .clip.json 解析结果（纯 JSON 数据）
 * @param {object} targetChar loadCharacter 返回值（含 unitComp / root / restQuats）
 * @returns {object} 可挂到 ClipPlayer 的 Clip
 */
export function prepareBakedClip(rawClip, targetChar = {}) {
  const clip = JSON.parse(JSON.stringify(rawClip));
  if (!Array.isArray(clip.tracks)) clip.tracks = [];

  /* 单位换算：clip 位置轨道是米（canonical unitComp=1）→ 乘目标 unitComp */
  const tgtUnit = Number(targetChar?.unitComp) || 1;
  if (Math.abs(tgtUnit - 1) > 0.001) {
    for (const track of clip.tracks) {
      if (track.channel !== 'position') continue;
      for (const key of track.keys) key.value = key.value.map((v) => v * tgtUnit);
    }
  }

  /* rest 朝向对齐（仅当目标 rest 不是 identity） */
  if (targetChar?.root) {
    alignCanonicalQuats(clip, targetChar.root, targetChar.restQuats ?? null);
  }
  return clip;
}

/**
 * canonical 局部四元数 → 目标素体 rest 基准。
 * 只对 rest 非 identity 的目标生效（用目标骨骼层级把 canonical local 链成世界朝向，
 * 再 `W_tgt(t) = W_canonical(t) × W_tgt_rest` 后换回局部）。identity 目标直接返回。
 */
function alignCanonicalQuats(clip, targetRoot, targetRestQuats) {
  targetRoot.updateMatrixWorld(true);
  const tgtMap = new Map();
  targetRoot.traverse((o) => {
    if (o.isBone) {
      const s = shortBoneName(o.name);
      if (s && !tgtMap.has(s)) tgtMap.set(s, o);
    }
  });

  const qTracks = new Map();
  for (const t of clip.tracks) {
    if (t.channel === 'quaternion') qTracks.set(t.bone, t);
  }
  if (!qTracks.size) return;

  const tgtRestWorld = computeRestWorldQuats(tgtMap, targetRestQuats);

  /* 目标 rest 全 identity → canonical 值直接可用 */
  let allIdentity = true;
  for (const q of tgtRestWorld.values()) {
    if (Math.abs(q.x) + Math.abs(q.y) + Math.abs(q.z) + Math.abs(q.w - 1) > 1e-4) {
      allIdentity = false;
      break;
    }
  }
  if (allIdentity) return;

  /* 目标骨骼按深度排序（父先于子） */
  const order = [];
  const walk = (node, depth) => {
    if (node.isBone) {
      const s = shortBoneName(node.name);
      if (s && tgtMap.get(s) === node) order.push({ short: s, node, depth });
    }
    for (const c of node.children) walk(c, depth + 1);
  };
  walk(targetRoot, 0);
  order.sort((a, b) => a.depth - b.depth);

  const timeSet = new Set();
  for (const t of clip.tracks) for (const k of t.keys) timeSet.add(k.time);
  const times = [...timeSet].sort((a, b) => a - b);

  const localAt = (track, time) => {
    if (!track || !track.keys.length) return new Quaternion();
    let best = track.keys[0];
    let bestDt = Infinity;
    for (const k of track.keys) {
      const dt = Math.abs(k.time - time);
      if (dt < bestDt) { bestDt = dt; best = k; }
    }
    const v = best.value;
    return new Quaternion(v[0], v[1], v[2], v[3]);
  };

  for (const time of times) {
    /* canonical 世界朝向：按目标层级链 local（canonical rest = identity） */
    const cWorld = new Map();
    const worldOf = (short) => {
      if (cWorld.has(short)) return cWorld.get(short);
      const local = localAt(qTracks.get(short), time);
      const b = tgtMap.get(short);
      const p = b?.parent;
      const pw = p && p.isBone && tgtMap.has(shortBoneName(p.name))
        ? worldOf(shortBoneName(p.name)).clone()
        : new Quaternion();
      const w = pw.multiply(local);
      cWorld.set(short, w);
      return w;
    };

    const tgtWorld = new Map();
    for (const { short, node } of order) {
      const track = qTracks.get(short);
      if (!track) continue;
      const cw = worldOf(short);
      const restW = tgtRestWorld.get(short) ?? new Quaternion();
      const wTgt = cw.clone().multiply(restW);
      tgtWorld.set(short, wTgt);

      const p = node.parent;
      let pw;
      if (p && p.isBone) {
        const ps = shortBoneName(p.name);
        pw = (tgtWorld.get(ps) ?? tgtRestWorld.get(ps) ?? new Quaternion()).clone();
      } else {
        pw = new Quaternion();
      }
      const localTgt = pw.invert().multiply(wTgt).normalize();
      for (const k of track.keys) {
        if (Math.abs(k.time - time) < 1e-6) {
          k.value = [localTgt.x, localTgt.y, localTgt.z, localTgt.w];
          break;
        }
      }
    }
  }
}

/**
 * 素体自带动画 → 可复用动作片段（纯数据 Clip），带跨素体单位换算。
 *
 * ## 单位换算
 *
 * Mixamo 素体（ybot / soldier）是厘米建模（unitComp = 100，Armature scale = 0.01），
 * bodyMale / bodyFemale 是米制（unitComp = 1）。position 轨道值在源素体的局部空间里，
 * 挂到目标素体时必须换算：`value_target = value_source × (targetUnitComp / sourceUnitComp)`。
 *
 * 例：ybot Hips.position y = 101.73（cm）→ bodyMale 需要 1.02（m），乘 1/100 = 0.01。
 *
 * @param {object} sourceChar loadCharacter 返回值（含 key, animations, unitComp）
 * @param {string} animName 动画原始名（大小写混合，如 "Walk" / "walk"；可带 _glb 后缀，自动剥离）
 * @param {object} targetChar loadCharacter 返回值（含 unitComp），用于单位换算
 * @param {object} [opts]
 * @param {string} [opts.id] clip 标识（缺省用 `glb-${sourceChar.key}-${animName}`）
 * @param {string} [opts.name] 显示名（缺省用动画原始名）
 * @returns {{ clip: object, diagnostics: object } | null} Clip + 诊断；动画不存在 null
 */
export function makeGlbClip(sourceChar, animName, targetChar, opts = {}) {
  const anims = sourceChar?.animations ?? [];
  if (!anims.length) return null;

  /* 剥离 _glb 后缀（clipRegistry 加的，方便与原语区分） */
  const strippedName = String(animName ?? '').replace(/_glb$/i, '');

  /* 找动画：精确匹配原始名，或大小写不敏感匹配归一化名 */
  const normalized = strippedName.toLowerCase().replace(/[_\s-]+/g, '_');
  let threeClip = anims.find((a) => a.name === strippedName);
  if (!threeClip) {
    threeClip = anims.find((a) => {
      const n = String(a.name ?? '').toLowerCase().replace(/[_\s-]+/g, '_');
      return n === normalized;
    });
  }
  if (!threeClip) return null;

  /* 导入为纯数据 clip */
  const { clip, diagnostics } = importThreeClip(threeClip, {
    id: opts.id ?? `glb-${sourceChar.key}-${animName}`,
    name: opts.name ?? threeClip.name,
    sourceType: 'glb',
    sourceCharacter: sourceChar.key,
  });

  /* 单位换算：position 轨道值 × (targetUnitComp / sourceUnitComp) */
  const srcUnit = Number(sourceChar.unitComp) || 1;
  const tgtUnit = Number(targetChar?.unitComp) || 1;
  const unitRatio = tgtUnit / srcUnit;

  if (Math.abs(unitRatio - 1) > 0.001) {
    for (const track of clip.tracks) {
      if (track.channel !== 'position') continue;
      for (const key of track.keys) {
        key.value = key.value.map((v) => v * unitRatio);
      }
    }
  }

  /* 跨素体旋转重定向：世界空间 delta 传递（见 retargetQuatsWorld） */
  if (opts.restPoseAlign !== false && sourceChar?.root && targetChar?.root) {
    retargetQuatsWorld(clip, sourceChar.root, targetChar.root, sourceChar.restQuats ?? null, targetChar.restQuats ?? null);
  }

  return { clip, diagnostics };
}

/** 去 mixamorig 前缀 → 短名（"mixamorig1Hips" → "Hips"） */
function shortBoneName(name) {
  return String(name ?? '').replace(/^mixamorig\d*[:._\-]*/i, '');
}

/**
 * 按「rest 局部四元数」推每个骨骼的 rest 世界朝向。
 *
 * 优先用加载时快照的 restQuats（角色挂载后 stage 会 applyPreset('stand') 摆站姿，
 * 当前 bone.quaternion 已不是 rest）；没有快照时退回当前 bone.quaternion。
 * 非骨骼父节点不参与姿态动画，其世界朝向可直接取当前值。
 */
function computeRestWorldQuats(boneMap, restLocalMap) {
  const cache = new Map();
  const worldOf = (short) => {
    if (cache.has(short)) return cache.get(short);
    const b = boneMap.get(short);
    if (!b) return new Quaternion();
    const local = restLocalMap?.get(short) ?? b.quaternion;
    const p = b.parent;
    let pw;
    if (p && p.isBone) {
      const ps = shortBoneName(p.name);
      pw = boneMap.has(ps) ? worldOf(ps).clone() : p.getWorldQuaternion(new Quaternion());
    } else if (p) {
      pw = p.getWorldQuaternion(new Quaternion());
    } else {
      pw = new Quaternion();
    }
    const w = pw.multiply(local.clone());
    cache.set(short, w);
    return w;
  };
  const out = new Map();
  for (const s of boneMap.keys()) out.set(s, worldOf(s));
  return out;
}

/**
 * 跨素体旋转重定向：世界空间 delta 传递。
 *
 * 背景：不同来源的骨架 rest pose 骨骼局部朝向不同（Mixamo FBX 的 LeftUpLeg rest 是
 * 绕 Z 轴 ~180°，MPFB2 bodyMale 全部 identity）。直接把源动画的局部 quaternion 抄到
 * 目标骨骼上，肢体朝向会错位。正确做法是传递**世界空间旋转增量**：
 *
 *   Δ_world(t) = W_src(t) × inverse(W_src_rest)
 *   W_tgt(t)   = Δ_world(t) × W_tgt_rest
 *   q_tgt_local(t) = inverse(W_tgt_parent(t)) × W_tgt(t)
 *
 * 其中 W_src(t) 由源骨架按父子顺序逐级乘 local 动画 quaternion 得到；rest 世界朝向由
 * 加载时快照的 restQuats（见 character.js prepareGltf）推出 —— 不能用当前 bone.quaternion，
 * 角色挂载后 stage 会 applyPreset('stand') 摆站姿，当前姿势不是 rest。对 rest 全 identity
 * 的源（ybot GLB）此变换退化为恒等（原值直接可用），所以兼容已验证的 GLB 路径。
 *
 * @param {object} clip importThreeClip 的输出（就地修改 quaternion 轨道 key.value）
 * @param {object} sourceRoot 源骨架根节点（Object3D）
 * @param {object} targetRoot 目标骨架根节点（Object3D）
 * @param {Map<string, Quaternion>|null} [sourceRestQuats] 源骨骼 rest 局部四元数快照
 * @param {Map<string, Quaternion>|null} [targetRestQuats] 目标骨骼 rest 局部四元数快照
 */
function retargetQuatsWorld(clip, sourceRoot, targetRoot, sourceRestQuats = null, targetRestQuats = null) {
  sourceRoot.updateMatrixWorld(true);
  targetRoot.updateMatrixWorld(true);

  const collect = (root) => {
    const map = new Map();
    root.traverse((o) => {
      if (o.isBone) {
        const s = shortBoneName(o.name);
        if (s && !map.has(s)) map.set(s, o);
      }
    });
    return map;
  };
  const srcMap = collect(sourceRoot);
  const tgtMap = collect(targetRoot);

  /* quaternion 轨道按骨骼短名索引 */
  const qTracks = new Map();
  for (const t of clip.tracks) {
    if (t.channel === 'quaternion') qTracks.set(t.bone, t);
  }
  if (!qTracks.size) return;

  /* 所有关键帧时刻的并集 */
  const timeSet = new Set();
  for (const t of clip.tracks) for (const k of t.keys) timeSet.add(k.time);
  const times = [...timeSet].sort((a, b) => a - b);

  /* rest 世界朝向：用 restQuats 快照推（当前骨骼可能已被站姿预设改动） */
  const srcRestWorld = computeRestWorldQuats(srcMap, sourceRestQuats);
  const tgtRestWorld = computeRestWorldQuats(tgtMap, targetRestQuats);

  /* 目标骨骼按深度排序（父先于子） */
  const targetOrder = [];
  const walk = (node, depth) => {
    if (node.isBone) {
      const s = shortBoneName(node.name);
      if (s && tgtMap.get(s) === node) targetOrder.push({ short: s, node, depth });
    }
    for (const c of node.children) walk(c, depth + 1);
  };
  walk(targetRoot, 0);
  targetOrder.sort((a, b) => a.depth - b.depth);

  /* 源轨道在任意时刻的局部 quaternion 采样 */
  const sampleLocal = (short, time) => {
    const track = qTracks.get(short);
    if (!track || !track.keys.length) {
      const b = srcMap.get(short);
      return b ? b.quaternion.clone() : new Quaternion();
    }
    const keys = track.keys;
    if (time <= keys[0].time) {
      const v = keys[0].value;
      return new Quaternion(v[0], v[1], v[2], v[3]);
    }
    const lastKey = keys[keys.length - 1];
    if (time >= lastKey.time) {
      const v = lastKey.value;
      return new Quaternion(v[0], v[1], v[2], v[3]);
    }
    let lo = 0;
    let hi = keys.length - 1;
    while (hi - lo > 1) {
      const mid = (lo + hi) >> 1;
      if (keys[mid].time <= time) lo = mid;
      else hi = mid;
    }
    const k0 = keys[lo];
    const k1 = keys[hi];
    const q0 = new Quaternion(k0.value[0], k0.value[1], k0.value[2], k0.value[3]);
    const q1 = new Quaternion(k1.value[0], k1.value[1], k1.value[2], k1.value[3]);
    const alpha = (time - k0.time) / Math.max(1e-9, k1.time - k0.time);
    return q0.slerp(q1, alpha);
  };

  /* 源骨架在时刻 t 的世界朝向（按需递归计算，父先于子） */
  const srcWorldCache = new Map();
  const srcWorldAt = (short, time) => {
    if (srcWorldCache.has(short)) return srcWorldCache.get(short);
    const b = srcMap.get(short);
    if (!b) return new Quaternion();
    const local = sampleLocal(short, time);
    const p = b.parent;
    let pw;
    if (p && p.isBone) {
      const ps = shortBoneName(p.name);
      pw = srcMap.has(ps) ? srcWorldAt(ps, time).clone() : p.getWorldQuaternion(new Quaternion());
    } else if (p) {
      pw = p.getWorldQuaternion(new Quaternion());
    } else {
      pw = new Quaternion();
    }
    const w = pw.multiply(local);
    srcWorldCache.set(short, w);
    return w;
  };

  /* 逐时刻重定向 */
  for (const time of times) {
    srcWorldCache.clear();
    const tgtWorld = new Map();

    for (const { short, node } of targetOrder) {
      const track = qTracks.get(short);
      if (!track) continue;
      const srcBone = srcMap.get(short);
      const srcRest = srcRestWorld.get(short);
      const tgtRest = tgtRestWorld.get(short);
      if (!srcBone || !srcRest || !tgtRest) continue;

      /* Δ_world = W_src(t) × inverse(W_src_rest) */
      const wSrc = srcWorldAt(short, time);
      const delta = wSrc.clone().multiply(srcRest.clone().invert());
      /* W_tgt(t) = Δ_world × W_tgt_rest */
      const wTgt = delta.multiply(tgtRest);
      tgtWorld.set(short, wTgt);

      /* 目标父节点世界朝向（非骨骼父节点静态 rest） */
      const p = node.parent;
      let pw;
      if (p && p.isBone) {
        const ps = shortBoneName(p.name);
        pw = (tgtWorld.get(ps) ?? tgtRestWorld.get(ps) ?? p.getWorldQuaternion(new Quaternion())).clone();
      } else if (p) {
        pw = p.getWorldQuaternion(new Quaternion());
      } else {
        pw = new Quaternion();
      }

      /* q_tgt_local = inverse(W_tgt_parent) × W_tgt(t) */
      const localTgt = pw.invert().multiply(wTgt).normalize();

      /* 写入该时刻的 key */
      for (const k of track.keys) {
        if (Math.abs(k.time - time) < 1e-6) {
          k.value = [localTgt.x, localTgt.y, localTgt.z, localTgt.w];
          break;
        }
      }
    }
  }
}