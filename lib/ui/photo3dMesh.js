/**
 * 照片 → 3D **网格**客户端（HMR2.0 → GLB 通路的浏览器侧，纯状态层，不碰 DOM）。
 *
 * 与 src/ui/photo3d.js（照片 → BODY_25 骨架）并列：这条路产出的是 **GLB**，
 * 由 src/ui/meshViewer.js 用 GLTFLoader 贴进场景，半透明叠在当前素体上——
 * 用来直观对比 HMR2.0 与 MediaPipe 的效果。
 *
 * 三条硬约定：
 *  1. 应答体必须带 `service === 'pose3d-mesh'`：构建产物里 SPA 兜底服务器对任意路径都回
 *     200 的 index.html，只判状态码会把 HTML 当 GLB。
 *  2. **GLB 先校验再交给 three**：base64 解出来必须是 `glTF` 魔数 + 头部声明长度自洽；
 *     不合格直接报错（GLTFLoader 对半截二进制只会吐一句看不懂的 parse 错误）。
 *  3. 引擎可用性以 probe 为准：HMR2 缺 SMPL 模型 / 权重时按钮禁用并把「缺什么、怎么补」
 *     原样写进 title —— 绝不静默失效（同 photo3d.js 的做法）。
 */

/** 端点前缀（与 scripts/lib/photo3dMesh.mjs 的 PHOTO3D_MESH_API 同值） */
export const PHOTO3D_MESH_API = '/__pose3d';
/** 网格应答标识（与 scripts/lib/photo3dMesh.mjs 的 PHOTO3D_MESH_SERVICE 同值） */
export const PHOTO3D_MESH_SERVICE = 'pose3d-mesh';
/** 引擎 id（`hmr2-joints` = 只要 HMR2 关节、直接摆骨架，不显示网格） */
export const MESH_ENGINES = ['capsule', 'hmr2', 'hmr2-joints'];
/** 引擎默认值：capsule 零额外依赖，装好就能跑 */
export const MESH_ENGINE_DEFAULT = 'capsule';
/** 引擎下拉文案 */
export const MESH_ENGINE_LABELS = {
  capsule: '网格·关节胶囊（MediaPipe）',
  hmr2: '网格·HMR2.0（SMPL）',
  'hmr2-joints': '骨架·HMR2 关节',
};
/** 引擎说明（title / toast 用） */
export const MESH_ENGINE_HINTS = {
  capsule: 'MediaPipe 三维关节 → 逐骨胶囊体 → GLB：零额外依赖，用来验证网格通路、目测关节准不准',
  hmr2: 'HMR2.0（4D-Humans）→ SMPL 网格（6890 顶点）→ GLB：需要本机自备 SMPL 模型与权重，探针会逐项报缺什么',
  'hmr2-joints': 'HMR2.0 的 SMPL 24 关节（含锁骨/手/脚）直接驱动当前 Mixamo 骨架，不经过 BODY_25 的 25 点',
};
/** 探测条目归属：两条 HMR2 前端档共用同一个 Python 引擎的可用性 */
const PROBE_ID_OF = { capsule: 'capsule', hmr2: 'hmr2', 'hmr2-joints': 'hmr2' };
/** 构建产物 / 无中间件时的统一说明：告诉用户「什么还能用」 */
export const PHOTO3D_MESH_OFFLINE_HINT =
  '照片 → 3D 网格需要本机估点服务（只在 npm run dev / preview 挂载）：构建产物里没有 /__pose3d/mesh 端点；骨架通路与预设不受影响';

/** 单张图上限（与骨架通路同档；再大请走 CLI） */
const MAX_BYTES = 16 * 1024 * 1024;

/** 出框被丢掉的原因 → 中文说法（scripts/hmr2glb.py 的 meta.phantoms[].reason） */
const PHANTOM_REASON_LABELS = {
  'same-person': '同一个人被框两次',
  'no-skeleton': '框里没有骨架',
  'no-torso': '躯干/脖子太短',
  'no-landmark': '框里检不出骨架',
  'half-box': '同一个人被切出的半截框',
  'strip': '细长条（雾带 / 地面反光）',
  'same-skeleton': '同一副骨架被框两次',
};

