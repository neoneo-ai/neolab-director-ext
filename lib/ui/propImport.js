/**
 * 网页导入道具（浏览器侧：状态层 + 面板）。
 *
 * 通路：选模型文件 → 字节转 base64 → POST `/__prop/import`（vite dev/preview 中间件，
 * 见 vite.config.js 的 propImportPlugin → scripts/lib/propImport.mjs）
 * → 服务端解码 / 烘焙 → **道具运行时闸门**（贴地 + 归一化高度 + 无解码器依赖）
 * → 产物 public/models/props/prop-*.glb（.gitignore 里）+ 写进 public/models/props/index.json
 * → 道具运行时重读注册表 → 道具下拉多一项。
 *
 * 四条硬约定（与 src/ui/bodyImport.js 同一套口径）：
 *  1. **应答体必须带 `service === 'prop-import'`**：构建产物里 SPA 兜底对任意路径回 200 的
 *     index.html，只判状态码会把 HTML 当导入成功。探测不通 → 按钮禁用 + 说明原因。
 *  2. **闸门在服务端，不在前端**：判定只有一份实现（scripts/lib/propImport.mjs），
 *     与 `npm run prop:import` 完全同一条通路。前端只把 problems 逐条显示，不做第二套判定。
 *  3. **产物名由服务端按 prop- 前缀算**：与 CLI 手工命名的道具分层，
 *     .gitignore 用 `public/models/props/prop-*.glb` 整片忽略本机产物。
 *  4. **授权台账不代写**：面板把 ATTRIBUTION 表格行回显出来给人复制，工具不写授权文件。
 *  5. **导入是「一个动作」**：点「选模型文件并导入」/「只体检」拉起文件框，**选完文件立刻跑**
 *     （意图记在 pending 里），不需要点第二次；已选过文件时再点一次 = 用当前设置原地重跑。
 *     文件被外部塞进 input（没有按钮拉框）时只给预览，**不自动写盘**。
 */

/** 端点前缀（与 scripts/lib/propImport.mjs 的 PROP_IMPORT_API 同值） */
export const PROP_IMPORT_API = '/__prop';
/** 应答标识（与 scripts/lib/propImport.mjs 的 PROP_IMPORT_SERVICE 同值） */
export const PROP_IMPORT_SERVICE = 'prop-import';
export const PROP_IMPORT_PING = `${PROP_IMPORT_API}/import/ping`;
export const PROP_IMPORT_RUN = `${PROP_IMPORT_API}/import`;
/** 收的文件类型（与 lib 的 PROP_FORMATS 同值；.gltf 不在其列 —— 几何走外部 uri） */
export const PROP_FORMAT_ACCEPT = '.glb,.obj,.ply,.stl,.fbx';
export const PROP_FORMATS_LABEL = 'glb / obj / ply / stl / fbx';
/** 源文件上限（与 lib 的 MAX_UPLOAD_BYTES 同值，前端只做「白跑一趟」的预检） */
export const MAX_PROP_BYTES = 8 * 1024 * 1024;
/** 立起方向候选（与 lib 的 AXIS_VEC + auto 同值） */
export const PROP_UP_OPTIONS = ['auto', 'x', 'y', 'z', '-x', '-y', '-z'];
export const PROP_UP_LABELS = {
  auto: '自动·立最长方向',
  x: 'x 轴→Y',
  y: 'y 轴→Y（本来立正）',
  z: 'z 轴→Y',
  '-x': '-x 轴→Y',
  '-y': '-y 轴→Y',
  '-z': '-z 轴→Y',
};
/** 构建产物 / 静态服务器 / 缺 dev 服务时的统一说明：说清「什么还能用」 */
export const PROP_IMPORT_OFFLINE_HINT =
  '网页导入道具需要本机 dev 服务（npm run dev）：构建产物与静态服务器不带 /__prop/import 端点；'
  + 'CLI 导入（npm run prop:import）、已登记的道具与姿势/导出都不受影响';

