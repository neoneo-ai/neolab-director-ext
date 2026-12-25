/**
 * 场地资产消费层（UI）：产物目录 → 闸门 → 点云装填 → 标定记录。
 *
 * 一条链路（工具栏「场地资产」）：
 *   选产物目录（Chrome 的目录选择器，一次拿齐 meta.json / points.ply / depth.exr / depth_vis.png）
 *   或 多选文件（meta.json + points.ply，跨浏览器通用）
 *     → panoramaKit.panoramaToSplat（闸门 / 标定 / 几何，数字全在 core 层，这里不重算）
 *     → locationStage.load（__poseSplat__ 点云 + __poseSplatBox__ 线框，贴地）
 *     → 面板给出点数 / 包围盒 / 尺度 / 地面 / 闸门硬伤与提醒 + depth_vis.png 预览
 *     → 标定记录由 main.js 写进场景文件的 location 主体（见 sceneFile.buildLocationSubject）
 *
 * 深度体检（depthGuard）为什么在这层：闸门只判「结构自洽」（地面残差、垃圾点比例），
 * 判不出**语义深度错**——无纹理的夜空会被米制模型判成 0.7m 的「近处墙面」，地面 RANSAC
 * 也会把这种假点拟合成 0.68m 的「地面」，闸门照样放行（rogland 8K 实测）。
 * 所以这里补三条可量化的提醒（只提醒、不拦，拦谁由人决定）：
 *  · 天空 / 无效像素率高（深度为 0 或非有限）
 *  · 深度分布极窄（p95 与 p50 贴近 = 整幅被压成一张「近处壳」）
 *  · 深度梯度方差高（逐列深度跳变 = 米制模型在无纹理区乱给距离）
 */
import * as THREE from 'three';
import { EXRLoader } from 'three/addons/loaders/EXRLoader.js';

import { PANORAMA_FILES, panoramaToSplat, decodeDepthExr } from '../core/panoramaKit.js';
import { LOCATION_POINT_SIZES, LOCATION_POINT_SIZE } from '../core/locationStage.js';

/** 文件框白名单：产物目录里的全部文件类型（一次多选就能凑齐一份产物） */
export const LOCATION_ACCEPT = '.json,.ply,.exr,.png,.jpg';
/** 目录选择器入口的提示文案（Chrome/Edge 支持 showDirectoryPicker，Firefox/Safari 不支持） */
export const LOCATION_DIR_HINT =
  '目录选择：Chrome / Edge 支持（一次拿齐 meta.json + points.ply + depth.exr + depth_vis.png）；其它浏览器请点「选产物文件」并一次多选 meta.json + points.ply';

/* ── 「选全景图 → 跑 MoGe 出点」端点常量（与 scripts/lib/panoMoge.mjs 同名常量必须同值） ──
 * 为什么要有这一头：界面上拿到的是全景图，点云要 MoGe（PyTorch + 本机权重 + GPU）推 —— JS 跑不了。
 * 于是闭环走 dev 中间件：上传原始字节 → 本机跑 scripts/mogePanorama.py → 产物落
 * pose-lib/inbox/locations/<slug>/ → 前端用现成的 GET /pose-lib/** 把 meta.json + points.ply 拉回来，
 * 直接进下面这条既有链路（闸门 / 贴地 / 导出纯度一个字都不改）。构建产物里没端点 → 按钮禁用并说明。 */
export const PANO_MOGE_SERVICE = 'pano-moge';
export const PANO_MOGE_API = '/__pano';
export const PANO_MOGE_PING = `${PANO_MOGE_API}/ping`;
export const PANO_MOGE_RUN = `${PANO_MOGE_API}/run`;
/** 全景输入白名单（与 panoMoge.PANO_EXTS 同值） */
export const PANO_ACCEPT = '.exr,.hdr,.png,.jpg,.jpeg';
/** 面板点数上限档（与 panoMoge.PANO_POINT_CAPS 同值） */
export const PANO_POINT_CAPS = [300000, 700000, 1500000];
/** 版本档（v1 必须给锚点，v2/v3 自带米制头） */
export const MOGE_VERSIONS = ['v1', 'v2', 'v3'];
/** 端点不在（构建产物 / 静态部署）时的如实说明 */
export const PANO_MOGE_OFFLINE_HINT =
  '「跑 MoGe 出点」要本机 Python：只在 vite dev / preview 可用（构建产物里没有这个端点）。' +
  '静态部署请在本机跑 `npm run pano:moge 全景.exr`，再用「选产物目录 / 选产物文件」装填';
/** 「跑 MoGe」期间的进度文案前缀（一次推理约 1–3 分钟，必须给出在等的证据） */
export const PANO_RUN_PROGRESS = 'MoGe 推理中（本机 Python，8K 全景约 1–3 分钟）';


/** 深度体检阈值（只出提醒，不进闸门；闸门阈值唯一在 locationCalib.CALIB_GATE） */
export const DEPTH_GUARD = {
  maxInvalidRatio: 0.5, // 无效 / 天空像素 >50% = 这张全景基本没有可用几何
  minP50M: 0.3, // 中位深度 <30cm = 整幅被判成贴在相机上的壳
  minP95P50Ratio: 1.5, // p95/p50 <1.5 = 深度几乎恒定（一层壳）；真房间一般是 2.5–4 倍
  gradWarnRatio: 0.25, // 逐列深度梯度 > 该比例（相对 p50）的像素占比偏高 = 无纹理区乱给距离
};


/** 文件名 → 产物槽位（与 PANORAMA_FILES 一字不差，不另立一份） */
export function slotOfFileName(name) {
  const n = String(name).split('?')[0].split('/').pop();
  for (const [slot, file] of Object.entries(PANORAMA_FILES)) {
    if (n === file) return slot;
  }
  return null;
}

