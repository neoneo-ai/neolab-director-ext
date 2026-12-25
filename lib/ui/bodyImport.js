/**
 * 照片 → **可摆姿势素体**的浏览器侧（客户端 + 面板）。
 *
 * 通路：选照片 → dataURL → POST `/__pose3d/body/import`（vite dev/preview 中间件，见
 * vite.config.js 的 pose3dPlugin → scripts/lib/bodyRig.mjs → scripts/smplRigGlb.py）
 * → 本机产物 public/models/<key>.glb（.gitignore 里）+ 闸门通过后的登记配置
 * → 写进 localStorage 注册表（src/core/characterStore.js）→ 素体下拉多一项。
 *
 * 四条硬约定：
 *  1. **应答体必须带 `service === 'pose3d-body'`**：构建产物里 SPA 兜底服务器对任意路径都回
 *     200 的 index.html，只判状态码会把 HTML 当导入成功（同 src/ui/photo3dMesh.js 的约定）。
 *     探测不通 → 按钮禁用 + 说明原因，绝不发导入请求。
 *  2. **闸门在服务端，不在前端**：`scripts/importBodyGlb.mjs` 没过就不落盘、不返回配置。
 *     前端只做「把 problems 第一条说清楚」，不做第二套判定（判定分叉 = 迟早不一致）。
 *  3. **键名与 URL 不由前端决定语义**：键名必须形如 `body...`（与内置 key 分层、与
 *     .gitignore 的 `public/models/body*` 对齐），URL 由键名算出。内置键名一律拒收。
 *  4. **产物与条目都不入库**：GLB 在 .gitignore 里、条目在 localStorage 里。
 *     授权台账（public/models/ATTRIBUTION.md）由人手工登记 —— 工具不代写授权文件。
 */
import {
  MAX_CUSTOM_BODIES,
  addCustomBody,
  bodyUrl,
  normalizeCustomBody,
  readCustomBodies,
  removeCustomBody,
  sanitizeBodyKey,
} from '../core/characterStore.js';
/* 体型预设（内置 + 用户存）：面板只负责把预设填进滑杆，生成仍走同一条端点 */
import {
  BODY_PRESET_PARAMS,
  addUserBodyPreset,
  allBodyPresets,
  removeUserBodyPreset,
} from '../core/bodyShapePresets.js';


/** 端点前缀（与 scripts/lib/bodyRig.mjs 的 BODY_RIG_API 同值） */
export const BODY_RIG_API = '/__pose3d';
/** 应答标识（与 scripts/lib/bodyRig.mjs 的 BODY_RIG_SERVICE 同值） */
export const BODY_RIG_SERVICE = 'pose3d-body';
/** 键名规则（与 src/core/characterStore.js 的 BODY_KEY_RE 同值） */
export const BODY_KEY_RE = /^body[A-Za-z0-9_-]{1,40}$/;
/** 照片方向的持久化键（与骨架通路同一个语义：front / selfie / back） */
export const BODY_IMPORT_VIEW_KEY = 'poseDemo.bodyImportView';
/** 单张图上限（与照片估点同档；再大请走 CLI） */
export const MAX_BYTES = 16 * 1024 * 1024;
/** 构建产物 / 静态服务器 / 缺环境时的统一说明：告诉用户「什么还能用」 */
export const BODY_IMPORT_OFFLINE_HINT =
  '照片 → 素体需要本机 dev 服务（npm run dev + Python + torch + SMPL 模型 + HMR2 权重）：'
  + '构建产物与静态服务器不带 /__pose3d/body 端点；素体下拉里的已登记条目、预设与姿势不受影响';

/** 照片方向 → 说法（与骨架通路同源，导出的素体与照片朝向对齐） */
export const BODY_IMPORT_VIEWS = ['front', 'selfie', 'back'];
export const BODY_IMPORT_VIEW_LABELS = {
  front: '正面照',
  selfie: '自拍·镜像',
  back: '背面照',
};
export const BODY_IMPORT_VIEW_HINTS = {
  front: '人物正面朝镜头（普通照片）：SMPL 规范 T-Pose 的朝向按正面算',
  selfie: '前置摄像头自拍 / 镜像照：出框与朝向按镜像照算',
  back: '人物背对镜头：出框与朝向按背影照算',
};

/** 照片方向归一化：认不出的回 front（脏 localStorage / 脏 DOM） */
export function normalizeBodyViewKey(view) {
  return BODY_IMPORT_VIEWS.includes(view) ? view : 'front';
}