/** 字节 → base64（分块 String.fromCharCode，整份 apply 大数组会爆栈） */
export async function readFileBase64(file) {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = '';
  for (let i = 0; i < buf.length; i += 0x8000) {
    bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

/**
 * 文件名 → 预览产物名（与服务端 propFileFromName 同一套规则，只用于「将存成什么名」的提示；
 * 真正落盘的名字由服务端算，前端说了不算）。
 * @param {string} input
 * @returns {string|null}
 */
export function propFileFromName(input) {
  /* 与服务端同序：先 trim 再剥 .glb（否则「 sting-sword.glb 」会得到 prop-sting-swordglb） */
  let key = String(input ?? '')
    .trim()
    .replace(/\.glb$/i, '')
    .replace(/[\\/:*?"<>|\s]+/g, '-')
    .replace(/[^\w-]+/g, '')
    .replace(/[-_]{2,}/g, '-')
    .replace(/^[-_.]+|[-_.]+$/g, '')
    .replace(/^prop[-_]+/i, '')
    .toLowerCase();
  if (!key) return null;
  if (key.length > 41) key = key.slice(0, 41).replace(/[-_.]+$/, '');
  return `prop-${key}.glb`;
}

/**
 * 访问道具导入端点：状态码 + 应答体标识双重判定（见文件头约定 1）。
 * @param {string} path
 * @param {object|null} [body] 有 body = POST JSON
 * @returns {Promise<{ok:boolean, data:object|null, unavailable:boolean, error:string|null}>}
 */
async function apiRequest(path, body) {
  let res;
  try {
    res = await fetch(PROP_IMPORT_API + path, body
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : { cache: 'no-store' });
  } catch (err) {
    return { ok: false, data: null, unavailable: true, error: `连不上道具导入服务：${err.message}` };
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
  if (!data || data.service !== PROP_IMPORT_SERVICE) {
    return {
      ok: false,
      data: null,
      unavailable: true,
      error: res.ok
        ? '应答方不是道具导入服务（构建产物 / 静态服务器不带 /__prop/import 端点）'
        : `道具导入服务 HTTP ${res.status}`,
    };
  }
  if (!res.ok || data.ok === false) {
    const problems = Array.isArray(data.problems) ? data.problems : [];
    return {
      ok: false,
      data,
      unavailable: false,
      error: data.error ?? problems[0] ?? `道具导入服务 HTTP ${res.status}`,
    };
  }
  return { ok: true, data, unavailable: false, error: null };
}

/**
 * 建一个「模型文件 → 道具」导入客户端（纯状态层：不碰 DOM，DOM 接线在 mountPropImportPanel）。
 * @param {object} [o]
 * @param {(msg:string)=>void} [o.toast] 过程提示
 * @param {(info:{file:string,label:string,report:object,row:string,registryCount:number|null})=>void} [o.onRegistered] 落盘 + 登记成功回调
 */
export function createPropImport({ toast = () => {}, onRegistered = null } = {}) {
  /** 最近一次探测结果（面板据此决定按钮可用性与 title） */
  let availability = null;
  /** 最近一次导入结果（成功与失败都留着，面板报告用） */
  let last = null;

  /** 探测 dev 端点（构建产物 / 静态服务器里必然不通 → 面板降级） */
  async function probe() {
    const out = await apiRequest('/import/ping');
    if (!out.ok) {
      availability = {
        ok: false,
        local: out.unavailable ? false : true,
        reason: out.error,
        hint: out.unavailable ? PROP_IMPORT_OFFLINE_HINT : out.error,
        caps: null,
        formats: [],
      };
      return availability;
    }
    const d = out.data ?? {};
    availability = {
      ok: true,
      local: true,
      reason: null,
      hint: null,
      caps: d.caps ?? null,
      formats: Array.isArray(d.formats) ? d.formats : [],
      filePrefix: d.filePrefix ?? 'prop-',
    };
    return availability;
  }

  /**
   * 一次导入：字节 → 服务端闸门 → 落盘 + 登记（dryRun 只出报告，什么都不写）。
   * @param {File|{name:string,size?:number,data?:string}} file
   * @param {object} [opts] { file, label, up, unit, rotX, rotY, rotZ, weld, flip, stripTextures, dryRun, scale }
   */
  async function importProp(file, opts = {}) {
    if (!file) return { ok: false, error: '没有选中模型文件' };
    const name = String(file.name ?? '');
    if (/\.(gltf|zip|rar|7z|blend|dae|max|ma)$/i.test(name)) {
      return { ok: false, error: `「${name}」收不了：只支持 ${PROP_FORMATS_LABEL}（.gltf 是分体格式，几何走外部 uri → 请用 Blender 导出成 .glb）` };
    }
    if (typeof file.size === 'number' && file.size > MAX_PROP_BYTES) {
      return { ok: false, error: `源文件 ${(file.size / 1048576).toFixed(1)}MB 超过 ${MAX_PROP_BYTES / 1048576}MB 上限：道具是姿势参照，请先减面 / 去贴图` };
    }
    if (availability && availability.ok === false) {
      return { ok: false, unavailable: true, error: availability.hint ?? availability.reason ?? PROP_IMPORT_OFFLINE_HINT };
    }
    let data = file.data;
    if (!data) {
      try {
        data = await readFileBase64(file);
      } catch (err) {
        return { ok: false, error: `读取文件失败：${err?.message ?? err}` };
      }
    }

    toast(`导入中（${propFileFromName(opts.file ?? name) ?? 'prop-…'}）… 服务端要解码并用道具运行时真装一遍`);
    const out = await apiRequest('/import', {
      name,
      data,
      file: opts.file || undefined,
      label: opts.label || undefined,
      up: opts.up || 'auto',
      unit: opts.unit ?? 'auto',
      rotX: Number(opts.rotX) || 0,
      rotY: Number(opts.rotY) || 0,
      rotZ: Number(opts.rotZ) || 0,
      weld: opts.weld === true || opts.weld === false ? opts.weld : undefined,
      flip: opts.flip === true,
      stripTextures: opts.stripTextures === true,
      dryRun: opts.dryRun === true,
      scale: Number(opts.scale) > 0 ? Number(opts.scale) : 1,
    });
    if (!out.ok) {
      if (out.unavailable) availability = { ...availability, ok: false, local: false, reason: out.error, hint: PROP_IMPORT_OFFLINE_HINT };
      const d = out.data ?? {};
      last = {
        ok: false, error: out.error, problems: d.problems ?? [], report: d.report ?? null,
        file: d.file ?? null, row: d.row ?? null, dryRun: d.dryRun === true, warnings: [],
      };
      return { ok: false, unavailable: out.unavailable, error: out.error, problems: d.problems ?? [], report: d.report ?? null, file: d.file ?? null };
    }
    const d = out.data;
    last = {
      ok: true,
      file: d.file,
      label: d.label,
      report: d.report,
      problems: d.problems ?? [],
      warnings: d.warnings ?? [],
      row: d.row,
      registryCount: d.registryCount ?? null,
      written: d.written ?? null,
      dryRun: d.dryRun === true,
      importedAt: new Date().toISOString(),
    };
    /* 登记成功 = 交给接线方重读注册表（面板不懂场景，不碰道具运行时） */
    if (last.written && onRegistered) {
      onRegistered({ file: last.file, label: last.label, report: last.report, row: last.row, registryCount: last.registryCount });
    }
    return { ok: true, ...last };
  }

  return {
    probe,
    importProp,
    /** 最近一次探测结果（null = 未探测；面板据此启用 / 禁用按钮） */
    get availability() {
      return availability;
    },
    /** 最近一次导入结果（null = 还没导入过） */
    get last() {
      return last;
    },
    /** 端点前缀（调试用） */
    get endpoint() {
      return PROP_IMPORT_API;
    },
  };
}

/** 导入结果 → 一行行报告（面板的「校验报告」块；闸门不过时是问题清单） */
export function propReportLines(res) {
  if (!res) return [];
  const lines = [];
  const r = res.report ?? {};
  if (!res.ok) {
    lines.push(`✗ ${res.error ?? '导入失败'}`);
    for (const p of res.problems ?? []) lines.push(`⚠ ${p}`);
    if (res.file) lines.push(`（未落盘：${res.file} 一个字节都没写）`);
    return lines;
  }
  const size = r.size ?? {};
  lines.push(
    `✓ ${res.dryRun ? '体检通过（未落盘）' : '已导入'} ${res.file} · ${Math.round((r.bytes ?? 0) / 1024)}KB`
    + ` · ${r.meshes ?? '?'} 网格 / ${r.tris ?? '?'} 三角面${r.images ? ` / ${r.images} 贴图` : ''}`,
  );
  lines.push(`单位 ×${r.unit ?? '?'} · 立起 ${r.up ?? '?'}→Y · ${r.note ?? ''}`);
  lines.push(
    `上场实测（缩放 1）：${(size.x ?? 0).toFixed(2)} × ${(size.y ?? 0).toFixed(2)} × ${(size.z ?? 0).toFixed(2)} m`
    + ` · 最低点 ${(r.minY ?? 0).toFixed(3)} · 注册表 scale 建议 ${(r.scaleSuggest ?? 1).toFixed(2)}`,
  );
  if (r.ratio > 6) lines.push(`ℹ 细长物体（长宽比 ${r.ratio.toFixed(1)}:1）：立着导入后缩放 1 = ${(size.y ?? 0).toFixed(2)}m 长，挂到 hand_r 当武器正合适`);
  for (const w of res.warnings ?? []) lines.push(`⚠ ${w}`);
  for (const n of r.notes ?? []) lines.push(`· ${n}`);
  if (res.dryRun) lines.push('（体检：产物与注册表都没动）');
  else if (res.registryCount != null) lines.push(`已登记进 public/models/props/index.json → glb:${res.file}（共 ${res.registryCount} 条）`);
  return lines;
}

/** 探测结果 → 一句人话（状态行 / 按钮 title；不可用时说清「什么还能用」） */
export function propAvailabilityNote(av) {
  if (!av) return '未探测';
  if (av.ok) {
    const maxMb = av.caps?.maxBytes ? (av.caps.maxBytes / 1048576).toFixed(0) : '?';
    return `dev 服务就绪 · 上限 ${maxMb}MB / ${av.caps?.maxTris ?? '?'} 面 · 产物名 ${av.filePrefix ?? 'prop-'}*（本机，不进仓库）`;
  }
  return av.hint ?? av.reason ?? PROP_IMPORT_OFFLINE_HINT;
}

/**
 * 「导入道具」面板的 DOM 接线（判定全在服务端那一份 lib，面板只做「控件 ↔ 报告」）。
 *
 * @param {object} env
 * @param {HTMLElement} env.root      index.html 的 #propImportPanel
 * @param {HTMLElement} [env.btn]     工具栏按钮 #btnPropImport
 * @param {ReturnType<createPropImport>} env.imp  状态层
 * @param {(msg:string)=>void} [env.toast]
 * @param {()=>number} [env.propCount] 当前道具下拉项数（状态行展示）
 * @returns {{ refresh: () => void, probe: () => Promise<object> }}
 */
export function mountPropImportPanel({ root, btn, imp, toast = () => {}, propCount = null }) {
  root.innerHTML = `
    <div class="propimp-head">
      <span class="propimp-title">导入道具（本机）</span>
      <span class="propimp-meta" id="propImpCount">道具 0 项</span>
    </div>
    <div class="propimp-grid">
      <label>立起方向
        <select id="propImpUp" title="把哪根轴立到 +Y（道具按包围盒高度归一化到 1m，细长武器必须长轴沿 Y）">
          ${PROP_UP_OPTIONS.map((v) => `<option value="${v}">${PROP_UP_LABELS[v]}</option>`).join('')}
        </select>
      </label>
      <label>单位
        <select id="propImpUnit" title="auto = 尺寸大于 10 判为厘米制 ×0.01">
          <option value="auto">自动</option>
          <option value="1">1（认米）</option>
          <option value="0.01">0.01（厘米制）</option>
        </select>
      </label>
      <label>缩放（注册表）
        <input id="propImpScale" type="number" step="0.05" min="0.01" value="1" title="UI 摆放时会带用户缩放覆盖此值" />
      </label>
    </div>
    <div class="propimp-grid">
      <label>旋转 X°
        <input id="propImpRotX" type="number" step="15" value="0" title="立起方向之后手调（auto 立歪了用）" />
      </label>
      <label>旋转 Y°
        <input id="propImpRotY" type="number" step="15" value="0" />
      </label>
      <label>旋转 Z°
        <input id="propImpRotZ" type="number" step="15" value="0" />
      </label>
    </div>
    <div class="propimp-grid">
      <label>焊接顶点
        <select id="propImpWeld" title="obj/ply 每个面角一份顶点，不焊接会比源文件还大；stl 默认不焊接以保留分面硬边">
          <option value="">自动（按格式）</option>
          <option value="1">焊接（平滑）</option>
          <option value="0">不焊接（硬边）</option>
        </select>
      </label>
      <label class="propimp-check"><input id="propImpFlip" type="checkbox" /> 翻面（绕序反）</label>
      <label class="propimp-check"><input id="propImpStrip" type="checkbox" /> 去贴图（精简）</label>
    </div>
    <div class="propimp-head">
      <input type="file" id="propImpFile" accept="${PROP_FORMAT_ACCEPT}" hidden />
      <button id="propImpPick" title="一个动作：点这里 → 选完文件自动导入（服务端解码烘焙 → 用道具运行时真装一遍 → 落盘 public/models/props/ → 登记进道具下拉）；已选过文件时再点一次 = 用当前设置重跑">选模型文件并导入</button>
      <button id="propImpDry" title="一个动作：点这里 → 选完文件自动出报告，什么都不写（相当于 CLI 的 --dry-run）；已选过文件时再点一次 = 用当前设置重跑">只体检</button>
    </div>
    <div class="propimp-head">
      <input id="propImpFile2" placeholder="产物名（留空取文件名 → prop-xxx.glb）" spellcheck="false" />
      <input id="propImpLabel" placeholder="显示名（默认取产物名）" spellcheck="false" />
    </div>
    <pre class="propimp-report" id="propImpReport">点「选模型文件并导入」或「只体检」，选完文件立刻跑（一个动作，不用再点第二次）。glb 保留贴图；obj/ply/stl/fbx 会被烘焙成平涂网格（要贴图请先转成 glb）。</pre>
    <div class="propimp-head">
      <textarea id="propImpRow" class="propimp-row" rows="3" spellcheck="false" readonly placeholder="导入成功后这里给出 ATTRIBUTION.md 表格行（复制粘贴进 public/models/ATTRIBUTION.md）"></textarea>
      <button id="propImpCopy" title="复制到剪贴板，贴进 public/models/ATTRIBUTION.md">复制</button>
    </div>
    <div class="propimp-head">
      <span class="propimp-meta" id="propImpAv">未探测</span>
      <button id="propImpProbe" title="重新探测 /__prop/import 端点">重测</button>
    </div>`;

  const $ = (id) => root.querySelector(`#${id}`);
  const fileInput = $('propImpFile');
  const pickBtn = $('propImpPick');
  const dryBtn = $('propImpDry');
  const probeBtn = $('propImpProbe');
  const copyBtn = $('propImpCopy');
  /** 文件框是「一个动作」的入口：记住这次是谁拉起的框（false=导入 / true=只体检 / null=没人拉框） */
  let pending = null;
  /** 一趟只跑一个请求：上传 + 服务端解码要几秒，跑的过程中按钮禁掉，不排队 */
  let busy = false;
  const file2Input = $('propImpFile2');
  const labelInput = $('propImpLabel');
  const upSel = $('propImpUp');
  const unitSel = $('propImpUnit');
  const scaleInput = $('propImpScale');
  const weldSel = $('propImpWeld');
  const flipBox = $('propImpFlip');
  const stripBox = $('propImpStrip');
  const reportEl = $('propImpReport');
  const rowEl = $('propImpRow');
  const avEl = $('propImpAv');
  const countEl = $('propImpCount');
  const rotX = $('propImpRotX');
  const rotY = $('propImpRotY');
  const rotZ = $('propImpRotZ');

  const opts = () => ({
    file: file2Input.value.trim(),
    label: labelInput.value.trim(),
    up: upSel.value,
    unit: unitSel.value,
    scale: Number(scaleInput.value),
    rotX: Number(rotX.value),
    rotY: Number(rotY.value),
    rotZ: Number(rotZ.value),
    weld: weldSel.value === '' ? null : weldSel.value === '1',
    flip: flipBox.checked,
    stripTextures: stripBox.checked,
  });

  /** 状态行 + 按钮可用性（探测不通就禁用，原因写进 title） */
  function refresh() {
    const av = imp.availability;
    const note = propAvailabilityNote(av);
    avEl.textContent = note;
    avEl.title = note;
    const live = !!(av && av.ok);
    pickBtn.disabled = !live || busy;
    dryBtn.disabled = !live || busy;
    pickBtn.title = live
      ? `源文件上限 ${((av.caps?.maxBytes ?? MAX_PROP_BYTES) / 1048576).toFixed(0)}MB · 选完文件自动导入：产物存进 public/models/props/（本机，不进仓库）并登记进道具下拉`
      : note;
    dryBtn.title = live
      ? '选完文件自动出报告，什么都不写 · 改完参数再点一次 = 用当前设置重跑'
      : note;
    countEl.textContent = propCount ? `道具 ${propCount()} 项` : '';
    if (imp.last) {
      reportEl.textContent = propReportLines(imp.last).join('\n');
      rowEl.value = imp.last.row ?? '';
    }
  }

  /** 选完文件先给「多大 + 将存成什么名」的预览（真正落盘的名字由服务端算） */
  function previewLines(f, mode) {
    const guess = propFileFromName(file2Input.value.trim() || f.name);
    return [
      `已选 ${f.name}（${(f.size / 1024).toFixed(0)}KB）`,
      guess ? `将存成 ${guess}` : '产物名取不出合法字符 → 在「产物名」里改个短名',
      mode === 'import'
        ? '⏳ 正在导入：服务端解码 → 闸门 → 落盘 + 登记…'
        : mode === 'dry'
          ? '⏳ 正在体检：闸门跑完就出报告，什么都不写…'
          : '点「选模型文件并导入」落盘登记，或点「只体检」只看报告',
    ];
  }

  async function run(dryRun) {
    const file = fileInput.files?.[0];
    if (!file) { toast('先选一个模型文件'); return; }
    if (busy) { toast('上一次还在跑：等报告出来再改设置重跑'); return; }
    busy = true;
    pickBtn.disabled = true;
    dryBtn.disabled = true;
    reportEl.textContent = previewLines(file, dryRun ? 'dry' : 'import').join('\n');
    let res;
    try {
      res = await imp.importProp(file, { ...opts(), dryRun });
    } finally {
      busy = false;
    }
    /* 先解禁按钮再落报告：refresh() 会把上一次的报告渲染出来，内容一致；
       顺序反了就有「报告已可见、按钮还禁着」的窗口 —— 那一刻用户点下去是被吞掉的 */
    refresh();
    reportEl.textContent = propReportLines(res).join('\n');
    rowEl.value = res.row ?? '';
    if (res.ok && !res.dryRun) toast(`道具「${res.label}」已进下拉 · 来源与授权请手工记进 ATTRIBUTION.md`);
    else if (!res.ok) toast(`导入未通过：${res.error}`);
  }

  /** 一个动作：已选过文件就直接跑（改完参数原地重跑）；没选文件就拉起文件框并记住意图 */
  function requestRun(dryRun) {
    if (fileInput.files?.length) { run(dryRun); return; }
    pending = dryRun;
    fileInput.value = '';
    fileInput.click();
  }
  pickBtn.addEventListener('click', () => requestRun(false));
  dryBtn.addEventListener('click', () => requestRun(true));

  /* 文件框选完 = 立刻跑（意图来自拉起它的那颗按钮）；文件被外部塞进来时只给预览，不自动写盘 */
  fileInput.addEventListener('change', () => {
    const f = fileInput.files?.[0];
    if (!f) { pending = null; return; }
    if (pending === null) {
      reportEl.textContent = previewLines(f, 'idle').join('\n');
      return;
    }
    const dryRun = pending;
    pending = null;
    run(dryRun);
  });

  /* 改产物名时预览行要跟着改（上次跑出来的真报告不动） */
  file2Input.addEventListener('input', () => {
    if (!fileInput.files?.[0] || busy) return;
    if (!reportEl.textContent.split('\n').some((l) => l.startsWith('已选 '))) return;
    reportEl.textContent = previewLines(fileInput.files[0], 'idle').join('\n');
  });

  probeBtn.addEventListener('click', async () => {
    avEl.textContent = '探测中…';
    await imp.probe();
    refresh();
  });
  copyBtn.addEventListener('click', async () => {
    if (!rowEl.value) return;
    try {
      await navigator.clipboard.writeText(rowEl.value);
      toast('授权行已复制 → 贴进 public/models/ATTRIBUTION.md');
    } catch {
      rowEl.focus();
      rowEl.select();
      toast('复制失败：请手工全选复制这一段');
    }
  });
  if (btn) btn.addEventListener('click', () => {
    if (!imp.availability) imp.probe().then(refresh);
  });

  refresh();
  imp.probe().then(refresh);

  return {
    refresh,
    probe: () => imp.probe().then((a) => {
      refresh();
      return a;
    }),
  };
}
