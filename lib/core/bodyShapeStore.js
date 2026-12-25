/**
 * 身材形变的本机持久化（localStorage：素体 key → 形变参数表）。
 *
 * 为什么不塞进自定义素体登记簿（characterStore）：内置素体（ybot / soldier / man …）不在
 * 那个登记簿里，而「这具身体被我捏成了细腰宽髋」对内置素体同样成立；且登记簿的一条
 * 代表一份本机 GLB 产物，形变只是同一份 GLB 上的一份**用户偏好**，两者生命周期不同
 * （删登记不该悄悄丢掉用户捏的身材，重载身材也不该动登记簿）。
 *
 * 三条硬约定（与 characterStore 同一思路）：
 *  1. **进出都要过 normalizeMorph**：localStorage 是可以被手改的，脏值（字符串 / NaN / 越界）
 *     不许直接喂给形变 —— 那会形变出畸形网格。越界夹到边界并记原因，认不出的键丢掉并记原因。
 *  2. **恒等不存**：全部参数缺省或等于 1 = 绑定姿态原样，存它等于白占配额，还会让
 *     「重置之后刷新页面又变回来」这类怪事说不清。setShape 收到恒等就删条目。
 *  3. **存储可注入**：Node 测试与浏览器共用同一份判定，隐私模式（没有 localStorage）
 *     只降级不报错 —— 身材没存住是体验问题，不该把编辑器炸掉。
 */
import { isIdentityMorph, normalizeMorph } from './bodyMorph.js';
import { resolveStorage } from './characterStore.js';

/** localStorage 键：整份身材形变表 */
export const BODY_SHAPE_KEY = 'poseDemo.bodyShape';
/** 素体键名规则：内置 key（ybot / man）与自定义 key（body-xxx）都要认 */
export const SHAPE_KEY_RE = /^[A-Za-z0-9_-]{1,60}$/;
/** 条目上限：一个素体 key 一条，场上素体不可能上百 */
export const MAX_SHAPE_ENTRIES = 64;

/** 键名合法吗（不做「顺手修」：脏键直接拒） */
export function validateShapeKey(key) {
  const k = String(key ?? '');
  if (!k) return { key: null, error: '缺少素体键名' };
  if (!SHAPE_KEY_RE.test(k)) return { key: null, error: `素体键名「${k}」不合法` };
  return { key: k, error: null };
}

/**
 * 解析表原文（localStorage 字符串 / 对象都行）。
 * 坏条目逐条丢并把原因带出去，绝不整表作废。
 * @param {string|object|null} raw
 * @returns {{ shapes: Record<string, object>, errors: string[] }}
 */
export function parseShapes(raw) {
  const errors = [];
  if (raw === null || raw === undefined || raw === '') return { shapes: {}, errors };

  let table = raw;
  if (typeof raw === 'string') {
    try {
      table = JSON.parse(raw);
    } catch (err) {
      return { shapes: {}, errors: [`身材表不是合法 JSON：${err.message}`] };
    }
  }
  if (table && typeof table === 'object' && table.shapes && typeof table.shapes === 'object') {
    table = table.shapes;
  }
  if (!table || typeof table !== 'object' || Array.isArray(table)) {
    return { shapes: {}, errors: ['身材表结构不认识（要对象或 { shapes: {...} }）'] };
  }

  const shapes = {};
  let n = 0;
  for (const [key, value] of Object.entries(table)) {
    const { key: k, error: keyErr } = validateShapeKey(key);
    if (keyErr) {
      errors.push(keyErr);
      continue;
    }
    const { morph, notes } = normalizeMorph(value);
    for (const note of notes) errors.push(`「${k}」：${note}`);
    if (isIdentityMorph(morph)) continue;   // 恒等 = 没形变，不值得占一条
    shapes[k] = morph;
    n += 1;
    if (n >= MAX_SHAPE_ENTRIES) {
      errors.push(`身材表超过 ${MAX_SHAPE_ENTRIES} 条上限，后面的已忽略`);
      break;
    }
  }
  return { shapes, errors };
}

/** 序列化（写 localStorage 的唯一出口） */
export function serializeShapes(shapes) {
  return JSON.stringify({ version: 1, shapes: shapes ?? {} });
}

/**
 * 读全表。
 * @param {Storage|object|null} [storage] 注入存储（Node 测试用假实现）
 * @returns {{ shapes: Record<string, object>, errors: string[], stored: boolean }}
 */
export function readShapes(storage = null) {
  const store = resolveStorage(storage);
  if (!store) return { shapes: {}, errors: ['当前环境没有可用的 localStorage（隐私模式 / Node）'], stored: false };
  let raw = null;
  try {
    raw = store.getItem(BODY_SHAPE_KEY);
  } catch (err) {
    return { shapes: {}, errors: [`身材表读取失败：${err?.message ?? err}`], stored: false };
  }
  const { shapes, errors } = parseShapes(raw);
  return { shapes, errors, stored: true };
}

