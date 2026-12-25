/**
 * 自定义素体注册表（运行时 localStorage 层）。
 *
 * 背景：内置素体（CHARACTERS）写死在 src/core/character.js，要进仓库；而「照片 → 素体」
 * 的产物（scripts/smplRigGlb.py → public/models/<key>.glb）含 SMPL 派生几何，**不能入库**。
 * 于是网页导入走这一层：产物只落在本机 public/models/，条目只存 localStorage，
 * 内置条目永远权威（自定义条目不得顶掉同名内置 key，也不得改它的 label / 机位）。
 *
 * 三条硬约定：
 *  1. **key 必须形如 `body...`**（`^body[A-Za-z0-9_-]{1,40}$`）：与内置 key（ybot / soldier /
 *     rig / woman / man / ch38 / ch07 / body1391）天然分层，.gitignore 的 `public/models/body*`
 *     也正好覆盖它 —— 导入产物不可能撞进仓库里已入库的 GLB 名。
 *  2. **URL 不可由调用方给**：一律 `/models/<key>.glb`。注册表是「本机产物的登记簿」，
 *     给一个任意 URL 就等于把编辑器指向任意远程资源（跨站加载 + 路径穿越都是白送）。
 *  3. **机位必须是三个有限数**：`camera` / `target` 各 3 个有限数。相机取到 NaN 的表现是
 *     画面黑掉 —— 最难查的一类，必须在入库这一关挡掉。
 *
 * 纯逻辑模块：不 import three、不碰 DOM，Node 脚本与浏览器共用同一份判定
 * （与 src/core/boneFilter.js 同一思路）。
 */

/** localStorage 键：整份自定义素体登记簿 */
export const CUSTOM_BODIES_KEY = 'poseDemo.customBodies';
/** 自定义素体的键名规则：前缀 body，与内置 key 分层，且正好落进 .gitignore 的 public/models/body* */
export const BODY_KEY_RE = /^body[A-Za-z0-9_-]{1,40}$/;
/** 前缀本身（sanitizeBodyKey 保证它以它开头） */
export const BODY_KEY_PREFIX = 'body';
/** 登记簿条数上限：一条 = 本机一份 GLB（约 300KB），上百条没有使用场景 */
export const MAX_CUSTOM_BODIES = 24;
/** 产物伺服前缀（vite 的 public/ 目录 → 站点根） */
export const MODEL_URL_PREFIX = '/models/';
/** 缺文件时的默认提示：告诉用户「怎么从照片重新生成」（同 character.js 的 importHint 口径） */
export const DEFAULT_IMPORT_HINT =
  '照片重新生成：npm run body:rig -- "<照片.png>" --key <key> --force，'
  + '再跑 npm run body:import -- "public/models/<key>.glb" --key <key>';

/** 归一后的条目键名（非法返回 null）：去扩展名、非法字符换 `-`、补前缀、截长度 */
export function sanitizeBodyKey(input) {
  const raw = String(input ?? '')
    .replace(/\.[^.]+$/, '')                                   // 照片名当键名时去掉扩展名
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  if (!raw) return null;
  const keyed = BODY_KEY_RE.test(raw) ? raw : `${BODY_KEY_PREFIX}-${raw}`;
  const clipped = keyed.slice(0, BODY_KEY_PREFIX.length + 40);
  return BODY_KEY_RE.test(clipped) ? clipped : null;
}

/** 严格校验键名（读 localStorage 时用，不做「补前缀」这种顺手修） */
export function validateBodyKey(key) {
  const k = String(key ?? '');
  if (!k) return { key: null, error: '缺少素体键名' };
  if (!BODY_KEY_RE.test(k)) {
    return { key: null, error: `键名「${k}」不符合规则（必须形如 ${BODY_KEY_RE.source}）` };
  }
  return { key: k, error: null };
}

/** 产物伺服地址：只由键名决定 */
export function bodyUrl(key) {
  return `${MODEL_URL_PREFIX}${key}.glb`;
}

/** 三个有限数 → 定长 3 的 number 数组；不合格返回 null */
function triple(v) {
  if (!Array.isArray(v) || v.length !== 3) return null;
  const nums = v.map(Number);
  return nums.every(Number.isFinite) ? nums : null;
}

/**
 * 机位归一：`{ camera: [x,y,z], target: [x,y,z] }`，两侧都必须是三个有限数。
 * @returns {{ camera: number[], target: number[] } | null}
 */
export function normalizeBodyView(view) {
  const camera = triple(view?.camera);
  const target = triple(view?.target);
  if (!camera || !target) return null;
  return { camera, target };
}

/**
 * 单条目归一（读 localStorage / 导入回包都过这一关）。
 * @param {object} entry
 * @param {string[]} [reserved] 内置键名：撞上就整条拒收（内置条目权威）
 * @returns {{ ok: boolean, cfg: object|null, error: string|null }}
 */