/**
 * 把选中的文件按产物槽位归堆（meta / points / depth / depthVis ...）。
 * 同名多份时取第一份；认不出来的文件忽略（用户常把整个输出目录全选）。
 * @param {File[]|FileList} files
 * @returns {object} { slots: {slot: File}, picked: string[], ignored: string[] }
 */
export function sortLocationFiles(files) {
  const slots = {};
  const picked = [];
  const ignored = [];
  for (const f of Array.from(files ?? [])) {
    const slot = slotOfFileName(f.name);
    if (!slot) {
      ignored.push(f.name);
      continue;
    }
    if (slots[slot]) continue;
    slots[slot] = f;
    picked.push(`${slot}=${f.name}`);
  }
  return { slots, picked, ignored };
}

/** File → 文本 */
export const readFileText = (f) => f.text();
/** File → Uint8Array */
export async function readFileBytes(f) {
  return new Uint8Array(await f.arrayBuffer());
}

/**
 * 深度 EXR 解码器（必须显式 FloatType）。
 * three 的 EXRLoader 默认 dataType 是 **HalfFloatType** —— 浮点通道也会被它降到半精度、
 * 交出 Uint16Array，panoramaKit.decodeDepthExr 按 float32 验收就整份拒收（不是精度略差，是解不出）。
 * 深度是米制连续量：半精度在 3m 处约 1.5mm 的量化步进看着够用，但 Python 侧写的 maxDepthM=60
 * 这类远值在半精度里只剩 4 位有效数字，天顶 60m 与 59m 的差别就没了。
 */
export function createDepthLoader() {
  const loader = new EXRLoader();
  loader.setDataType(THREE.FloatType);
  return loader;
}


/**
 * 深度图体检（纯计算，node 可测；只出提醒）。
 * @param {Float32Array} z 逐像素米制深度（decodeDepthExr 的产物）
 * @param {object} [o] { width, height }
 * @returns {object} { ok, count, valid, invalidRatio, min, p50, p95, max, gradRatio, warn }
 */
export function depthGuard(z, o = {}) {
  const warn = [];
  const n = z ? z.length : 0;
  if (!n) return { ok: false, count: 0, valid: 0, invalidRatio: 1, min: 0, p50: 0, p95: 0, max: 0, gradRatio: 0, warn: ['深度图为空'] };
  const validVals = [];
  let invalid = 0;
  for (let i = 0; i < n; i++) {
    const v = z[i];
    if (Number.isFinite(v) && v > 0) validVals.push(v);
    else invalid++;
  }
  const valid = validVals.length;
  const invalidRatio = invalid / n;
  if (!valid) {
    return { ok: false, count: n, valid: 0, invalidRatio: 1, min: 0, p50: 0, p95: 0, max: 0, gradRatio: 0, warn: ['深度图没有有效像素'] };
  }
  validVals.sort((a, b) => a - b);
  const q = (p) => validVals[Math.min(valid - 1, Math.floor(p * (valid - 1)))];
  const min = validVals[0];
  const p50 = q(0.5);
  const p95 = q(0.95);
  const max = validVals[valid - 1];
  /* 逐列梯度：与右邻的深度差 > DEPTH_GUARD.gradWarnRatio × p50 就算一次「跳变」 */
  let grad = 0;
  const w = Number(o.width) || 0;
  const h = Number(o.height) || 0;
  const jump = DEPTH_GUARD.gradWarnRatio * p50;
  let compared = 0;
  if (w > 1 && h > 0 && w * h === n) {
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x + 1 < w; x++) {
        const a = z[row + x];
        const b = z[row + x + 1];
        if (a > 0 && b > 0 && Number.isFinite(a) && Number.isFinite(b)) {
          compared++;
          if (Math.abs(b - a) > jump) grad++;
        }
      }
    }
  }
  const gradRatio = compared ? grad / compared : 0;
  if (invalidRatio > DEPTH_GUARD.maxInvalidRatio) {
    warn.push(`无效 / 天空像素 ${(invalidRatio * 100).toFixed(1)}% > ${(DEPTH_GUARD.maxInvalidRatio * 100).toFixed(0)}%：这张全景可用几何很少`);
  }
  if (p50 < DEPTH_GUARD.minP50M) {
    warn.push(`中位深度 ${p50.toFixed(3)}m < ${DEPTH_GUARD.minP50M}m：整幅被判成贴在相机上的壳（无纹理 / 夜空最常见的失效形态）`);
  }
  if (p50 > 0 && p95 / p50 < DEPTH_GUARD.minP95P50Ratio) {
    warn.push(`深度分布窄（p95/p50 = ${(p95 / p50).toFixed(2)} < ${DEPTH_GUARD.minP95P50Ratio}）：远近层次不足，点云大概率是一层壳而不是一间房`);
  }

  if (compared && gradRatio > DEPTH_GUARD.gradWarnRatio) {
    warn.push(`逐列深度跳变 ${(gradRatio * 100).toFixed(1)}% 的像素：米制模型在无纹理区乱给距离，语义深度不可信`);
  }
  return { ok: warn.length === 0, count: n, valid, invalidRatio, min, p50, p95, max, gradRatio, gradCompared: compared, warn };
}


/**
 * 面板报告行（闸门 / 标定 / 几何 / 深度体检一次给全，数字与闸门同源，不许手填）。
 * @param {object} res panoramaToSplat 产物（null = 未载入）
 * @param {object} [extra] { depth?, label?, groundOn? }
 * @returns {string[]}
 */