/** 读表原文（读侧的异常一律吞成 null：读不到 = 没存过，不该炸调用方） */
function readRaw(store) {
  try {
    return store.getItem(BODY_SHAPE_KEY);
  } catch {
    return null;
  }
}

/**
 * 某个素体存着的身材（未存 / 存的是恒等 → 空参数）。
 * stored = **这个素体**本机存着非恒等身材（存储可用但没有它 = false：UI 要的就是这个口径，
 * 「刷新页面身材回来了吗」问的是条目，不是「localStorage 在不在」）。
 * notes 只带两头的：这个键自己被夹到边界的原因 + 整份表读不出来的环境原因；
 * 别的素体被手改坏过的报错不该混进来（与本次读取无关）。
 * @returns {{ morph: object, notes: string[], stored: boolean }}
 */
export function getShape(key, storage = null) {
  const { key: k, error } = validateShapeKey(key);
  if (error) return { morph: {}, notes: [error], stored: false };
  const { shapes, errors, stored } = readShapes(storage);
  if (!stored) {
    return { morph: {}, notes: errors.length ? errors : ['当前环境没有可用的 localStorage'], stored: false };
  }
  const mine = errors.filter((e) => e.includes(`「${k}」`));
  return {
    morph: shapes[k] ?? {},
    notes: mine,
    stored: Object.prototype.hasOwnProperty.call(shapes, k),
  };
}


/**
 * 写一个素体的身材。恒等 = 删条目（「重置」就该回到什么都不存）。
 * @returns {{ ok: boolean, error: string|null, stored: boolean, removed: boolean, morph: object }}
 */
export function setShape(key, morphIn, storage = null) {
  const { key: k, error: keyErr } = validateShapeKey(key);
  if (keyErr) return { ok: false, error: keyErr, stored: false, removed: false, morph: {} };

  const { morph, notes } = normalizeMorph(morphIn);
  const store = resolveStorage(storage);
  if (!store) {
    return {
      ok: false,
      error: '当前环境没有可用的 localStorage（身材只在本帧有效）',
      stored: false,
      removed: false,
      morph,
    };
  }
  const { shapes, errors } = parseShapes(readRaw(store));
  const next = { ...shapes };
  let removed = false;
  if (isIdentityMorph(morph)) {
    delete next[k];
    removed = true;
  } else {
    if (!next[k] && Object.keys(next).length >= MAX_SHAPE_ENTRIES) {
      return { ok: false, error: `身材表已满 ${MAX_SHAPE_ENTRIES} 条`, stored: false, removed: false, morph };
    }
    next[k] = morph;
  }
  /* 只写干净的那批：别的 key 被手改坏过（读侧已报原因）不该跟着一起被写回 */
  try {
    store.setItem(BODY_SHAPE_KEY, serializeShapes(next));
  } catch (err) {
    return {
      ok: false,
      error: `身材表写入失败（配额？）：${err?.message ?? err}`,
      stored: false,
      removed,
      morph,
    };
  }
  const reasons = [...notes, ...errors.filter((e) => !e.includes('超过'))];
  return {
    ok: reasons.length === 0,
    error: reasons.length ? reasons.join('；') : null,
    stored: true,
    removed,
    morph,
  };
}

/** 删一个素体的身材（没存过也算成功，幂等） */
export function removeShape(key, storage = null) {
  const { key: k, error } = validateShapeKey(key);
  if (error) return { ok: false, error, removed: false };
  const store = resolveStorage(storage);
  if (!store) return { ok: false, error: '当前环境没有可用的 localStorage', removed: false };
  const { shapes } = parseShapes(readRaw(store));
  const removed = Object.prototype.hasOwnProperty.call(shapes, k);
  delete shapes[k];
  try {
    store.setItem(BODY_SHAPE_KEY, serializeShapes(shapes));
  } catch (err) {
    return { ok: false, error: `身材表写入失败：${err?.message ?? err}`, removed: false };
  }
  return { ok: true, error: null, removed };
}

/** 清空全表（内置与自定义一视同仁 —— 它们都只是本机偏好） */
export function clearShapes(storage = null) {
  const store = resolveStorage(storage);
  if (!store) return { ok: false, error: '当前环境没有可用的 localStorage' };
  try {
    store.removeItem(BODY_SHAPE_KEY);
    return { ok: true, error: null };
  } catch (err) {
    return { ok: false, error: `身材表清空失败：${err?.message ?? err}` };
  }
}

