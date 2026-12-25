/**
 * 骨骼编解码共用层（Node 与浏览器同一套算法）。
 *
 * 场景文件（sceneFile.js）、控制器（poseController.js）与批量脚本（scripts/*.mjs）都靠它，
 * 所以「浏览器导出的产物，脚本必须读得懂」是这条模块的第一约束：不 import three、不碰 DOM
 * （沿用 src/core/boneFilter.js 的规矩）。THREE 对象 ↔ 纯记录的换算在 poseController.js 里做。
 *
 * 关键约定（场景文件的 rig 主体照这些规矩写）：
 *  · 骨骼以「短名」为 key（去 mixamorig 前缀；重名者追加 #序号，按遍历序定序），
 *    于是同一份差值在任意 Mixamo 命名规范的素体之间可迁移。
 *  · 数值只记录**与绑定姿态的差值**，与 presets.js「角度作用于绑定姿态」的语义一致；
 *    导入时先回填绑定姿态，再叠加差值。
 *  · canonical 串是骨架指纹与文件指纹的共同基础（定精度 + 键排序）。
 */

/** 骨骼差值判定阈值：位移小于此值视为与绑定姿态一致 */
const EPS = 1e-9;
/**
 * 角度判定阈值：poseDiff 里比较四元数要先归一化，非单位四元数（从 THREE 直接取出的
 * 分量 hypot 常有 1e-16 级误差）会让「完全没动的骨头」算出 1e-8 弧度噪声。
 * 用 1e-9 当角度阈值会把这类骨头全写进文件 —— 角度必须按 1e-6 判定。
 */
const EPS_ANG = 1e-6;
/** canonical 化时的数值精度（9 位小数，float 往返足够） */
const DIGITS = 9;

// ════════════════════════════════════════════════════════════
// 基础工具：哈希 / 短名 / canonical JSON
// ════════════════════════════════════════════════════════════

/** FNV-1a 32 位（纯字符串，跨浏览器与 Node 结果一致） */
export function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** 16 位十六进制指纹（两个独立哈希拼接，够用且零依赖） */
export function fingerprint16(str) {
  const a = fnv1a(str);
  const b = fnv1a(str.split('').reverse().join('') + '\u0001' + str.length);
  return a.toString(16).padStart(8, '0') + b.toString(16).padStart(8, '0');
}

/** "mixamorig:Hips" / "mixamorigHips" / "mixamorig5LeftArm" → "Hips" / "LeftArm" */
export function shortBoneName(name) {
  return String(name).replace(/^mixamorig\d*[:._\-]*/i, '');
}

/**
 * 骨骼 key 去重：重名骨骼（部分素体存在同名子骨）追加 #序号。
 * 导出与导入共用此函数 → 同一遍历序必然得到同一份 key。
 */
export function uniqueBoneKeys(names) {
  const seen = new Map();
  return names.map((n) => {
    const short = shortBoneName(n);
    const count = seen.get(short) ?? 0;
    seen.set(short, count + 1);
    return count === 0 ? short : `${short}#${count}`;
  });
}

const round = (n) => {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  /* 去掉 -0，避免 canonical 串出现 "0" / "-0" 两种写法导致指纹不稳 */
  const r = Number(v.toFixed(DIGITS));
  return r === 0 ? 0 : r;
};

/** 定精度取整（sceneFile.js 与索引脚本共用，避免各处各写一份 toFixed） */
export const roundNumber = round;

