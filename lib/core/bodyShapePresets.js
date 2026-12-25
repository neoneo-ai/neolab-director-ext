/**
 * 体型预设 —— MPFB 表型滑杆（性别 / 年龄 / 肌肉 / 体重 / 比例 + 身高）的命名组合。
 *
 * 两层：**内置**（这批是实测调出来的，覆盖常用体型）+ **用户存**（面板上「存为预设」，
 * 落 localStorage）。预设只描述参数，不绑定具体 GLB —— 选中它只是把滑杆填好，
 * 真正生成仍走 `POST /__pose3d/body/mpfb`（同一道闸门、同样落 public/models/）。
 *
 * 参数口径与 MPFB 一致：0..1 的表型滑块（0 = 最小 / 1 = 最大，0.5 = 中性），身高单位米。
 */

export const MPFB_PRESET_KEY = '3dpose.mpfbPresets';
/** 用户预设上限（localStorage 配额 + 面板可读性） */
export const MAX_USER_BODY_PRESETS = 24;
/** 滑杆键（顺序即 UI 顺序） */
export const BODY_PRESET_PARAMS = ['gender', 'age', 'muscle', 'weight', 'proportions', 'cupsize'];

/** 内置体型：都是本机真跑过、过闸门的组合 */
export const BUILTIN_BODY_PRESETS = [
  {
    key: 'neutral',
    label: '中性标准',
    params: { gender: 0.5, age: 0.5, muscle: 0.5, weight: 0.5, proportions: 0.5, cupsize: 0.5 },
    height: 1.72,
  },
  {
    key: 'male-standard',
    label: '标准男',
    /* MakeHuman 官方男性的参数口径（gender 到底 + 成年年龄）：自然身高 1.729m，
       拉 1.78 只放大 3%。旧档 0.85 / 0.35 自然只有 1.533m，拉到 1.78 是「少年胸廓拉成
       成年身高」—— 前胸单薄、肩窄的主因（2026-11-04 换档，对比见 docs/body-rest-official-ab.png）。
       2026-11-05 备注：内置基座 bodyMale 已改成「中性标准 · 1.72m」那档（用户按面板效果拍板），
       本预设保留原义 —— 面板里「标准男」还是 gender 到底的 1.78m 成年男性，两者不再同值。 */
    params: { gender: 1.0, age: 0.5, muscle: 0.5, weight: 0.5, proportions: 0.5, cupsize: 0.5 },
    height: 1.78,
  },
  {
    /* 女性特征三个一起给才明显：gender 到底 + cupsize 抬起 + 臀腿比例（proportions / weight）。
       只调 gender（实测 0.15 + cupsize 0.5）看着像「没长开」—— 这就是用户报的那条。 */
    key: 'female-standard',
    label: '标准女',
    params: { gender: 0.0, age: 0.35, muscle: 0.4, weight: 0.55, proportions: 0.55, cupsize: 0.8 },
    height: 1.66,
  },
  {
    key: 'athletic',
    label: '壮汉',
    params: { gender: 0.9, age: 0.35, muscle: 0.85, weight: 0.65, proportions: 0.55, cupsize: 0.5 },
    height: 1.85,
  },
  {
    key: 'youth',
    label: '少年',
    params: { gender: 0.7, age: 0.15, muscle: 0.35, weight: 0.35, proportions: 0.45, cupsize: 0.5 },
    height: 1.62,
  },
  {
    key: 'soft',
    label: '丰腴',
    params: { gender: 0.1, age: 0.5, muscle: 0.3, weight: 0.85, proportions: 0.5, cupsize: 0.85 },
    height: 1.62,
  },
];

const clamp01 = (v, d = 0.5) => {
  /* null / undefined / '' 是「没给」，不是 0 —— Number(null) === 0 会把缺值悄悄压成最小体型 */
  if (v === null || v === undefined || v === '') return d;
  const n = Number(v);
  return Number.isFinite(n) ? Math.max(0, Math.min(1, n)) : d;
};

/** 预设键：小写、只留字母数字与连字符（存 localStorage 时当主键） */
export function presetKeyOf(label) {
  const s = String(label ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fa5]+/g, '-')
    .replace(/^-+|-+$/g, '');
  return s || `preset-${Date.now().toString(36)}`;
}