/**
 * 出图结果的可信度提示（toast 尾巴）：半身人数 + 被剔除的假人框。
 *
 * 「灰白渲染图多出一个人」是这条通路最难查的错：EfficientDet 认「像素块像不像人」，
 * 底部雾带、地面反光、分块切出来的半截身子都能拿到 person 框。scripts/hmr2glb.py 用整图
 * 骨架对号入座把它们丢掉，丢掉几个、为什么丢在 meta.phantomDropped / meta.phantoms 里。
 * 用户看到「1 人」时必须知道「本来检出了 2 个框，其中一个是假的」，不然只会以为程序漏人。
 * phantomAll（所有框都被判假、退回面积最大的那个）单独说 —— 那是验真失败，姿态本身不可信。
 *
 * @param {object} meta 出图结果的 meta（缺字段一律当 0 / 无）
 * @param {{ noun?: string }} opts noun = 不可信的东西（关节通路说「姿态」，网格通路说「网格」）
 * @returns {string} 形如 '（剔除了 1 个假人框：同一个人被框两次）'；无异常时 ''
 */
export function meshMetaNote(meta, { noun = '姿态' } = {}) {
  const m = meta ?? {};
  const notes = [];
  const partial = Number(m.partialPersons) || 0;
  if (partial > 0) notes.push(`${partial} 人可能只拍到半身/被遮挡，那副${noun}不可信`);

  /* 要了 4 个人只出 2 个 = 照片里真只有 2 个框。不写这句，用户会以为「程序漏人」 */
  const wanted = Number(m.personsWanted) || 0;
  const got = Number(m.persons) || 0;
  if (wanted > 1 && got > 0 && got < wanted && !m.phantomAll) {
    notes.push(`照片里只找到 ${got} 个人（要了 ${wanted} 个）`);
  }

  const phantoms = Array.isArray(m.phantoms) ? m.phantoms : [];
  const dropped = Number(m.phantomDropped) || phantoms.length;
  if (dropped > 0) {
    const reasons = [...new Set(phantoms.map((p) => PHANTOM_REASON_LABELS[p?.reason]).filter(Boolean))];
    notes.push(`剔除了 ${dropped} 个假人框${reasons.length ? `：${reasons.join('、')}` : ''}`);
  }
  if (m.phantomAll) notes.push(`所有检测框都没验出完整躯干，只能取最大的那个，${noun}可能不可信`);
  return notes.length ? `（${notes.join('；')}）` : '';
}

/** 归一化引擎 id：认不出的一律回默认（脏 localStorage / 旧客户端） */
export function normalizeEngine(engine) {
  return MESH_ENGINES.includes(engine) ? engine : MESH_ENGINE_DEFAULT;
}

/** 取几个人：与服务端 MAX_PERSONS 同上限，默认要全部（双人照片只出一个人是实测投诉点） */
export const MESH_PERSONS_MAX = 4;
export const MESH_PERSONS_DEFAULT = 4;

/** persons 归一化：脏值 / 越界一律回默认（与 scripts/lib 的 clamp 同规则） */
export function normalizeMeshPersons(value) {
  const n = Math.round(Number(value));
  if (!Number.isFinite(n) || n < 1) return MESH_PERSONS_DEFAULT;
  return Math.min(MESH_PERSONS_MAX, n);
}

/**
 * 耗时/来源说明（toast 尾巴）：让用户知道这几秒花在哪、这次是不是白跑。
 *
 * 常驻 worker + GPU 之后，第二次导入是 0.1s 级 —— 不说清「缓存复用 / 模型常驻」，
 * 用户会以为每次都一样慢，从而重复点同一张图。
 * @param {object} meta 出图结果的 meta
 * @returns {string} 形如 '（模型常驻 · 出框 154ms · 前向 30ms · GPU）'；无信息时 ''
 */
export function meshTimingNote(meta) {
  const m = meta ?? {};
  const parts = [];
  if (m.cached === true) return '（缓存复用：同一张图 + 同一组参数，0 秒出结果）';
  const load = Number(m.modelLoadMs) || 0;
  if (load > 200) parts.push(`载入模型 ${(load / 1000).toFixed(1)}s`);
  else if (m.modelWarm) parts.push('模型常驻');
  const det = Number(m.detectMs) || 0;
  if (det > 0) parts.push(`出框 ${det}ms`);
  const fwd = Number(m.forwardMs) || Number(m.inferenceMs) || 0;
  if (fwd > 0) parts.push(fwd >= 1000 ? `前向 ${(fwd / 1000).toFixed(1)}s` : `前向 ${fwd}ms`);
  if (parts.length && m.device) parts.push(m.device === 'cuda' ? (m.amp ? 'GPU·bf16' : 'GPU') : 'CPU');
  if (Number(m.workerMs) > 0) parts.push(`worker ${m.workerMs}ms`);
  return parts.length ? `（${parts.join(' · ')}）` : '';
}