export function locationReportLines(res, extra = {}) {
  const lines = [];
  if (!res) return ['未载入产物：选产物目录，或一次多选 meta.json + points.ply'];
  if (!res.ok) {
    lines.push(`闸门拒收：${res.error ?? '见硬伤清单'}`);
    for (const h of res.gate?.hard ?? []) lines.push(`  ✗ ${h}`);
    return lines;
  }
  const m = res.meta ?? {};
  const bb = res.bbox ?? {};
  const pts = Math.floor((res.xyz?.length ?? 0) / 3);
  lines.push(
    `产物「${extra.label ?? m.input ?? '?'}」闸门通过 · MoGe ${m.model?.version ?? '?'} ${m.model?.metric ? '（米制头）' : `（锚点 ${m.anchor ?? '?'}m）`}`,
  );
  lines.push(`点数 ${pts}${res.report?.dropped ? `（净化丢弃 ${res.report.dropped}）` : ''} · scale=${m.scale}`);
  lines.push(`包围盒 ${bb.min?.map((v) => v.toFixed(2)).join(', ')} → ${bb.max?.map((v) => v.toFixed(2)).join(', ')} · 对角 ${bb.diagonal?.toFixed(2)}m`);
  const g = res.ground;
  if (g?.ok) {
    lines.push(`地面 y=${g.y.toFixed(3)}m · 内点率 ${(g.inlierRatio * 100).toFixed(1)}% · 残差 ${(g.residualRatio * 100).toFixed(2)}%${extra.groundOn === false ? '（面板选了不贴地）' : ' → 装填已下移贴地'}`);
  } else {
    lines.push(`地面拟合失败：${g?.reason ?? '未做'} → 不贴地装填`);
  }
  for (const h of res.calibGate?.hard ?? []) lines.push(`  标定硬伤 ✗ ${h}`);
  for (const w of res.calibGate?.warn ?? []) lines.push(`  标定提醒 · ${w}`);
  for (const w of res.gate?.warn ?? []) lines.push(`  提醒 · ${w}`);
  const d = extra.depth;
  if (d?.ok) {
    lines.push(`深度图 ${d.width}×${d.height} 通道 ${d.channel} · p50 ${d.stats.p50.toFixed(2)}m · p95 ${d.stats.p95.toFixed(2)}m · 无效 ${(d.stats.invalidRatio * 100).toFixed(1)}%`);
    for (const w of d.stats.warn ?? []) lines.push(`  深度提醒 ⚠ ${w}`);
  } else if (d?.error) {
    lines.push(`深度图解码失败：${d.error}`);
  }
  return lines;
}

/**
 * 面板版本下拉的档位（纯函数、node 可测）。
 * 只列「本机 moge 包认得 + 权重在」的档 —— 写死 v1/v2/v3 就是「默认 v3 一点就挂」的源头
 * （MoGe-3 要 flex_gemm.nn，本机 MoGe 2.x 时上游只报 Model version "v3" not found.）。
 * 探针整片没给出档位（探测失败 / 构建产物里没端点）时退回全清单：不许下拉空到看不见选项。
 * @param {object} st 探测状态 { versions }
 * @returns {string[]} 下拉要渲染的版本档
 */
export function panoVersionOptions(st = {}) {
  const list = MOGE_VERSIONS.filter((v) => (st?.versions ?? []).includes(v));
  return list.length ? list : MOGE_VERSIONS;
}

/**
 * 「跑 MoGe」应答的面板报告行（纯函数、node 可测；字段全取服务端 meta 摘要，本层不重算几何）。
 * 顺序上先给推理口径（版本 / 尺度 / 输入尺寸），闸门与地面那一段由 locationReportLines 接在后面 ——
 * 装填侧的数字（点数 / 包围盒 / 地面）永远来自 panoramaToSplat，不在这里重复一份。
 * @param {object} run panoMoge 端点的应答体（null = 没跑过）
 * @returns {string[]}
 */
export function panoRunLines(run) {
  if (!run) return ['未跑过 MoGe：选一张等距柱状全景（.exr / .hdr / .png / .jpg），点「跑 MoGe 出点」'];
  if (!run.ok) return [`MoGe 未跑通：${run.error ?? '见服务端日志'}`];
  const r = run.report ?? {};
  const mb = ((r.bytes?.points ?? 0) / 1048576).toFixed(1);
  return [
    `MoGe ${r.version ?? '?'} ${r.metric ? '（米制头）' : '（锚点定尺）'} · ${run.reused ? '命中已有产物（未重推理）' : `推理 ${run.seconds ?? '?'}s`}`,
    `输入 ${Array.isArray(r.inputSourceSize) ? r.inputSourceSize.join('×') : '?'} → 推理 ${Array.isArray(r.inputSize) ? r.inputSize.join('×') : '?'}` +
      (r.maxDepthM ? ` · 深度上限 ${r.maxDepthM}m` : ''),
    `scale=${r.scale ?? '?'}${r.anchor ? ` · ${r.anchor}` : ''} · 天底锥 ${r.nadirConeDeg ?? '?'}°`,
    `点云 ${r.points ?? '?'}（有效像素 ${r.validPixels ?? '?'} · 远点丢弃 ${r.droppedFarPixels ?? 0}）· points.ply ${mb}MB`,
    `产物目录 ${run.slug}/ → 闸门与贴地见下`,
  ];
}

/**
 * @param {object} env
 * @param {object} env.toast 提示层
 * @param {object} env.stage locationStage（createLocationStage 的返回值）
 * @returns {object} 场地资产导入层 API（见文件末尾 return）
 */