/** 稳定序列化：对象键排序 + 数值定精度（指纹与校验共用） */
export function canonJSON(v) {
  if (v === null) return 'null';
  const t = typeof v;
  if (t === 'number') return JSON.stringify(round(v));
  if (t === 'string' || t === 'boolean') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonJSON).join(',')}]`;
  if (t === 'object') {
    const keys = Object.keys(v).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonJSON(v[k])}`).join(',')}}`;
  }
  return 'null';
}

// ════════════════════════════════════════════════════════════
// 骨骼记录：{ key, p:[x,y,z], q:[x,y,z,w] }（局部变换，绑定姿态基线）
// ════════════════════════════════════════════════════════════

export function quatNorm(q) {
  const l = Math.hypot(q[0], q[1], q[2], q[3]) || 1;
  return [q[0] / l, q[1] / l, q[2] / l, q[3] / l];
}

/** 两四元数夹角（弧度）：2·acos(|dot|)，与 THREE.Quaternion.angleTo 同义 */
export function quatAngle(a, b) {
  const na = quatNorm(a);
  const nb = quatNorm(b);
  const d = Math.min(1, Math.abs(na[0] * nb[0] + na[1] * nb[1] + na[2] * nb[2] + na[3] * nb[3]));
  return 2 * Math.acos(d);
}

/**
 * 骨架结构指纹：只由骨骼 key 序列决定（同一素体 = 同一指纹，与姿态无关）。
 */
export function rigFingerprint(records) {
  return fingerprint16(records.map((r) => r.key).join('|'));
}

/**
 * 绑定姿态指纹：由绑定姿态的局部四元数决定。
 * 素体资源被换掉（绑定姿态变了）→ 相对角度语义失效，导入时给出警告。
 */
export function bindFingerprint(records) {
  return fingerprint16(
    records.map((r) => `${r.key}:${round(r.q[0])},${round(r.q[1])},${round(r.q[2])},${round(r.q[3])}`).join('|'),
  );
}

/**
 * 姿态与绑定姿态的差值：只保留真正动了的骨骼。
 * @param {Array} bind 绑定姿态记录（基线）
 * @param {Array} pose 当前姿态记录（与 bind 同 key 序）
 * @param {boolean} absolute true = 全量写出（不省差值）
 */
export function poseDiff(bind, pose, absolute = false) {
  const bones = {};
  for (let i = 0; i < pose.length; i++) {
    const p = pose[i];
    const b = bind[i];
    if (!b || b.key !== p.key) continue;
    const rec = {};
    const dq = quatAngle(p.q, b.q);
    if (absolute || dq > EPS_ANG) rec.q = p.q.map(round);
    const dx = p.p[0] - b.p[0];
    const dy = p.p[1] - b.p[1];
    const dz = p.p[2] - b.p[2];
    if (absolute || Math.hypot(dx, dy, dz) > EPS) rec.p = p.p.map(round);
    if (Object.keys(rec).length) bones[p.key] = rec;
  }
  return bones;
}

/**
 * 绑定姿态 + 差值 → 绝对记录（导入用）。
 * @returns {{ records: Array, missing: string[] }} missing = 文件里有、骨架里没有的 key
 */
export function poseMerge(bind, bones) {
  const byKey = new Map(bind.map((r) => [r.key, r]));
  const records = bind.map((r) => {
    const d = bones?.[r.key];
    if (!d) return { key: r.key, p: r.p.map(round), q: r.q.map(round) };
    return {
      key: r.key,
      p: (d.p ?? r.p).map(round),
      q: (d.q ?? r.q).map(round),
    };
  });
  const missing = Object.keys(bones ?? {}).filter((k) => !byKey.has(k));
  return { records, missing };
}

/**
 * 两份记录的偏差：最大旋转角（弧度）+ 最大位移。round-trip 自校验用。
 * @returns {{ angle: number, pos: number, bones: number }}
 */
export function maxPoseDelta(a, b) {
  const mapB = new Map(b.map((r) => [r.key, r]));
  let angle = 0;
  let pos = 0;
  let bones = 0;
  for (const r of a) {
    const o = mapB.get(r.key);
    if (!o) continue;
    bones++;
    angle = Math.max(angle, quatAngle(r.q, o.q));
    pos = Math.max(
      pos,
      Math.hypot(r.p[0] - o.p[0], r.p[1] - o.p[1], r.p[2] - o.p[2]),
    );
  }
  return { angle, pos, bones };
}

/**
 * 位移通道换单位 —— 跨「单位空间」的基座之间套姿态必须走这一条。
 *
 * 文件里的 p 是**源骨架自己的局部单位**（`rig.unitComp` 记的就是它：Mixamo GLB 根缩放 0.01
 * → unitComp 100 → p 是「厘米」；SMPL / MPFB 通路的米制素体根缩放 1 → unitComp 1 → p 是米）。
 * 把厘米空间的 p 原样写进米制骨架 = 髋骨落到 33.95 米（33 米高的“人”：视口里没有人、
 * 预览图被机位框成一片黑 —— 标准基座迁移后预览全废就是这条）。
 *
 * 只换算文件真写了 p 的骨头：poseMerge 会用**目标骨架**的绑定位移补上其余骨头，
 * 那些值本来就是目标空间的，乘上去等于把人家骨架缩放 100 倍。
 * @param {object} bones 差值表（短名 → {p,q}）
 * @param {number} factor 目标 unitComp ÷ 源 unitComp
 * @returns {object} 换完单位的差值表（factor 为 1 / 非有限值时原表直出）
 */
export function scaleBoneOffsets(bones, factor = 1) {
  if (!bones || typeof bones !== 'object' || Array.isArray(bones)) return bones;
  if (!Number.isFinite(factor) || factor === 1) return bones;
  const out = {};
  for (const [key, rec] of Object.entries(bones)) {
    out[key] = rec && Array.isArray(rec.p) && rec.p.length === 3
      ? { ...rec, p: rec.p.map((n) => Number(n) * factor) }
      : rec;
  }
  return out;
}

/**
 * 「骨骼差值表 + 骨架身份段」校验 —— 场景文件的 rig 主体。
 * 一个文件里有 N 副骨架，必须逐副跑同一套骨骼校验（sceneFile.js 逐 subject 调用这一条）。
 * @param {object} o { bones, rig }
 * @returns {{ errors: string[], warnings: string[] }}
 */
export function validateRigPayload({ bones, rig } = {}) {
  const errors = [];
  const warnings = [];
  if (!bones || typeof bones !== 'object' || Array.isArray(bones)) {
    errors.push('bones 必须是「短名 → 变换」的对象');
  } else {
    for (const [key, rec] of Object.entries(bones)) {
      if (!rec || typeof rec !== 'object') { errors.push(`${key}: 记录不是对象`); continue; }
      /* 差值文件允许只写 p（旋转没动）或只写 q（位移没动）—— 缺的那一项按绑定姿态取值。
         这里如果把缺 q 当错误，poseDiff 写出的文件会被索引整份跳过（库里凭空少条目）。 */
      if (rec.q === undefined && rec.p === undefined) {
        warnings.push(`${key}: 空记录（既无 q 也无 p）`);
        continue;
      }
      if (rec.q !== undefined) {
        if (!Array.isArray(rec.q) || rec.q.length !== 4 || rec.q.some((n) => !Number.isFinite(n))) {
          errors.push(`${key}: quaternion 需要 4 个有限数值`);
        } else {
          const len = Math.hypot(rec.q[0], rec.q[1], rec.q[2], rec.q[3]);
          if (Math.abs(len - 1) > 1e-3) warnings.push(`${key}: 四元数未归一化（|q|=${len.toFixed(4)}），导入时自动归一`);
        }
      }
      if (rec.p !== undefined && (!Array.isArray(rec.p) || rec.p.length !== 3 || rec.p.some((n) => !Number.isFinite(n)))) {
        errors.push(`${key}: position 需要 3 个有限数值`);
      }
    }
    if (!Object.keys(bones).length) warnings.push('bones 为空：等价于绑定姿态');
  }
  if (rig) {
    if (!Number.isFinite(rig.boneCount)) warnings.push('rig.boneCount 缺失');
    if (!rig.rigFingerprint) warnings.push('rig.rigFingerprint 缺失：跨素体迁移无法校验');
  } else {
    warnings.push('rig 段缺失：骨架身份未知，导入只能按短名交集匹配');
  }
  return { errors, warnings };
}

/**
 * meta.source 归一：索引层认的四个字段（type / url / image / license，见 poseLibrary.js
 * 的 makeEntry）补齐默认值，其余字段（estimator、model、zSign、photo、estimatedAt…）
 * 原样带上 —— 来源细节必须跟场景完整往返，不能「导出一次就丢掉估点参数」。
 */
export function normalizeSource(source) {
  const s = source && typeof source === 'object' ? source : {};
  const out = {
    type: s.type ?? 'manual',
    url: s.url ?? null,
    image: s.image ?? null,
    license: s.license ?? null,
  };
  for (const [k, v] of Object.entries(s)) {
    if (!(k in out) && v !== undefined) out[k] = v;
  }
  return out;
}