/**
 * 由文件名算默认键名：`kick.png` → `body-kick`（自动补 body 前缀 + 非法字符换 `-`）。
 * @param {string} name
 * @returns {string|null} 非法（全符号 / 超长截不成）返回 null
 */
export function keyFromFileName(name) {
  return sanitizeBodyKey(name);
}

/** 键名 → 建议显示名（去掉 body 前缀与分隔符，`body-1391-th` → `1391 th`） */
export function labelFromKey(key) {
  return String(key ?? '')
    .replace(/^body[-_]*/i, '')
    .replace(/[-_]+/g, ' ')
    .trim();
}

/**
 * 访问素体端点：状态码 + 应答体标识双重判定（见文件头约定 1）。
 * @param {string} path
 * @param {object|null} [body] 有 body = POST JSON
 * @returns {Promise<{ok:boolean, data:object|null, unavailable:boolean, error:string|null}>}
 */
async function apiRequest(path, body) {
  let res;
  try {
    res = await fetch(BODY_RIG_API + path, body
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : { cache: 'no-store' });
  } catch (err) {
    return { ok: false, data: null, unavailable: true, error: `连不上素体导入服务：${err.message}` };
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
  if (!data || data.service !== BODY_RIG_SERVICE) {
    return {
      ok: false,
      data: null,
      unavailable: true,
      error: res.ok
        ? '应答方不是素体导入服务（构建产物 / 静态服务器不带 /__pose3d/body 端点）'
        : `素体导入服务 HTTP ${res.status}`,
    };
  }
  if (!res.ok || data.ok === false) {
    return { ok: false, data, unavailable: false, error: data.error || `素体导入服务 HTTP ${res.status}` };
  }
  return { ok: true, data, unavailable: false, error: null };
}

const readFileAsDataURL = (file) =>
  new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error(`读取照片失败（${fr.error?.name ?? '未知原因'}）`));
    fr.readAsDataURL(file);
  });

/**
 * 建一个「照片 → 素体」导入客户端（纯状态层：不碰 DOM，DOM 接线在 mountBodyImportPanel）。

 *
 * @param {object} [o]
 * @param {(msg:string)=>void} [o.toast] 过程提示（不可用原因、耗时、闸门报的第一条问题）
 * @param {object} [o.storage] 注入 localStorage（测试用假实现）
 * @param {string[]} [o.reserved] 内置键名（拒收同名条目，UI 侧第二道保险）
 * @param {(cfg:object)=>void} [o.onRegistered] 登记成功回调（注册表在 main.js 那边）
 */