/**
 * GLB 结构校验（与 scripts/lib/photo3dMesh.mjs 的 glbError 同规则）。
 * @param {ArrayBuffer|Uint8Array} buf
 * @returns {string|null} 错误描述；null = 通过
 */
export function glbError(buf) {
  const view = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (view.length < 12) return `GLB 只有 ${view.length} 字节，连文件头都不够`;
  const magic = String.fromCharCode(view[0], view[1], view[2], view[3]);
  if (magic !== 'glTF') return `不是 GLB（magic=${JSON.stringify(magic)}）`;
  const dv = new DataView(view.buffer, view.byteOffset, view.byteLength);
  const version = dv.getUint32(4, true);
  if (version !== 2) return `GLB 版本 ${version}，只认 glTF 2.0`;
  const declared = dv.getUint32(8, true);
  if (declared !== view.length) return `GLB 头部声明 ${declared} 字节，实际 ${view.length} 字节（被截断？）`;
  return null;
}

/** base64 → Uint8Array（浏览器 atob；逐字节写，避免一次 spread 撑爆调用栈） */
export function base64ToBytes(b64) {
  const clean = String(b64 || '').replace(/^data:[^;]+;base64,/, '');
  const bin = atob(clean);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

const readFileAsDataURL = (file) =>
  new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error(`读取照片失败（${fr.error?.name ?? '未知原因'}）`));
    fr.readAsDataURL(file);
  });

/** 访问网格端点：状态码 + 应答体双重判定（见文件头约定 1） */
async function apiRequest(path, body) {
  let res;
  try {
    res = await fetch(PHOTO3D_MESH_API + path, body
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : { cache: 'no-store' });
  } catch (err) {
    return { ok: false, data: null, unavailable: true, error: `连不上网格服务：${err.message}` };
  }
  const data = await res
    .text()
    .then((t) => {
      try {
        return JSON.parse(t);
      } catch {
        return null;
      }
    })
    .catch(() => null);
  if (!data || data.service !== PHOTO3D_MESH_SERVICE) {
    return {
      ok: false,
      data: null,
      unavailable: true,
      error: res.ok ? '应答方不是网格服务（构建产物 / 静态服务器不带 /__pose3d/mesh 端点）' : `网格服务 HTTP ${res.status}`,
    };
  }
  if (!res.ok || data.ok === false) {
    return { ok: false, data, unavailable: false, error: data.error || `网格服务 HTTP ${res.status}` };
  }
  return { ok: true, data, unavailable: false, error: null };
}

/**
 * 建一个网格估点客户端。
 * @param {object} [o]
 * @param {(msg:string)=>void} [o.toast] 过程提示（不可用原因、耗时）
 * @param {string} [o.engine]            默认引擎（capsule | hmr2）
 */