export function normalizeCustomBody(entry, reserved = []) {
  if (!entry || typeof entry !== 'object') return { ok: false, cfg: null, error: '条目不是对象' };

  const { key, error: keyErr } = validateBodyKey(entry.key);
  if (keyErr) return { ok: false, cfg: null, error: keyErr };
  if (reserved.includes(key)) {
    return { ok: false, cfg: null, error: `「${key}」是内置素体，网页导入不得覆盖内置条目` };
  }
  /* 程序化骨架没有 GLB —— 注册表只管本机产物 */
  if (entry.procedural === true) {
    return { ok: false, cfg: null, error: `「${key}」声明为程序化骨架 —— 注册表只登记本机 GLB 素体` };
  }

  const view = normalizeBodyView(entry.view);
  if (!view) {
    return { ok: false, cfg: null, error: `「${key}」机位非法：camera / target 必须是三个有限数` };
  }
  const label = String(entry.label ?? key).trim().slice(0, 80);
  if (!label) return { ok: false, cfg: null, error: `「${key}」显示名为空` };

  const cfg = {
    key,
    label,
    /* URL 由键名决定（见文件头约定 2）—— 调用方传进来的 url 一律不用 */
    url: bodyUrl(key),
    localImport: true,
    importHint: String(
      entry.importHint || DEFAULT_IMPORT_HINT.replace(/<key>/g, key),
    ).slice(0, 400),
    view,
  };
  const sourceImage = typeof entry.sourceImage === 'string' ? entry.sourceImage.trim() : '';
  if (sourceImage) cfg.sourceImage = sourceImage.slice(0, 300);
  if (entry.meta && typeof entry.meta === 'object') {
    /* 只留人话级别的元数据：betas / 身高 / 来源照片 / 生成时间。蒙皮与骨骼表在 GLB 与
       同名 meta.json 里，塞进 localStorage 只会把配额吃光（一条 SMPL boneJoints 就 ~2KB） */
    const meta = {};
    for (const k of ['height', 'betas', 'generatedAt', 'estimator', 'source', 'axes', 'bones', 'bytes']) {
      if (entry.meta[k] !== undefined) meta[k] = entry.meta[k];
    }
    if (Object.keys(meta).length) cfg.meta = meta;
  }
  if (Number.isFinite(Number(entry.bytes))) cfg.bytes = Number(entry.bytes);
  return { ok: true, cfg, error: null };
}

/**
 * 解析登记簿原文（localStorage 里的字符串）。
 * 脏数据不能把整个应用带崩：坏条目逐条丢弃并把原因带出去（UI 据此提示「已忽略 N 条」）。
 * @param {string|Array|object|null} raw
 * @param {string[]} [reserved] 内置键名
 * @returns {{ bodies: object[], errors: string[] }}
 */
export function parseCustomBodies(raw, reserved = []) {
  const errors = [];
  if (raw === null || raw === undefined || raw === '') return { bodies: [], errors };

  let list;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch (err) {
      return { bodies: [], errors: [`登记簿不是合法 JSON：${err.message}`] };
    }
  } else {
    list = raw;
  }
  if (Array.isArray(list)) list = { bodies: list };
  if (list && typeof list === 'object' && Array.isArray(list.bodies)) list = list.bodies;
  else if (list && typeof list === 'object' && list.key) list = [list];
  else return { bodies: [], errors: ['登记簿结构不认识（要数组或 { bodies: [...] }）'] };

  const bodies = [];
  const seen = new Set();
  for (const item of list) {
    const { ok, cfg, error } = normalizeCustomBody(item, reserved);
    if (!ok) {
      errors.push(error);
      continue;
    }
    if (seen.has(cfg.key)) continue;   // 同键后到的丢掉：一份登记簿不该有两条同键
    seen.add(cfg.key);
    bodies.push(cfg);
    if (bodies.length >= MAX_CUSTOM_BODIES) {
      errors.push(`登记簿超过 ${MAX_CUSTOM_BODIES} 条上限，后面的已忽略`);
      break;
    }
  }
  return { bodies, errors };
}

/** 序列化登记簿（写 localStorage 的唯一出口） */
export function serializeCustomBodies(list) {
  const bodies = Array.isArray(list) ? list.slice(0, MAX_CUSTOM_BODIES) : [];
  return JSON.stringify({ version: 1, bodies });
}

/** 取可用存储：显式传入 > localStorage；都没有返回 null（Node / 隐私模式） */
export function resolveStorage(explicit = null) {
  if (explicit) return explicit;
  try {
    const ls = globalThis.localStorage;
    return ls && typeof ls.getItem === 'function' ? ls : null;
  } catch {
    return null;
  }
}

/**
 * 读登记簿。
 * @param {Storage|object|null} [storage] 注入存储（Node 测试用假实现）
 * @param {string[]} [reserved] 内置键名
 * @returns {{ bodies: object[], errors: string[], stored: boolean }}
 */
export function readCustomBodies(storage = null, reserved = []) {
  const store = resolveStorage(storage);
  if (!store) {
    return { bodies: [], errors: ['当前环境没有可用的 localStorage（隐私模式 / Node）'], stored: false };
  }
  let raw = null;
  try {
    raw = store.getItem(CUSTOM_BODIES_KEY);
  } catch (err) {
    return { bodies: [], errors: [`登记簿读取失败：${err?.message ?? err}`], stored: false };
  }
  const { bodies, errors } = parseCustomBodies(raw, reserved);
  /* stored = 「存储可用且读侧没坏」（不是「登记簿里有东西」）：
     首次使用时登记簿为空是**正常状态**，不该被当成一次失败。 */
  return { bodies, errors, stored: true };
}