export function createBodyImport({ toast = () => {}, storage = null, reserved = [], onRegistered = null } = {}) {
  /** 最近一次探测结果（UI 据此决定按钮可用性与 title） */
  let availability = null;
  /** MPFB 体型生成的探测结果（Blender + 扩展在不在） */
  let mpfbAvailability = null;
  /** 最近一次成功的导入结果（面板展示报告用） */
  let last = null;

  /**
   * 探测 MPFB 体型生成环境（Blender + MPFB 扩展）。
   * @param {object} [o] { fresh }  fresh = 绕过中间件缓存（刚装 Blender / MPFB）
   * @returns {Promise<{ok:boolean, blender:string|null, mpfb:object|null, hint:string|null}>}
   */
  async function probeMpfb({ fresh = false } = {}) {
    const out = await apiRequest(`/body/mpfb/ping${fresh ? '?fresh=1' : ''}`);
    mpfbAvailability = out.ok
      ? (out.data ?? { ok: true })
      : { ok: false, blender: null, mpfb: null, hint: out.unavailable ? '构建产物 / 静态服务不带 MPFB 端点' : out.error };
    return mpfbAvailability;
  }

  /**
   * 用 MPFB 表型滑块造一具素体（Blender 无头 → rebake → 同一道闸门 → 落盘 + 登记）。
   * 成功即写进 localStorage 注册簿（与照片通路同一个 onRegistered 回调）。
   * @param {object} o { params:{gender,age,muscle,weight,proportions}, height, key, label }
   */
  async function generateMpfb({ params = {}, height = null, key = '', label = '' } = {}) {
    if (mpfbAvailability && mpfbAvailability.ok === false) {
      return { ok: false, unavailable: true, error: mpfbAvailability.hint ?? 'MPFB 环境未就绪' };
    }
    const wantKey = String(key || '').trim();
    if (wantKey) {
      const safe = sanitizeBodyKey(wantKey);
      if (!safe) return { ok: false, error: `键名不可用：「${wantKey}」` };
      if (reserved.includes(safe)) return { ok: false, error: `「${safe}」是内置素体的键名，网页导入不得覆盖内置条目` };
    }
    const out = await apiRequest('/body/mpfb', { params, height, key: wantKey || undefined, label: label || undefined });
    if (!out.ok) return { ok: false, unavailable: out.unavailable, error: out.error };
    const data = out.data ?? {};
    const cfg = data.config;
    if (!cfg?.key) return { ok: false, error: 'MPFB 端点没回配置（产物可能没落盘）' };
    const addRes = addCustomBody(cfg, { storage, reserved });
    if (!addRes.ok) {
      return { ok: false, error: `产物已生成（${data.files?.glb ?? cfg.key}），但登记簿写入失败：${addRes.error}` };
    }
    last = {
      key: cfg.key, cfg, url: data.url ?? bodyUrl(cfg.key), report: data.report ?? null,
      axisRows: Array.isArray(data.axisRows) ? data.axisRows : null,
      weightNote: data.weightNote ?? null, meta: data.meta ?? null,
      engine: 'mpfb', importedAt: new Date().toISOString(),
    };
    if (onRegistered) onRegistered(cfg, last);
    return { ok: true, cfg, key: cfg.key, report: last.report, weightNote: last.weightNote, last };
  }

  /** 探测素体生成环境（Python + torch + SMPL + HMR2 权重）。
   * @param {object} [o] { fresh }  fresh = 绕过中间件缓存（刚装完 SMPL / 权重）
   * @returns {Promise<object>} availability
   */
  async function probe({ fresh = false } = {}) {
    const out = await apiRequest(`/body/ping${fresh ? '?fresh=1' : ''}`);
    if (!out.ok) {
      availability = {
        ok: false,
        local: false,
        reason: out.error,
        hint: out.unavailable ? BODY_IMPORT_OFFLINE_HINT : out.error,
        smpl: null,
        checkpoint: null,
      };
      return availability;
    }
    const data = out.data ?? {};
    availability = {
      ok: data.ok === true,
      local: true,
      reason: data.ok ? null : (data.reason ?? '环境未就绪'),
      hint: data.ok ? null : (data.reason ?? '环境未就绪'),
      python: data.python ?? null,
      smpl: data.smpl ?? null,
      checkpoint: data.checkpoint ?? null,
      engines: Array.isArray(data.engines) ? data.engines : [],
      probedAt: data.probedAt ?? null,
    };
    return availability;
  }

  /**
   * 一次导入：照片 → 本机产物 → 闸门 → 登记配置 → 写进注册表。
   * @param {File|{name:string,type?:string,size?:number,dataUrl?:string}} file
   * @param {object} [opts] { key, label, view }
   * @returns {Promise<{ok:boolean, cfg?:object, key?:string, report?:object, error?:string, unavailable?:boolean}>}
   */
  async function importPhoto(file, opts = {}) {
    if (!file) return { ok: false, error: '没有选中照片' };
    if (file.type && !file.type.startsWith('image/') && !file.dataUrl) {
      return { ok: false, error: `不是图片文件：${file.type || file.name}` };
    }
    if (typeof file.size === 'number' && file.size > MAX_BYTES) {
      return { ok: false, error: `照片 ${(file.size / 1048576).toFixed(1)}MB 超过 ${MAX_BYTES / 1048576}MB 上限，请先压缩` };
    }
    if (availability && !availability.local) {
      return { ok: false, unavailable: true, error: availability.reason ?? BODY_IMPORT_OFFLINE_HINT };
    }
    if (availability && availability.ok === false) {
      return { ok: false, unavailable: true, error: availability.hint ?? availability.reason ?? BODY_IMPORT_OFFLINE_HINT };
    }

    /* 键名在前端先算一遍：撞内置键名 / 非法字符要在发请求之前就拦住，
       省得白跑一次几分钟的 HMR2 推理（服务端同一套规则，两处同源） */
    const key = sanitizeBodyKey(opts.key && String(opts.key).trim() ? opts.key : file.name);
    if (!key) return { ok: false, error: `键名不可用：「${opts.key ?? file.name}」（要形如 ${BODY_KEY_RE.source}）` };
    if (reserved.includes(key)) {
      return { ok: false, error: `「${key}」是内置素体的键名，网页导入不得覆盖内置条目` };
    }

    let dataUrl = file.dataUrl;
    if (!dataUrl) {
      try {
        dataUrl = await readFileAsDataURL(file);
      } catch (err) {
        return { ok: false, error: err.message };
      }
    }

    toast(`素体生成中（${key}）… 首次要加载 HMR2 模型（有显卡约 5~10s，dev 服务会自动预热常驻 worker）`);
    const out = await apiRequest('/body/import', {
      name: file.name,
      mime: file.type || null,
      dataUrl,
      key,
      label: opts.label || labelFromKey(key) || key,
      view: normalizeBodyViewKey(opts.view),
      persons: 1,
    });
    if (!out.ok) {
      if (out.unavailable) {
        availability = { ...availability, ok: false, local: false, reason: out.error, hint: BODY_IMPORT_OFFLINE_HINT };
      }
      return { ok: false, unavailable: out.unavailable, error: out.error };
    }

    const data = out.data ?? {};
    const { ok, cfg, error } = normalizeCustomBody(data.config, reserved);
    if (!ok) return { ok: false, error: `登记配置不合法：${error}` };

    last = {
      key: cfg.key,
      cfg,
      url: bodyUrl(cfg.key),
      report: data.report ?? null,
      axisRows: Array.isArray(data.axisRows) ? data.axisRows : null,
      weightNote: data.weightNote ?? null,
      meta: data.meta ?? null,
      sourceImage: data.sourceImage ?? null,
      files: data.files ?? null,
      attributionRow: data.attributionRow ?? null,
      importedAt: new Date().toISOString(),
    };
    /* 写进 localStorage 注册表（登记簿是「本机产物」的唯一索引，写不进就是没导入成功） */
    const addRes = addCustomBody(cfg, { storage, reserved });
    if (!addRes.ok) {
      return { ok: false, error: `产物已生成（${last.files?.glb ?? cfg.key}），但登记簿写入失败：${addRes.error}` };
    }
    if (onRegistered) onRegistered(cfg, last);
    return { ok: true, cfg, key: cfg.key, report: last.report, weightNote: last.weightNote, last };
  }

  /** 登记簿里的自定义条目（面板列表 / 删除下拉用；errors = 被忽略的脏条目原因） */
  function list() {
    const { bodies, errors, stored } = readCustomBodies(storage, reserved);
    return {
      bodies,
      errors,
      stored,
      max: MAX_CUSTOM_BODIES,
      options: bodies.map((b) => ({ key: b.key, label: b.label, custom: true })),
    };
  }


  /**
   * 从登记簿删一条（只动登记簿；场上实例的处置由调用方负责 —— 面板不该懂场景）。
   * @returns {{ok:boolean, removed:boolean, error:string|null}}
   */
  function remove(key) {
    return removeCustomBody(key, { storage, reserved });
  }


  return {
    probe,
    importPhoto,
    /** MPFB 体型：探测环境（Blender + 扩展） */
    probeMpfb,
    /** MPFB 体型：表型滑块 → 生成本机素体并登记 */
    generateMpfb,
    list,
    remove,
    /** 最近一次探测结果（null = 未探测；面板据此启用/禁用按钮） */
    get availability() {
      return availability;
    },
    /** MPFB 探测结果（null = 未探测） */
    get mpfbAvailability() {
      return mpfbAvailability;
    },
    /** 只读端点前缀（调试用） */
    get endpoint() {
      return endpoint;
    },
    /** 最近一次成功的导入结果（null = 还没导入成功过） */
    get last() {
      return last;
    },
  };
}