export function createLocationImport({ toast = null, stage }) {
  let last = null; // { res, depth, label, stats, visFile }
  let lastError = null;

  const say = (msg) => toast?.show?.(msg);

  /**
   * 从一组文件装填场地。
   * @param {File[]|FileList} files 产物文件（meta.json + points.ply 必给；depth.exr / depth_vis.png 可选）
   * @param {object} [opts] { ground = true 贴地, rotationY = 0, pointSize, label }
   * @returns {Promise<object>} { ok, error, res, depth, stats, warn }
   */
  async function loadFromFiles(files, opts = {}) {
    const { slots, picked, ignored } = sortLocationFiles(files);
    if (!slots.meta || !slots.points) {
      const msg = `缺产物文件：要 meta.json + points.ply（收到 ${picked.length ? picked.join(', ') : '无'}${ignored.length ? `，忽略 ${ignored.length} 个非产物文件` : ''}）`;
      lastError = msg;
      say(msg);
      return { ok: false, error: msg, res: null, depth: null, stats: null, warn: [] };
    }
    let meta = null;
    try {
      meta = JSON.parse(await readFileText(slots.meta));
    } catch (err) {
      const msg = `meta.json 解析失败：${err.message}`;
      lastError = msg;
      return { ok: false, error: msg, res: null, depth: null, stats: null, warn: [] };
    }
    const plyBytes = await readFileBytes(slots.points);
    const res = panoramaToSplat(meta, plyBytes, { ground: opts.ground !== false, rotationY: opts.rotationY });
    lastError = res.ok ? null : (res.error ?? '闸门拒收');
    /* 深度图只用于体检与预览：解不出来不影响点云装填（如实报，不拦） */
    let depth = null;
    if (slots.depth) {
      try {
        const dz = decodeDepthExr(await readFileBytes(slots.depth), { loader: createDepthLoader() });
        depth = dz.ok
          ? { ok: true, width: dz.width, height: dz.height, channel: dz.channel, stats: depthGuard(dz.z, { width: dz.width, height: dz.height }) }
          : { ok: false, error: dz.error };
      } catch (err) {
        depth = { ok: false, error: String(err?.message ?? err) };
      }
    }
    const label = opts.label ?? slots.meta.name;
    if (!res.ok) {
      last = { res, depth, label, stats: null };
      say(`场地闸门拒收：${res.error ?? '见面板硬伤清单'}`);
      return { ok: false, error: res.error ?? '闸门拒收', res, depth, stats: null, warn: res.gate?.hard ?? [] };
    }
    const stg = stage.load(res, { label, ground: opts.ground !== false, pointSize: opts.pointSize });
    if (!stg.ok) {
      last = { res, depth, label, stats: null };
      say(`装填失败：${stg.error}`);
      return { ok: false, error: stg.error, res, depth, stats: null, warn: stg.hard ?? [] };
    }
    last = { res, depth, label, stats: stg.stats, visFile: slots.depthVis ?? null, imageFile: slots.image ?? null };
    return { ok: true, error: null, res, depth, stats: stg.stats, warn: stg.warn ?? [] };
  }

  /** 目录选择器（Chrome / Edge）：一次把产物目录里的文件捞出来 */
  async function pickDirectory() {
    if (typeof window?.showDirectoryPicker !== 'function') {
      const msg = '本浏览器没有目录选择器（Chrome / Edge 支持）：请点「选产物文件」一次多选 meta.json + points.ply';
      say(msg);
      return { ok: false, error: msg, files: [] };
    }
    const dir = await window.showDirectoryPicker({ mode: 'read' });
    const files = [];
    for await (const entry of dir.values()) {
      if (entry.kind !== 'file' || !slotOfFileName(entry.name)) continue;
      files.push(await entry.getFile());
    }
    return {
      ok: files.length > 0,
      error: files.length ? null : '目录里没有产物文件（要 meta.json / points.ply）',
      files,
      name: dir.name,
    };
  }

  /* ── 「选全景图 → 跑 MoGe 出点」（闭环那一头） ── */
  let pano = {
    probed: false,
    ready: false,
    offline: false,
    reason: '',
    hint: '',
    versions: [],
    defaultVersion: null,
    blocked: {},
    cuda: null,
    python: '',
    maxBytes: 0,
    pointCaps: PANO_POINT_CAPS,
  };
  let panoRun = null; // 最近一次推理应答

  /**
   * 探测本机 MoGe 端点（面板打开时跑一次，结果决定按钮可用性与版本下拉）。
   * 为什么必须认 `service` 字段：构建产物里 SPA 兜底对任意路径回 200 + index.html，
   * 只判 status 会把 HTML 当探测成功（与 propImport / photo3d 面板同一道验）。
   * @param {object} [opts] { force = false 重跑探针 }
   * @returns {Promise<object>} pano 状态
   */
  async function probePano(opts = {}) {
    try {
      const r = await fetch(`${PANO_MOGE_PING}${opts.force ? '?force=1' : ''}`, { cache: 'no-store' });
      const json = await r.json();
      if (json?.service !== PANO_MOGE_SERVICE) throw new Error('应答方不是 MoGe 端点（可能被 SPA 兜底页吃掉）');
      pano = {
        probed: true,
        ready: json.ready === true,
        offline: false,
        reason: json.reason ?? '',
        hint: json.offlineHint ?? PANO_MOGE_OFFLINE_HINT,
        versions: Array.isArray(json.versions) && json.versions.length ? json.versions : MOGE_VERSIONS,
        defaultVersion: json.defaultVersion ?? null,
        blocked: json.blocked && typeof json.blocked === 'object' ? json.blocked : {},
        cuda: json.cuda ?? null,
        python: json.python ?? '',
        maxBytes: json.caps?.maxBytes ?? 0,
        pointCaps: json.caps?.pointCaps ?? PANO_POINT_CAPS,
      };
    } catch (err) {
      pano = {
        ...pano,
        probed: true,
        ready: false,
        offline: true,
        reason: `端点探测失败：${err?.message ?? err}`,
        hint: PANO_MOGE_OFFLINE_HINT,
        versions: MOGE_VERSIONS,
        defaultVersion: null,
        blocked: {},
      };
    }
    return pano;
  }

  /**
   * 把服务端产物目录里的文件拉回来变成 File[]（喂给既有的 loadFromFiles）。
   * 拉装填与全景框选要用的五个槽位：meta.json / points.ply / depth.exr / depth_vis.png / image.jpg
   * （mask.png 装填与框选都不吃，22MB 的 PLY 已经够多了，不白拉；
   *   image.jpg 是全景框选面板的底图，1–3MB 值得拉）。
   * @param {string} url 产物目录的 GET 前缀（服务端应答里的 url）
   * @param {object[]} files 服务端给的产物清单
   * @returns {Promise<File[]>}
   */
  async function panoFetchArtifacts(url, files = []) {
    const want = ['meta', 'points', 'depth', 'depthVis', 'image'];
    const out = [];
    for (const slot of want) {
      const f = files.find((x) => x.slot === slot);
      if (!f?.file) continue;
      const r = await fetch(`${url}/${encodeURIComponent(f.file)}`, { cache: 'no-store' });
      if (!r.ok) throw new Error(`拉产物 ${f.file} 失败：HTTP ${r.status}`);
      const type =
        slot === 'meta' ? 'application/json'
        : slot === 'points' ? 'application/octet-stream'
        : slot === 'image' ? 'image/jpeg'
        : 'image/png';
      out.push(new File([await r.blob()], f.file, { type }));
    }
    return out;
  }

  /**
   * 一张全景 → 本机 MoGe → 产物 → 闸门 → 装填（界面闭环）。
   * 传字节用 File 本体（fetch 直接流式发原始字节，不走 base64 —— 512MB 的全景 base64 会胖 1/3）。
   * @param {File} file 全景文件（.exr / .hdr / .png / .jpg）
   * @param {object} [opts] { version = 探针给的可用米制档, anchorM, anchorPercentile, maxPoints, device, force, ground, rotationY, pointSize, label }
   * @returns {Promise<object>} { ok, error, run, loaded, stats }
   */
  async function runPanoFile(file, opts = {}) {
    if (!pano.probed) await probePano();
    if (!pano.ready) {
      const msg = pano.offline ? pano.hint : `本机 MoGe 不可用：${pano.reason || '探针没通过'}`;
      lastError = msg;
      say(msg);
      return { ok: false, error: msg, run: null, loaded: null, stats: null };
    }
    const q = new URLSearchParams({ file: file.name });
    /* 版本档：没点名就用探针给的默认档（本机可跑的米制档），点名了本机跑不了的档就地拒 ——
       不发全景字节、不付 8K 降采样那 30s，也不让人去读上游那句 Model version "v3" not found. */
    const options = panoVersionOptions(pano);
    const version = MOGE_VERSIONS.includes(opts.version)
      ? opts.version
      : (pano.defaultVersion ?? options[options.length - 1]);
    if (pano.ready && pano.versions.length && !pano.versions.includes(version)) {
      const msg =
        `本机 MoGe 跑不了 ${version} 档：${pano.blocked?.[version] ?? '探针说这档不可用'}` +
        `（本机可跑：${pano.versions.join(' / ')}）`;
      lastError = msg;
      say(msg);
      return { ok: false, error: msg, run: null, loaded: null, stats: null };
    }
    q.set('version', version);
    if (Number.isFinite(Number(opts.anchorM)) && Number(opts.anchorM) > 0) q.set('anchorM', String(Number(opts.anchorM)));
    if (Number.isFinite(Number(opts.anchorPercentile))) q.set('anchorPercentile', String(Number(opts.anchorPercentile)));
    if (Number.isFinite(Number(opts.maxPoints))) q.set('maxPoints', String(Number(opts.maxPoints)));
    if (opts.device) q.set('device', String(opts.device));
    if (opts.force === true) q.set('force', '1');
    let run = null;
    try {
      const r = await fetch(`${PANO_MOGE_RUN}?${q.toString()}`, { method: 'POST', body: file });
      const json = await r.json();
      if (json?.service !== PANO_MOGE_SERVICE) throw new Error('应答方不是 MoGe 端点（可能被 SPA 兜底页吃掉）');
      run = json;
      panoRun = json;
      if (!json.ok) {
        lastError = json.error ?? 'MoGe 未跑通';
        say(`MoGe 未跑通：${json.error ?? '见面板日志'}`);
        return { ok: false, error: json.error ?? 'MoGe 未跑通', run, loaded: null, stats: null };
      }
      const files = await panoFetchArtifacts(json.url, json.files);
      const loaded = await loadFromFiles(files, {
        ground: opts.ground !== false,
        rotationY: opts.rotationY,
        pointSize: opts.pointSize,
        label: opts.label ?? file.name,
      });
      return {
        ok: loaded.ok,
        error: loaded.error ?? null,
        run,
        loaded,
        stats: loaded.stats ?? null,
      };
    } catch (err) {
      const msg = `跑 MoGe 炸了：${err?.message ?? err}`;
      lastError = msg;
      panoRun = panoRun ?? { ok: false, error: msg };
      return { ok: false, error: msg, run: panoRun, loaded: null, stats: null };
    }
  }

  /** 深度预览图（depth_vis.png 的 objectURL；换产物时回收旧 URL，不漏内存） */
  let visUrl = null;
  async function depthVisUrl() {
    const f = last?.visFile;
    if (!f) return null;
    if (visUrl) URL.revokeObjectURL(visUrl);
    visUrl = URL.createObjectURL(f);
    return visUrl;
  }

  function clear() {
    stage.clear();
    last = null;
    lastError = null;
    if (visUrl) {
      URL.revokeObjectURL(visUrl);
      visUrl = null;
    }
  }

  function info() {
    const si = stage.info();
    return {
      loaded: !!last?.res?.ok,
      label: last?.label ?? '',
      stage: si,
      depth: last?.depth?.ok ? { width: last.depth.width, height: last.depth.height, channel: last.depth.channel, stats: last.depth.stats } : null,
      depthError: last?.depth?.error ?? null,
      lastError,
      pano,
      panoRun,
      panoLines: panoRunLines(panoRun),
      report: locationReportLines(last?.res ?? null, { depth: last?.depth, label: last?.label, groundOn: si.record?.groundShift !== 0 }),
    };
  }

  return {
    loadFromFiles,
    pickDirectory,
    probePano,
    runPanoFile,
    depthVisUrl,
    subject: () => stage.subject(),
    clear,
    info,
    get last() {
      return last;
    },
    get active() {
      return stage.active;
    },
    get calibration() {
      return stage.calibration;
    },
    setPointSize: (s) => stage.setPointSize(s),
    setVisible: (v) => stage.setVisible(v),
    setBoxVisible: (v) => stage.setBoxVisible(v),
    LOCATION_POINT_SIZES,
    LOCATION_POINT_SIZE,
  };
}