/**
 * 写登记簿。
 * @returns {{ ok: boolean, error: string|null, count: number }}
 */
export function writeCustomBodies(list, storage = null) {
  const store = resolveStorage(storage);
  if (!store) return { ok: false, error: '当前环境没有可用的 localStorage', count: 0 };
  try {
    store.setItem(CUSTOM_BODIES_KEY, serializeCustomBodies(list));
    return { ok: true, error: null, count: Array.isArray(list) ? list.length : 0 };
  } catch (err) {
    return { ok: false, error: `登记簿写入失败（配额？）：${err?.message ?? err}`, count: 0 };
  }
}

/**
 * 加一条（导入成功后调用）。同键 = 覆盖（重导同一张照片就是覆盖自己）。
 * @param {object} entry 原始条目（importBodyGlb 出的配置即合法输入）
 * @param {object} [opts] { storage, reserved }
 * @returns {{ ok: boolean, key: string|null, cfg: object|null, bodies: object[],
 *            error: string|null, stored: boolean }}
 */
export function addCustomBody(entry, { storage = null, reserved = [] } = {}) {
  const { ok, cfg, error } = normalizeCustomBody(entry, reserved);
  if (!ok) return { ok: false, key: null, cfg: null, bodies: [], error, stored: false };

  const current = readCustomBodies(storage, reserved);
  const bodies = current.bodies.filter((b) => b.key !== cfg.key);
  if (bodies.length >= MAX_CUSTOM_BODIES) {
    return {
      ok: false, key: cfg.key, cfg: null, bodies: current.bodies,
      error: `登记簿已满 ${MAX_CUSTOM_BODIES} 条`, stored: false,
    };
  }
  bodies.push(cfg);
  const write = writeCustomBodies(bodies, storage);
  return {
    ok: write.ok,
    key: cfg.key,
    cfg: write.ok ? cfg : null,
    bodies: write.ok ? bodies : current.bodies,
    error: write.ok ? null : write.error,
    stored: write.ok,
  };
}

/**
 * 删一条（按 key）。内置键一律拒绝。
 * @returns {{ ok: boolean, removed: boolean, bodies: object[], error: string|null }}
 */
export function removeCustomBody(key, { storage = null, reserved = [] } = {}) {
  const { key: k, error } = validateBodyKey(key);
  if (error) return { ok: false, removed: false, bodies: [], error };
  if (reserved.includes(k)) {
    return { ok: false, removed: false, bodies: [], error: `「${k}」是内置素体，不在网页导入的登记簿里` };
  }
  const current = readCustomBodies(storage, reserved);
  const bodies = current.bodies.filter((b) => b.key !== k);
  const removed = bodies.length !== current.bodies.length;
  if (!removed) return { ok: true, removed: false, bodies: current.bodies, error: `登记簿里没有「${k}」` };
  const write = writeCustomBodies(bodies, storage);
  return {
    ok: write.ok,
    removed: write.ok,
    bodies: write.ok ? bodies : current.bodies,
    error: write.ok ? null : write.error,
  };
}

/** 清空登记簿（内置条目不受影响 —— 它们从来不在这里） */
export function clearCustomBodies({ storage = null } = {}) {
  const store = resolveStorage(storage);
  if (!store) return { ok: false, error: '当前环境没有可用的 localStorage' };
  try {
    store.removeItem(CUSTOM_BODIES_KEY);
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: `登记簿清空失败：${err?.message ?? err}` };
  }
}

/**
 * 注册表合并：**内置条目权威**。
 * 同键的自定义条目直接丢掉（shadowed），不覆盖内置的 label / url / 机位 / hideMeshes。
 * @param {Record<string, object>} builtins 内置 CHARACTERS
 * @param {object[]} custom 登记簿条目
 * @returns {{ registry: Record<string, object>, keys: string[], added: string[], shadowed: string[] }}
 */
export function mergeCharacterRegistry(builtins = {}, custom = []) {
  const registry = { ...builtins };
  const keys = Object.keys(builtins);
  const added = [];
  const shadowed = [];
  for (const item of custom) {
    const { ok, cfg } = normalizeCustomBody(item, keys);
    if (!ok) continue;
    if (registry[cfg.key]) {
      shadowed.push(cfg.key);
      continue;
    }
    registry[cfg.key] = cfg;
    keys.push(cfg.key);
    added.push(cfg.key);
  }
  return { registry, keys, added, shadowed };
}

/**
 * 下拉框条目（顺序 = 内置在前、自定义在后，与 keys 同序）。
 * @param {Record<string, object>} registry
 * @param {string[]} keys
 * @param {string[]} builtinKeys 内置键名（条目标记 custom 用）
 */
export function registryOptions(registry, keys, builtinKeys = []) {
  return keys.map((key) => ({
    key,
    label: registry[key]?.label ?? key,
    custom: !builtinKeys.includes(key),
  }));
}