/** 导入结果 → 一行行报告（面板的「校验报告」块；闸门未过时是问题清单） */
export function bodyReportLines(res) {
  if (!res) return [];
  if (!res.ok) return [`✗ ${res.error ?? '导入失败'}`];
  const r = res.report ?? {};
  const lines = [
    `✓ ${res.key} · 骨骼 ${r.boneCount ?? '?'} / 把手 ${r.poseableBones ?? '?'}`
      + ` / 蒙皮 ${r.skins ?? '?'} / 动画 ${r.animations ?? '?'} / 纹理 ${r.images ?? '?'}`,
    `身高 ${r.height ?? '?'}m（y ${r.minY ?? '?'} ~ ${r.maxY ?? '?'}）· 髖 ${r.hipsY ?? '?'}m`
      + `${res.weightNote ? ` · ${res.weightNote}` : ''}`,
  ];
  if (res.files?.glb) lines.push(`产物 ${res.files.glb}（${res.url}）· 同名 meta.json`);
  lines.push('登记在 localStorage（内置素体不受影响）· 授权台账请手工写进 public/models/ATTRIBUTION.md');
  return lines;
}

/** 探测结果 → 一句人话（按钮 title / 状态行；不可用时说清缺什么） */
export function bodyAvailabilityNote(av) {
  if (!av) return '未探测';
  if (av.ok) {
    const gpu = av.engines?.find?.((e) => e.engine === 'hmr2')?.device;
    return `环境就绪${gpu ? ` · ${gpu}` : ''}${av.smpl ? ` · SMPL ${av.smpl.split('/').pop()}` : ''}`;
  }
  return av.hint ?? av.reason ?? BODY_IMPORT_OFFLINE_HINT;
}