/**
 * 面板挂载（与导入道具面板同一套 DOM 约定：root 出结构，按钮在工具栏，互斥由 controls.js 盯 class）。
 * @param {object} o { root, btn, loc（createLocationImport 的返回值）, toast }
 * @returns {object} { refresh }
 */
export function mountLocationPanel({ root, btn, loc, toast = () => {} }) {
  const hasDir = typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';
  root.innerHTML = `
    <div class="loc-head">
      <span class="loc-title">场地资产（本机产物）</span>
      <span class="loc-meta" id="locImpCount">未载入</span>
    </div>
    <div class="loc-head">
      <button id="locImpDir" title="选 scripts/mogePanorama.py 的输出目录：一次拿齐 meta.json + points.ply + depth.exr + depth_vis.png（Chrome / Edge 支持）" style="${hasDir ? '' : 'display:none'}">选产物目录</button>
      <input type="file" id="locImpFile" accept="${LOCATION_ACCEPT}" multiple hidden />
      <button id="locImpPick" title="一次多选 meta.json + points.ply（要深度体检就连 depth.exr 一起选；要预览图就选 depth_vis.png）">选产物文件</button>
    </div>
    <div class="loc-head">
      <input type="file" id="locPanoFile" accept="${PANO_ACCEPT}" hidden />
      <button id="locPanoPick" title="选一张等距柱状全景（2:1 的 .exr / .hdr / .png / .jpg）—— 本机跑 MoGe 出点，不用先跑命令行">选全景图</button>
      <button id="locPanoRun" title="把全景字节发给本机 Python 跑 MoGe：产物落 pose-lib/inbox/locations/，再自动走同一道闸门装填（8K 全景约 1–3 分钟）">跑 MoGe 出点</button>
    </div>
    <div class="loc-grid">
      <label>MoGe
        <!-- 探测完成前是占位清单（默认 v2 = 米制头档）；probePanoUi 拿到应答后由 syncVerSel
             重建成「本机真跑得了」的档（本机没有 MoGe-3 时 v3 根本不出现在下拉里） -->
        <select id="locPanoVer" title="v2 / v3 自带米制头（直出米）；v1 无米制，必须给锚点。列表按本机 MoGe 探测结果生成">
          ${MOGE_VERSIONS.map((v) => `<option value="${v}"${v === 'v2' ? ' selected' : ''}>${v}</option>`).join('')}
        </select>
      </label>
      <label>锚点 m
        <input id="locPanoAnchor" type="number" step="0.1" min="0" placeholder="v1 必填" title="深度图中位（第 50 分位）处的真实米数：量一下相机正前方那面墙的距离。v2/v3 留空 = 用米制头" style="width:5.2em" />
      </label>
      <label>点数上限
        <select id="locPanoPts" title="Python 侧 --max-points 等步长抽稀（同一输入必得同一份点云）；装填侧还有一道 200000 上限">
          ${PANO_POINT_CAPS.map((p) => `<option value="${p}"${p === 700000 ? ' selected' : ''}>${(p / 10000).toFixed(0)}万</option>`).join('')}
        </select>
      </label>
      <label class="loc-check"><input id="locPanoForce" type="checkbox" /> 强制重跑</label>
    </div>
    <pre class="loc-report" id="locPanoStatus">全景 → MoGe：探测本机 Python 环境中…</pre>
    <div class="loc-grid">
      <label class="loc-check"><input id="locImpGround" type="checkbox" checked /> 贴地（地面 y→0）</label>
      <label>点大小
        <select id="locImpSize" title="点的屏幕大小随距离衰减（sizeAttenuation）；点太密调小，看不出形调大">
          ${LOCATION_POINT_SIZES.map((s) => `<option value="${s}"${s === LOCATION_POINT_SIZE ? ' selected' : ''}>${(s * 100).toFixed(1)}cm</option>`).join('')}
        </select>
      </label>
      <label>旋转 Y°
        <input id="locImpYaw" type="number" step="15" value="0" title="产物朝向与场景朝向不一致时用（180 = 整间房转过来）" />
      </label>
    </div>
    <div class="loc-head">
      <button id="locImpShow" title="点云显隐（只影响视口，导出参考图里一律不含房间）">点云：显</button>
      <button id="locImpBox" title="包围盒线框显隐（按产物的 bbox 画）">线框：显</button>
      <button id="locImpClear" title="摘掉点云与线框并释放显存（标定记录一并清，场景文件里就不再带场地主体）">清除</button>
    </div>
    <pre class="loc-report" id="locImpReport">${LOCATION_DIR_HINT}</pre>
    <img id="locImpVis" alt="深度预览（depth_vis.png）" style="display:none" />`;

  const $ = (id) => root.querySelector(`#${id}`);
  const fileInput = $('locImpFile');
  const dirBtn = $('locImpDir');
  const pickBtn = $('locImpPick');
  const showBtn = $('locImpShow');
  const boxBtn = $('locImpBox');
  const clearBtn = $('locImpClear');
  const groundBox = $('locImpGround');
  const sizeSel = $('locImpSize');
  const yawInput = $('locImpYaw');
  const reportEl = $('locImpReport');
  const countEl = $('locImpCount');
  const visEl = $('locImpVis');
  const panoFile = $('locPanoFile');
  const panoPickBtn = $('locPanoPick');
  const panoRunBtn = $('locPanoRun');
  const panoVerSel = $('locPanoVer');
  const panoAnchor = $('locPanoAnchor');
  const panoPtsSel = $('locPanoPts');
  const panoForce = $('locPanoForce');
  const panoStatusEl = $('locPanoStatus');
  /** toast 走「函数」口径（与 propImport / bodyImport 面板同一约定：controls.js 传 (msg) => toast.show(msg)） */
  const say = (msg) => toast(msg);
  /** 一趟只跑一份产物：1.4M 点的解析要几秒，跑的过程中按钮禁掉，不排队 */
  let busy = false;

  function setBusy(on) {
    for (const el of [dirBtn, pickBtn, clearBtn, showBtn, boxBtn, panoPickBtn, panoRunBtn]) {
      if (el) el.disabled = on;
    }
  }

  async function refreshVis() {
    const url = await loc.depthVisUrl();
    if (url) {
      visEl.src = url;
      visEl.style.display = '';
    } else {
      visEl.style.display = 'none';
      visEl.removeAttribute('src');
    }
  }

  function refresh() {
    const info = loc.info();
    reportEl.textContent = [...(info.panoLines ?? []), ...info.report].join('\n');
    countEl.textContent = info.loaded
      ? `${info.label} · ${info.stage.points?.vertexCount ?? 0} 点${info.depth ? ' · 深度已体检' : ''}`
      : info.lastError
        ? '闸门拒收'
        : '未载入';
    showBtn.textContent = `点云：${info.stage.visible ? '显' : '隐'}`;
    boxBtn.textContent = `线框：${info.stage.boxVisible ? '显' : '隐'}`;
    return refreshVis();
  }

  async function run(files, label) {
    if (busy) return;
    busy = true;
    setBusy(true);
    try {
      const r = await loc.loadFromFiles(files, {
        ground: groundBox.checked,
        rotationY: (Number(yawInput.value) || 0) * (Math.PI / 180),
        pointSize: Number(sizeSel.value),
        label,
      });
      if (!r.ok) say(`场地未载入：${r.error}`);
      await refresh();
    } catch (err) {
      reportEl.textContent = `载入炸了：${err?.message ?? err}`;
      toast(`场地载入炸了：${err?.message ?? err}`);
    } finally {
      busy = false;
      setBusy(false);
    }
  }

  pickBtn?.addEventListener('click', () => fileInput?.click());
  fileInput?.addEventListener('change', async () => {
    const files = Array.from(fileInput.files ?? []);
    fileInput.value = ''; // 允许同一份产物连选两次（改参数重跑）
    if (files.length) await run(files);
  });
  dirBtn?.addEventListener('click', async () => {
    const d = await loc.pickDirectory();
    if (!d.ok) {
      reportEl.textContent = d.error;
      return;
    }
    await run(d.files, d.name);
  });
  showBtn?.addEventListener('click', () => {
    const on = !loc.info().stage.visible;
    loc.setVisible(on);
    showBtn.textContent = `点云：${on ? '显' : '隐'}`;
  });
  boxBtn?.addEventListener('click', () => {
    const on = !loc.info().stage.boxVisible;
    loc.setBoxVisible(on);
    boxBtn.textContent = `线框：${on ? '显' : '隐'}`;
  });
  sizeSel?.addEventListener('change', () => {
    const s = loc.setPointSize(Number(sizeSel.value));
    toast(`点大小 ${(s * 100).toFixed(1)}cm`);
  });
  clearBtn?.addEventListener('click', () => {
    loc.clear();
    refresh();
    toast('场地已清除（点云与标定记录都摘掉，场景文件不再带场地主体）');
  });

  /* ── 「选全景图 → 跑 MoGe 出点」接线（闭环那一头） ── */
  /** 面板选中的全景文件：选了不自动跑 —— 一次推理 1–3 分钟，必须人点确认 */
  let panoPicked = null;

  /** 版本/锚点是否够跑一次（v1 无锚点 = 1:1 静默落地，服务端也会硬拒，界面先拦） */
  function panoParamsOk(st) {
    if (!st.ready || !panoPicked) return false;
    /* 本机跑不了的档不放行：探针说没有这档，点下去就是白付一次降采样 */
    if (st.versions?.length && !st.versions.includes(panoVerSel.value)) return false;
    if (panoVerSel.value === 'v1' && !(Number(panoAnchor.value) > 0)) return false;
    return true;
  }

  /**
   * 版本下拉按探针重建：只列本机跑得了的档。
   * 为什么必须重建：面板初版是写死的 v1/v2/v3 且默认选中 v3，而 MoGe-3 要 flex_gemm.nn ——
   * 本机装到 MoGe 2.x 时「默认档」本身就是跑不通的档（上游只报 Model version "v3" not found.）。
   * 选中值优先保用户已选；保不住用探针默认档（米制优先），再退到清单里第一个非 v1 档。
   * @param {object} st 探测状态
   */
  function syncVerSel(st) {
    const opts = panoVersionOptions(st);
    const prev = panoVerSel.value;
    const want = opts.includes(prev)
      ? prev
      : (st?.defaultVersion && opts.includes(st.defaultVersion)
        ? st.defaultVersion
        : (opts.find((v) => v !== 'v1') ?? opts[0]));
    panoVerSel.innerHTML = opts
      .map((v) => `<option value="${v}"${v === want ? ' selected' : ''}>${v}</option>`)
      .join('');
    panoVerSel.value = want;
  }

  function renderPanoStatus(st, extra = '') {
    const lines = [];
    if (!st.probed) {
      lines.push('全景 → MoGe：探测本机 Python 环境中…');
    } else if (st.ready) {
      lines.push(`本机 MoGe 就绪：${st.versions.join(' / ')}${st.cuda ? ` · CUDA ${st.cuda}` : ' · 无 CUDA（要用 --device cpu，慢一个量级）'}`);
      /* 跑不了的档要指名道姓说清为什么（v3 缺 flex_gemm.nn 时上游只报「版本不存在」，别让人去猜） */
      for (const v of MOGE_VERSIONS) {
        if (!(st.versions ?? []).includes(v) && st.blocked?.[v]) lines.push(`${v} 本机不可用：${st.blocked[v]}`);
      }
      lines.push(`解释器 ${st.python} · 上传上限 ${(st.maxBytes / 1048576).toFixed(0)}MB · 产物落 pose-lib/inbox/locations/`);
      lines.push(
        panoVerSel.value === 'v1'
          ? 'v1 无米制头：锚点必填（量一下相机正前方那面墙的距离，填「锚点 m」）'
          : `${panoVerSel.value} 自带米制头：锚点可留空（填了就是二次校准）`,
      );
    } else {
      lines.push(st.offline ? st.hint : `本机 MoGe 不可用：${st.reason}`);
      lines.push('「选产物目录 / 选产物文件」不受影响：命令行跑过的产物照样能装填');
    }
    if (panoPicked) lines.push(`已选全景：${panoPicked.name}（${(panoPicked.size / 1048576).toFixed(1)}MB）`);
    if (extra) lines.push(extra);
    panoStatusEl.textContent = lines.join('\n');
    panoRunBtn.disabled = !panoParamsOk(st) || busy;
  }

  async function probePanoUi(force = false) {
    panoStatusEl.textContent = '全景 → MoGe：探测本机 Python 环境中…';
    panoRunBtn.disabled = true;
    const st = await loc.probePano({ force });
    syncVerSel(st); // 探测完成才把版本下拉收成「本机真跑得了」的档
    renderPanoStatus(st);
    return st;
  }

  async function runPano() {
    if (busy || !panoPicked) return;
    busy = true;
    setBusy(true);
    const t0 = Date.now();
    const tick = setInterval(() => {
      reportEl.textContent = `${PANO_RUN_PROGRESS} 已 ${Math.round((Date.now() - t0) / 1000)}s…\n（本机 Python 在跑 MoGe，窗口没卡）`;
    }, 1000);
    try {
      const r = await loc.runPanoFile(panoPicked, {
        version: panoVerSel.value,
        anchorM: panoAnchor.value === '' ? undefined : Number(panoAnchor.value),
        maxPoints: Number(panoPtsSel.value),
        force: panoForce.checked === true,
        ground: groundBox.checked,
        rotationY: (Number(yawInput.value) || 0) * (Math.PI / 180),
        pointSize: Number(sizeSel.value),
      });
      if (!r.ok) say(`场地未载入：${r.error}`);
      await refresh();
      renderPanoStatus(loc.info().pano, r.ok ? null : r.error);
    } catch (err) {
      reportEl.textContent = `跑 MoGe 炸了：${err?.message ?? err}`;
      toast(`跑 MoGe 炸了：${err?.message ?? err}`);
    } finally {
      clearInterval(tick);
      busy = false;
      setBusy(false);
    }
  }

  panoPickBtn?.addEventListener('click', () => panoFile?.click());
  panoFile?.addEventListener('change', () => {
    const f = Array.from(panoFile.files ?? [])[0] ?? null;
    panoFile.value = ''; // 允许同一张全景连跑两次（改参数重跑）
    panoPicked = f;
    renderPanoStatus(loc.info().pano);
    if (f) toast(`已选全景 ${f.name}（${(f.size / 1048576).toFixed(1)}MB）：点「跑 MoGe 出点」开始推理`);
  });
  panoRunBtn?.addEventListener('click', () => runPano());
  panoVerSel?.addEventListener('change', () => renderPanoStatus(loc.info().pano));
  panoAnchor?.addEventListener('input', () => renderPanoStatus(loc.info().pano));

  btn?.addEventListener('click', () => {
    const open = root.classList.toggle('open');
    btn.textContent = open ? '场地：收' : '场地资产';
    if (open) {
      refresh();
      /* 打开面板才探测：探针要 import torch + 扫权重（秒级），不该在页面启动时白跑 */
      if (!loc.info().pano.probed) probePanoUi();
    }
  });

  return { refresh, probePanoUi, runPano };
}