/**
 * 一条预设归一：参数夹到 0..1、身高夹到 1.2~2.3m，缺 label 就丢掉。
 * @returns {{key:string,label:string,params:object,height:number|null}|null}
 */
export function normalizeBodyPreset(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const label = String(raw.label ?? '').trim().slice(0, 24);
  if (!label) return null;
  const params = {};
  const src = raw.params ?? raw;
  for (const k of BODY_PRESET_PARAMS) params[k] = clamp01(src?.[k]);
  const h = Number(raw.height);
  const height = Number.isFinite(h) && h >= 1.2 && h <= 2.3 ? Math.round(h * 100) / 100 : null;
  return { key: String(raw.key ?? presetKeyOf(label)).slice(0, 64), label, params, height };
}

/**
 * 读用户预设（脏条目跳过并说明原因，不静默吞）。
 * @param {Storage|null} storage
 * @returns {{presets: object[], errors: string[]}}
 */
export function readUserBodyPresets(storage = null) {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return { presets: [], errors: [] };
  let text = null;
  try {
    text = store.getItem(MPFB_PRESET_KEY);
  } catch {
    return { presets: [], errors: ['读不到 localStorage（隐私模式？）'] };
  }
  if (!text) return { presets: [], errors: [] };
  let arr;
  try {
    arr = JSON.parse(text);
  } catch {
    return { presets: [], errors: ['存储里的体型预设不是合法 JSON'] };
  }
  if (!Array.isArray(arr)) return { presets: [], errors: ['存储里的体型预设不是数组'] };
  const presets = [];
  const errors = [];
  arr.forEach((raw, i) => {
    const p = normalizeBodyPreset(raw);
    if (!p) errors.push(`第 ${i + 1} 条缺 label，已跳过`);
    else presets.push(p);
  });
  return { presets, errors };
}

function writeUserBodyPresets(list, storage = null) {
  const store = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  if (!store) return { ok: false, error: '没有可写的 localStorage' };
  try {
    store.setItem(MPFB_PRESET_KEY, JSON.stringify(list));
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: `写不进 localStorage：${err.message}` };
  }
}

/**
 * 存一条用户预设（同名覆盖）。
 * @param {object} preset { label, params, height }
 * @returns {{ok:boolean, preset:object|null, replaced:boolean, error:string|null}}
 */
export function addUserBodyPreset(preset, { storage = null, max = MAX_USER_BODY_PRESETS } = {}) {
  const p = normalizeBodyPreset(preset);
  if (!p) return { ok: false, preset: null, replaced: false, error: '预设要有名字（1~24 字）' };
  const { presets, errors } = readUserBodyPresets(storage);
  if (errors.length) {
    /* 脏数据先留着不动（只报告），但写入时以能读出来的那批为底 */
  }
  const dup = presets.findIndex((x) => x.key === p.key || x.label === p.label);
  let replaced = false;
  if (dup >= 0) {
    presets[dup] = p;
    replaced = true;
  } else {
    if (presets.length >= max) {
      return { ok: false, preset: null, replaced: false, error: `预设已满 ${max} 条，先删一条` };
    }
    presets.push(p);
  }
  const w = writeUserBodyPresets(presets, storage);
  if (!w.ok) return { ok: false, preset: null, replaced: false, error: w.error };
  return { ok: true, preset: p, replaced, error: null };
}

/** 删一条用户预设 */
export function removeUserBodyPreset(key, { storage = null } = {}) {
  const { presets } = readUserBodyPresets(storage);
  const next = presets.filter((p) => p.key !== key);
  if (next.length === presets.length) return { ok: false, removed: false, error: '没有这条预设' };
  const w = writeUserBodyPresets(next, storage);
  return { ok: w.ok, removed: w.ok, error: w.error };
}

/**
 * 全部预设：内置在前、用户在后（用户覆盖同名内置时以用户为准）。
 * @returns {{items: object[], errors: string[]}}
 */
export function allBodyPresets(storage = null) {
  const { presets: user, errors } = readUserBodyPresets(storage);
  const userKeys = new Set(user.map((p) => p.key));
  const items = [
    ...BUILTIN_BODY_PRESETS.filter((p) => !userKeys.has(p.key)).map((p) => ({ ...p, builtin: true })),
    ...user.map((p) => ({ ...p, builtin: false })),
  ];
  return { items, errors };
}