/** MPFB 探测结果 → 一句人话 */
export function mpfbAvailabilityNote(av) {
  if (!av) return '未探测';
  if (av.ok) return `就绪 · ${String(av.blender ?? '').split(/[\\/]/).pop() ?? 'Blender'}`;
  return av.hint ?? 'MPFB 环境未就绪';
}


/**
 * 「照片 → 素体」面板的 DOM 接线（判定全在状态层，面板只做「控件 ↔ 状态」）。
 *
 * @param {object} env
 * @param {HTMLElement} env.root        index.html 的 #bodyPanel
 * @param {HTMLElement} [env.btn]       工具栏按钮 #btnBodyImport
 * @param {ReturnType<createBodyImport>} env.imp  状态层
 * @param {(msg:string)=>void} [env.toast]
 * @param {string[]} [env.reserved]     内置键名（列表里删不掉的那一类）
 * @param {()=>string[]} [env.listKeys] 场上实例正在用的 key（删除提示「还有几个实例在用」）
 * @returns {{ refresh: () => void, probe: (o?:object)=>Promise<object> }}
 */
export function mountBodyImportPanel({ root, btn, imp, toast = () => {}, reserved = [], listKeys = null }) {
  root.innerHTML = `
    <div class="body-head">
      <span class="body-title">照片 → 素体（本机导入）</span>
      <span class="body-meta" id="bodyCount">登记 0 个</span>
    </div>
    <div class="body-head">
      <input id="bodyKey" placeholder="键名（默认取照片名 → body-xxx）" spellcheck="false" />
      <input id="bodyLabel" placeholder="显示名（默认取键名）" spellcheck="false" />
    </div>
    <div class="body-head">
      <label class="body-check">照片方向
        <select id="bodyView">
          ${BODY_IMPORT_VIEWS.map((v) => `<option value="${v}" title="${BODY_IMPORT_VIEW_HINTS[v]}">${BODY_IMPORT_VIEW_LABELS[v]}</option>`).join('')}
        </select>
      </label>
      <input type="file" id="bodyFile" accept="image/png,image/jpeg,image/jpg,image/webp,image/bmp,.png,.jpg,.jpeg,.webp,.bmp" hidden />
      <button id="bodyPick" title="选照片 → 本机生成 SMPL 素体 GLB → 过校验闸门 → 登记进素体下拉">选照片并导入</button>
    </div>
    <div class="body-head">
      <button id="bodyProbe" title="重新探测 Python / torch / SMPL 模型 / HMR2 权重（装完东西不用重启 dev 服务）">重测环境</button>
      <button id="bodyDel" title="从登记簿删除选中条目（内置素体删不掉；本机产物文件不动）">删除登记</button>
    </div>
    <div class="body-head">
      <select id="bodySel" title="选择要查看 / 删除的自定义素体"></select>
    </div>
    <div class="body-head">
      <span class="body-title">MPFB 体型（本机 Blender 生成）</span>
      <span class="body-meta" id="mpfbAv">未探测</span>
    </div>
    <div class="body-head">
      <label class="body-check">预设
        <select id="mpfbPreset" title="内置体型 + 你存过的体型；选中即把下面五个滑杆填好"></select>
      </label>
      <button id="mpfbPresetSave" title="把当前五个滑杆 + 身高存成一条预设（名字取上面的「显示名」，同名覆盖）">存为预设</button>
      <button id="mpfbPresetDel" title="删掉选中的用户预设（内置预设删不掉）">删预设</button>
    </div>
    <div class="body-head body-mpfb">
      <label class="body-check">性别<input id="mpfbGender" type="range" min="0" max="1" step="0.05" value="0.5" title="0 = 女性 / 1 = 男性" /></label>
      <label class="body-check">年龄<input id="mpfbAge" type="range" min="0" max="1" step="0.05" value="0.5" /></label>
      <label class="body-check">肌肉<input id="mpfbMuscle" type="range" min="0" max="1" step="0.05" value="0.5" /></label>
    </div>
    <div class="body-head body-mpfb">
      <label class="body-check">体重<input id="mpfbWeight" type="range" min="0" max="1" step="0.05" value="0.5" /></label>
      <label class="body-check">比例<input id="mpfbProportions" type="range" min="0" max="1" step="0.05" value="0.5" title="0 = 矮壮 / 1 = 高瘦（MakeHuman 的 proportions）" /></label>
      <label class="body-check">胸部<input id="mpfbCupsize" type="range" min="0" max="1" step="0.05" value="0.5" title="女性胸部大小（MakeHuman 的 cupsize）：只调性别不够，这里要单独给" /></label>
      <label class="body-check">身高<input id="mpfbHeight" type="number" min="1.2" max="2.3" step="0.01" value="1.72" title="米；留空 = MakeHuman 默认比例" /></label>
      <button id="mpfbGen" title="Blender 无头造人（Mixamo 骨架 + T-pose）→ 重烘焙 → 过闸门 → 落 public/models 并登记">生成并登记</button>
    </div>
    <pre class="body-report" id="bodyReport"></pre>
    <div class="body-head">
      <span class="body-meta" id="bodyAv"></span>
    </div>`;

  const $ = (id) => root.querySelector(`#${id}`);
  const keyInput = $('bodyKey');
  const labelInput = $('bodyLabel');
  const viewSel = $('bodyView');
  const fileInput = $('bodyFile');
  const pickBtn = $('bodyPick');
  const probeBtn = $('bodyProbe');
  const delBtn = $('bodyDel');
  const sel = $('bodySel');
  const report = $('bodyReport');
  const avEl = $('bodyAv');
  const countEl = $('bodyCount');
  const mpfbAvEl = $('mpfbAv');
  const mpfbBtn = $('mpfbGen');
  const mpfbInputs = {
    gender: $('mpfbGender'), age: $('mpfbAge'), muscle: $('mpfbMuscle'),
    weight: $('mpfbWeight'), proportions: $('mpfbProportions'), cupsize: $('mpfbCupsize'),
  };
  const mpfbHeight = $('mpfbHeight');
  const mpfbPresetSel = $('mpfbPreset');
  const mpfbPresetSave = $('mpfbPresetSave');
  const mpfbPresetDel = $('mpfbPresetDel');

  let busy = false;

  /* 照片方向沿用上次选的（与骨架通路同一个 localStorage 键：两条通路对同一张照片说同一套话） */
  try {
    const saved = localStorage.getItem(BODY_IMPORT_VIEW_KEY);
    if (saved) viewSel.value = normalizeBodyViewKey(saved);
  } catch {
    /* 隐私模式：用默认值 */
  }
  viewSel.addEventListener('change', () => {
    try {
      localStorage.setItem(BODY_IMPORT_VIEW_KEY, normalizeBodyViewKey(viewSel.value));
    } catch {
      /* 存不下就算了，不影响导入 */
    }
  });

  /** 按钮状态：不可用时把「缺什么」写进 title，别只禁用按钮（禁了按钮没人知道为什么） */
  const syncPick = () => {
    const av = imp.availability;
    pickBtn.disabled = busy || av?.ok !== true;
    pickBtn.textContent = busy ? '生成中…' : '选照片并导入';
    pickBtn.title = av?.ok
      ? '选照片 → 本机生成 SMPL 素体 GLB → 过校验闸门 → 登记进素体下拉'
      : bodyAvailabilityNote(av);
  };

  /** 登记簿 → 下拉框 + 计数（脏条目把原因写进报告块，不静默丢） */
  function refreshSelect() {
    const { bodies, errors, max } = imp.list();
    const keep = sel.value;
    sel.innerHTML = '';
    bodies.forEach((b) => {
      const opt = document.createElement('option');
      opt.value = b.key;
      const kb = Number.isFinite(Number(b.bytes)) ? ` · ${Math.round(Number(b.bytes) / 1024)}KB` : '';
      opt.textContent = `${b.label}（${b.key}）${kb}`;
      sel.appendChild(opt);
    });
    if (bodies.some((b) => b.key === keep)) sel.value = keep;
    countEl.textContent = `登记 ${bodies.length}/${max} 个${errors.length ? ` · 忽略 ${errors.length} 条脏数据` : ''}`;
    delBtn.disabled = bodies.length === 0;
    if (errors.length) report.textContent = errors.map((e) => `⚠ ${e}`).join('\n');
  }


  /* ── 体型预设：下拉 = 内置 + 用户存；选中只填滑杆，生成仍点「生成并登记」 ── */
  let presetItems = [];

  function refreshPresets({ keep } = {}) {
    const { items, errors } = allBodyPresets();
    presetItems = items;
    const want = keep ?? mpfbPresetSel.value;
    mpfbPresetSel.innerHTML = '';
    const ogBuiltin = document.createElement('optgroup');
    ogBuiltin.label = '内置';
    const ogUser = document.createElement('optgroup');
    ogUser.label = '我存的';
    for (const p of items) {
      const opt = document.createElement('option');
      opt.value = p.key;
      opt.textContent = `${p.label}${p.height ? ` · ${p.height}m` : ''}`;
      (p.builtin ? ogBuiltin : ogUser).appendChild(opt);
    }
    mpfbPresetSel.appendChild(ogBuiltin);
    if (ogUser.children.length) mpfbPresetSel.appendChild(ogUser);
    if (items.some((p) => p.key === want)) mpfbPresetSel.value = want;
    else if (items.length) mpfbPresetSel.value = items[0].key;
    syncPresetButtons();
    if (errors.length) report.textContent = errors.map((e) => `⚠ 预设：${e}`).join('\n');
    return items;
  }

  function currentPreset() {
    return presetItems.find((p) => p.key === mpfbPresetSel.value) ?? null;
  }

  /** 内置预设的「删预设」禁用；用户预设才可删 */
  function syncPresetButtons() {
    const p = currentPreset();
    mpfbPresetDel.disabled = busy || !p || p.builtin === true;
    mpfbPresetDel.title = p && p.builtin ? '内置预设删不掉（可在同名下另存一条覆盖它）' : '删掉选中的用户预设';
  }

  /** 预设 → 滑杆 + 身高（只填不生成：先让人看见数值再决定） */
  function applyPreset(preset) {
    if (!preset) return;
    for (const k of BODY_PRESET_PARAMS) {
      const el = mpfbInputs[k];
      if (el) el.value = String(preset.params[k] ?? 0.5);
    }
    mpfbHeight.value = preset.height != null ? String(preset.height) : '';
  }

  mpfbPresetSel.addEventListener('change', () => {
    applyPreset(currentPreset());
    syncPresetButtons();
  });

  mpfbPresetSave.addEventListener('click', () => {
    const label = (labelInput.value.trim() || keyInput.value.trim() || '').slice(0, 24);
    if (!label) {
      toast('先在上面「显示名」里写个名字，再存为预设');
      labelInput.focus();
      return;
    }
    const params = {};
    for (const k of BODY_PRESET_PARAMS) params[k] = Number(mpfbInputs[k].value);
    const height = mpfbHeight.value.trim() === '' ? null : Number(mpfbHeight.value);
    const res = addUserBodyPreset({ label, params, height });
    if (!res.ok) {
      toast(`预设没存上：${res.error}`);
      return;
    }
    refreshPresets({ keep: res.preset.key });
    toast(res.replaced ? `已覆盖预设「${res.preset.label}」` : `已存成预设「${res.preset.label}」`);
  });

  mpfbPresetDel.addEventListener('click', () => {
    const p = currentPreset();
    if (!p || p.builtin) return;
    const res = removeUserBodyPreset(p.key);
    if (!res.ok) {
      toast(`预设没删掉：${res.error}`);
      return;
    }
    refreshPresets();
    toast(`已删除预设「${p.label}」`);
  });

  /** 探测环境 → 状态行 + 按钮可用性（刚装完 SMPL / 权重点「重测」= fresh 绕过中间件缓存） */
  async function probe({ fresh = false } = {}) {
    const av = await imp.probe({ fresh });
    avEl.textContent = bodyAvailabilityNote(av);
    avEl.title = av.ok ? '照片 → 素体可用' : bodyAvailabilityNote(av);
    syncPick();
    return av;
  }

  /** MPFB 探测 → 状态行 + 按钮可用性（不可用时把「缺什么」写进 title，而不是只禁用） */
  async function probeMpfb({ fresh = false } = {}) {
    const av = await imp.probeMpfb({ fresh });
    mpfbAvEl.textContent = mpfbAvailabilityNote(av);
    mpfbAvEl.title = mpfbAvailabilityNote(av);
    mpfbBtn.disabled = busy || av?.ok !== true;
    mpfbBtn.title = av?.ok
      ? 'Blender 无头造人（Mixamo 骨架 + T-pose）→ 重烘焙 → 过闸门 → 落 public/models 并登记'
      : mpfbAvailabilityNote(av);
    return av;
  }

  /** MPFB：滑块 → 生成 → 登记（一次约 2–5 秒，过程中禁用按钮防重入） */
  async function runMpfb() {
    if (busy) return;
    busy = true;
    mpfbBtn.disabled = true;
    const label0 = mpfbBtn.textContent;
    mpfbBtn.textContent = '生成中…';
    try {
      const params = {};
      for (const [k, el] of Object.entries(mpfbInputs)) params[k] = Number(el.value);
      const height = mpfbHeight.value.trim() === '' ? null : Number(mpfbHeight.value);
      const res = await imp.generateMpfb({
        params,
        height,
        key: keyInput.value.trim(),
        label: labelInput.value.trim(),
      });
      if (res.ok) {
        report.textContent = bodyReportLines(res).join('\n');
        toast(`已生成并登记素体「${res.cfg.label}」（${res.key}）`);
      } else {
        report.textContent = `✗ ${res.error}`;
        toast(`MPFB 生成未成功：${res.error}`);
      }
    } catch (err) {
      report.textContent = `✗ ${err.message}`;
      toast(`MPFB 生成未成功：${err.message}`);
    } finally {
      busy = false;
      mpfbBtn.textContent = label0;
      refreshSelect();
      syncPick();
      probeMpfb();
    }
  }

  mpfbBtn.addEventListener('click', () => {
    if (mpfbBtn.disabled) {
      toast(mpfbAvailabilityNote(imp.mpfbAvailability));
      return;
    }
    runMpfb();
  });

  async function runImport(file) {
    if (!file || busy) return;
    busy = true;
    syncPick();
    try {
      const res = await imp.importPhoto(file, {
        key: keyInput.value.trim(),
        label: labelInput.value.trim(),
        view: viewSel.value,
      });
      report.textContent = bodyReportLines(res).join('\n');
      if (res.ok) {
        toast(`已登记素体「${res.cfg.label}」（${res.key}）· 产物 ${res.files?.glb ?? res.url}`);
        keyInput.value = '';
        labelInput.value = '';
      } else {
        toast(`素体导入未成功：${res.error}`);
      }
    } catch (err) {
      report.textContent = `✗ ${err.message}`;
      toast(`素体导入未成功：${err.message}`);
    } finally {
      busy = false;
      refreshSelect();
      syncPick();
    }
  }

  pickBtn.addEventListener('click', () => {
    if (pickBtn.disabled) {
      toast(bodyAvailabilityNote(imp.availability));
      return;
    }
    fileInput.click();
  });
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    fileInput.value = '';
    await runImport(file);
  });

  probeBtn.addEventListener('click', async () => {
    probeBtn.disabled = true;
    probeBtn.textContent = '探测中…';
    try {
      const av = await probe({ fresh: true });
      toast(av.ok ? '素体环境就绪' : `素体环境未就绪：${bodyAvailabilityNote(av)}`);
    } finally {
      probeBtn.disabled = false;
      probeBtn.textContent = '重测环境';
    }
  });

  delBtn.addEventListener('click', () => {
    const key = sel.value;
    if (!key) return;
    if (reserved.includes(key)) {
      toast(`「${key}」是内置素体，不在网页导入的登记簿里`);
      return;
    }
    const inUse = listKeys ? listKeys().filter((k) => k === key).length : 0;
    const res = imp.remove(key);
    if (!res.ok) {
      toast(`登记删除失败：${res.error}`);
      return;
    }
    toast(
      `已从登记簿删除「${key}」${inUse ? ` · 场上 ${inUse} 个实例仍在用这副模型（重载页面后下拉里就没有了）` : ''}`
        + ' · 本机产物文件未删（要连文件一起清就删 public/models 下同名 .glb / .json）',
    );
    refreshSelect();
  });

  if (btn) {
    btn.addEventListener('click', () => {
      const open = root.classList.toggle('open');
      btn.textContent = open ? '收起素体导入' : '导入素体';
      if (open) {
        refreshSelect();
        syncPick();
      }
    });
  }

  refreshSelect();
  probe();
  probeMpfb();
  refreshPresets();

  return {
    refresh() {
      refreshSelect();
      avEl.textContent = bodyAvailabilityNote(imp.availability);
      mpfbAvEl.textContent = mpfbAvailabilityNote(imp.mpfbAvailability);
      /* 面板可能是「点开才挂」：挂载时那次 MPFB 探测还没回来，这里补一次，别一直显示「未探测」 */
      if (!imp.mpfbAvailability) probeMpfb();
      syncPresetButtons();
      syncPick();
    },
    probe,
    probeMpfb,
  };
}