export function createPhoto3DMesh({ toast = () => {}, engine = MESH_ENGINE_DEFAULT } = {}) {
  let currentEngine = normalizeEngine(engine);
  /** 最近一次探测结果（UI 靠它决定按钮可用性 / 标题） */
  let availability = null;
  /** 最近一次成功的网格：{ engine, label, name, bytes, glb: Uint8Array, meta, estimatedAt } */
  let last = null;

  /** 本引擎的探测条目（`hmr2-joints` 共用 hmr2 的探测结果） */
  function engineState(id = currentEngine) {
    const list = Array.isArray(availability?.engines) ? availability.engines : [];
    return list.find((e) => e.id === (PROBE_ID_OF[id] ?? id)) ?? null;
  }

  /** 把探测结果里「当前引擎」那一档折算成 UI 需要的 ok / hint */
  function syncEngineState(engines) {
    const mine = engines.find((e) => e.id === (PROBE_ID_OF[currentEngine] ?? currentEngine)) ?? null;
    availability = {
      ...availability,
      engines,
      engine: currentEngine,
      engineOk: !!mine?.ok,
      hint: mine?.ok ? null : (mine?.hint ?? `引擎 ${currentEngine} 不可用`),
    };
    return availability;
  }

  /**
   * 探测网格服务 + 两条引擎的可用性。
   * @param {object} [o] { fresh }  fresh = 绕过中间件缓存（刚装完 SMPL / 权重）
   * @returns {Promise<object>} availability
   */
  async function probe({ fresh = false } = {}) {
    const out = await apiRequest(`/mesh/ping${fresh ? '?fresh=1' : ''}`);
    if (!out.ok) {
      availability = {
        ok: false,
        local: false,
        engines: [],
        engine: currentEngine,
        engineOk: false,
        reason: out.error,
        hint: PHOTO3D_MESH_OFFLINE_HINT,
      };
      return availability;
    }
    const data = out.data ?? {};
    availability = {
      ok: true,
      local: true,
      engines: [],
      engine: currentEngine,
      engineOk: false,
      reason: null,
      hint: null,
      smpl: data.smpl ?? null,
      checkpoint: data.checkpoint ?? null,
    };
    return syncEngineState(Array.isArray(data.engines) ? data.engines : []);
  }

  /**
   * 估一张照片 → GLB。
   * @param {File} file
   * @param {object} [opts] { engine, download }
   * @returns {Promise<{ ok: boolean, engine?: string, glb?: Uint8Array, label?: string,
   *                     meta?: object, bytes?: number, error?: string, unavailable?: boolean }>}
   */
  async function estimate(file, opts = {}) {
    if (!file) return { ok: false, error: '没有选中照片' };
    if (file.type && !file.type.startsWith('image/')) {
      return { ok: false, error: `不是图片文件：${file.type || file.name}` };
    }
    if (file.size > MAX_BYTES) {
      return { ok: false, error: `照片 ${(file.size / 1048576).toFixed(1)}MB 超过 ${MAX_BYTES / 1048576}MB 上限，请先压缩` };
    }
    if (availability && !availability.local) {
      return { ok: false, unavailable: true, error: availability.reason ?? PHOTO3D_MESH_OFFLINE_HINT };
    }
    const engineId = normalizeEngine(opts.engine ?? currentEngine);
    const state = engineState(engineId);
    if (state && !state.ok) {
      return { ok: false, error: `引擎「${MESH_ENGINE_LABELS[engineId]}」还缺：${state.hint}` };
    }

    let dataUrl;
    try {
      dataUrl = await readFileAsDataURL(file);
    } catch (err) {
      return { ok: false, error: err.message };
    }

    toast(`网格估点中（${MESH_ENGINE_LABELS[engineId]}）…`
      + (engineId === 'hmr2'
        /* 常驻 worker 起好后第二次是 0.1s 级；只有冷启动 / worker 挂了才要等模型加载 */
        ? ' 首次要加载模型（有显卡约 5~9s，dev 服务会自动预热，之后就 0.1s 级）'
        : ''));
    const out = await apiRequest('/mesh/estimate', {
      name: file.name,
      mime: file.type || null,
      dataUrl,
      engine: engineId,
      /* 多人：网格档默认要全部人（服务端 HMR2 逐个 bbox 推理，上限 4） */
      persons: normalizeMeshPersons(opts.persons),
      download: opts.download === true,
    });
    if (!out.ok) {
      if (out.unavailable) {
        availability = { ...availability, ok: false, local: false, reason: out.error, hint: PHOTO3D_MESH_OFFLINE_HINT };
      }
      return { ok: false, unavailable: out.unavailable, error: out.error };
    }

    const data = out.data ?? {};
    let glb;
    try {
      glb = base64ToBytes(data.glbBase64);
    } catch (err) {
      return { ok: false, error: `GLB 解码失败：${err.message}` };
    }
    const err = glbError(glb);
    if (err) return { ok: false, error: `网格产物异常：${err}` };

    last = {
      engine: normalizeEngine(data.engine ?? engineId),
      label: data.label || file.name,
      name: file.name,
      bytes: glb.length,
      glb,
      meta: data.meta ?? {},
      /* HMR2 顺带回传的关节：`joints24` 给「直接驱动骨架」用（SMPL 原生 24），
         `joints3d` 是 BODY_25 序 25×4（兼容旧 OpenPose 通路） */
      joints24: Array.isArray(data.meta?.joints24) ? data.meta.joints24 : null,
      joints3d: Array.isArray(data.meta?.joints3d) ? data.meta.joints3d : null,
      estimatedAt: new Date().toISOString(),
    };
    return { ok: true, ...last };
  }

  return {
    probe,
    estimate,
    engineState,
    get availability() {
      return availability;
    },
    get last() {
      return last;
    },
    get engine() {
      return currentEngine;
    },
    /** 切换引擎：同步刷新当前引擎的可用性（下拉 onChange 调它） */
    setEngine(id) {
      currentEngine = normalizeEngine(id);
      if (availability) syncEngineState(availability.engines ?? []);
      return currentEngine;
    },
    clearLast() {
      last = null;
    },
  };
}
