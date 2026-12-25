/**
 * 姿势库面板（出厂库 pose-lib/ + 本地库 pose-lab/ 的 UI 视图）。
 *
 * 面板只读合并索引（`/pose-index.json`）+ 写走 dev 中间件（`/__pose-lib/*`，见 vite.config.js）：
 * 浏览器不能直接改磁盘，所以「保存到库 / 从库删除」必须经过 dev 服务端点；
 * 写入与删除只作用于本地库，出厂条目在 UI 上收掉删除按钮（写端点同样硬拒）。
 * `vite build` 产物里中间件与两库都不存在，面板自动降级为「库不可用」空态，
 * 线上部署不会暴露本地文件。
 */

import {
  LIB_GROUPS,
  LIB_EMPTY_HINT,
  LIB_ORIGIN_LABEL,
  assignGroup,
  entryFileName,
  entryUrlBase,
  entryWritable,
  entriesByGroup,
  filterIndex,
  fetchLibIndex,
  fetchLibScene,
} from '../pose/poseLibrary.js';
import { SCENE_FILE_EXT, hashSceneFile } from '../pose/sceneFile.js';
import { GENDER_BASE, GENDER_LABEL } from '../pose/poseGender.js';

const LIB_API = '/__pose-lib';
const LIB_SERVICE = 'pose-lib';
const WRITE_HINT = '库写入不可用：pose-lib 写端点只在 npm run dev 里存在（构建产物不带本地库）';

/** 缩略图：优先骨架预览（OpenPose 风格最能表达姿态意图），退化到剪影 / 深度，最后用来源图 */
function thumbOf(entry) {
  const p = entry?.preview;
  /* 照片 → 3D 的姿态没有自渲染预览时，用入库的参考图（sourceImage = inbox/photos/<id>.png）兜底 */
  return p?.clay ?? p?.skeleton ?? p?.silhouette ?? p?.depth ?? entry?.sourceImage ?? null;
}

/**
 * 写请求（保存到库 / 删除）。
 * 只判 HTTP 状态码不够：构建产物 + SPA 兜底服务器对任意路径都回 200 的 index.html，
 * 必须确认应答体是 JSON 且带 service 标识，才敢说「写端点活着」——
 * 否则 UI 会报「已存入库」，而磁盘上什么都没发生。
 * @param {string} path     /write | /delete
 * @param {object} body     请求体
 * @param {()=>void} [unavailable] 判定「没有写端点」时回调（面板据此切只读）
 */
async function libRequest(path, body, unavailable = () => {}) {
  let res;
  try {
    res = await fetch(LIB_API + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch {
    unavailable();
    throw new Error(WRITE_HINT);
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
  if (!data || data.service !== LIB_SERVICE) {
    unavailable();
    throw new Error(res.ok ? WRITE_HINT : `HTTP ${res.status}`);
  }
  if (!res.ok || data.ok === false) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/**
 * @param {object} p
 * @param {HTMLElement} p.root  面板容器
 * @param {(file:object, entry:object|null)=>boolean|object|Promise} p.onApply  打开场景文件（整场覆盖：素体裁齐、道具先清后加）
 * @param {(metaIn:object)=>object|null} p.currentSceneFile  取当前整场场景文件（库里唯一的存储单位）
 * @param {()=>{skeleton:string,silhouette:string,depth:string}|null} p.currentPreviews  当前姿态的预览图 dataURL
 * @param {(id:string)=>object|null} [p.currentSource]  当前姿态的来源元数据 → meta.source（例：照片估点 → photo3d）
 * @param {(id:string)=>Array<{path:string,content:string,base64?:boolean}>} [p.currentFiles]  随姿态一起入库的附加文件（例：参考图进 inbox/）
 * @param {(msg:string)=>void} [p.toast]
 */
export function createLibraryPanel({
  root,
  onApply,
  currentSceneFile,
  currentPreviews = () => null,
  currentSource = null,
  currentFiles = null,
  reportApply = true,
  toast = () => {},
}) {
  root.innerHTML = `
    <div class="lib-head">
      <span class="lib-title">姿势库</span>
      <select id="libGroupSel" title="按归并分组 / 分类筛选"></select>
      <select id="libGenderSel" title="按人形性别筛选（这场挂哪具基座）"></select>
      <select id="libOriginSel" title="按来源筛选：预设库只读，本地库可写">
        <option value="">全部来源</option>
        <option value="lib">预设（只读）</option>
        <option value="lab">本地（可写）</option>
      </select>
      <input id="libSearch" type="search" placeholder="搜索名称 / 分类 / 标签" />
      <button id="libReload" title="重新读取合并索引（预设 + 本地）">刷新</button>
      <select id="libCell" title="缩略图密度：一屏想多看几张就选小图">
        <option value="s">小图</option>
        <option value="m" selected>中图</option>
        <option value="l">大图</option>
      </select>
      <button id="libMax" title="面板铺满画布可用区；右下角也能自己拖尺寸，选过的下次打开还记住">放大</button>
    </div>
    <div class="lib-save">
      <input id="libLabel" placeholder="姿势名称（例：侧坐扶手）" />
      <input id="libCats" placeholder="分类，逗号分隔（例：坐姿,沙发）" />
      <input id="libTags" placeholder="标签（可选）" />
      <button id="libSave" title="把当前姿态 + 预览图写进 pose-lab/（需 npm run dev）">存入库</button>
    </div>
    <div class="lib-meta" id="libMeta"></div>
    <div class="lib-body" id="libBody"></div>
  `;

  const $ = (id) => root.querySelector('#' + id);
  const groupSel = $('libGroupSel');
  const genderSel = $('libGenderSel');
  const originSel = $('libOriginSel');
  const search = $('libSearch');
  const meta = $('libMeta');
  const body = $('libBody');

  /* ── 面板尺寸与密度（用户要的「窗口放大、一屏多看几张」）────────────────
     默认 980×880（main.css），「放大」按钮一键铺满画布可用区，右下角拖拽自定尺寸，
     密度三档控制一屏几列。全部落 localStorage，下次开面板还是用户选过的那套。 */
  const UI_KEY = 'poseLibPanel.ui';
  const loadUi = () => {
    try {
      return JSON.parse(localStorage.getItem(UI_KEY) ?? '') ?? {};
    } catch {
      return {}; /* 隐私模式写不进就算了，面板照常能用 */
    }
  };
  const saveUi = (patch) => {
    try {
      localStorage.setItem(UI_KEY, JSON.stringify({ ...loadUi(), ...patch }));
    } catch { /* 同上 */ }
  };
  const ui = loadUi();
  const cellSel = $('libCell');
  const cellOf = (v) => (['s', 'm', 'l'].includes(v) ? v : 'm');
  const applyCell = (v) => {
    root.classList.remove('lib-cell-s', 'lib-cell-m', 'lib-cell-l');
    root.classList.add('lib-cell-' + cellOf(v));
  };
  cellSel.value = cellOf(ui.cell);
  applyCell(cellSel.value);
  cellSel.addEventListener('change', () => {
    applyCell(cellSel.value);
    saveUi({ cell: cellSel.value });
  });
  const maxBtn = $('libMax');
  const applyMax = (on) => {
    root.classList.toggle('lib-max', on);
    maxBtn.textContent = on ? '收起' : '放大';
  };
  if (ui.w && ui.h && !ui.max) {
    root.style.width = `${ui.w}px`;
    root.style.height = `${ui.h}px`;
  }
  applyMax(!!ui.max);
  maxBtn.addEventListener('click', () => {
    const on = !root.classList.contains('lib-max');
    if (on) {
      root.style.width = ''; /* inline 尺寸让位给 .lib-max 的铺满尺寸 */
      root.style.height = '';
    }
    applyMax(on);
    saveUi({ max: on });
  });
  /* 拖右下角改尺寸：只记「用户真拖过」的尺寸（否则 observe 的首帧会把 CSS 默认尺寸钉死在
     localStorage 里，以后改默认尺寸就没用了） */
  let dragged = false;
  let lastSize = null;
  let sizeTimer = 0;
  root.addEventListener('pointerdown', (ev) => {
    const r = root.getBoundingClientRect();
    if (r.right - ev.clientX <= 18 || r.bottom - ev.clientY <= 18) dragged = true;
  });
  new ResizeObserver(() => {
    if (!dragged || root.classList.contains('lib-max')) return;
    clearTimeout(sizeTimer);
    sizeTimer = setTimeout(() => {
      const w = Math.round(root.offsetWidth);
      const h = Math.round(root.offsetHeight);
      if (lastSize && Math.abs(lastSize.w - w) < 2 && Math.abs(lastSize.h - h) < 2) return;
      lastSize = { w, h };
      saveUi({ w, h, max: false });
    }, 250);
  }).observe(root);

  /* ── 大图预览（#libViewer）────────────────────────────────────────────
     卡片压到 170px 时缩略图只有 162px，脊椎弯没弯、手放哪完全看不出来；挑姿势要看的是大图。
     点缩略图开大图，←/→ 顺着当前筛选翻，预览里直接「打开场景」，不用退回卡片再点。 */
  let viewer = null;
  const viewerIds = [];
  let viewerIdx = 0;
  const viewerShow = (i) => {
    if (!viewerIds.length) return;
    viewerIdx = ((i % viewerIds.length) + viewerIds.length) % viewerIds.length;
    const entry = (index?.entries ?? []).find((x) => x.id === viewerIds[viewerIdx]);
    if (!entry) return;
    const v = viewer ??= document.createElement('div');
    if (!v.id) {
      v.id = 'libViewer';
      v.innerHTML = `
        <button class="lv-close" data-act="close" title="关闭（Esc）">✕ 关闭</button>
        <img class="lv-img" alt="" />
        <div class="lv-cap"></div>
        <div class="lv-tags"></div>
        <div class="lv-row">
          <button data-act="prev" title="上一张（←）">← 上一张</button>
          <button data-act="next" title="下一张（→）">下一张 →</button>
          <button data-act="apply">打开场景</button>
          <button data-act="download">下载</button>
          <span class="lv-idx"></span>
        </div>`;
      document.body.appendChild(v);
      v.addEventListener('click', async (ev) => {
        if (ev.target === v) return viewerClose(); /* 点背景关 */
        const btn = ev.target.closest('button[data-act]');
        if (!btn) return;
        const act = btn.dataset.act;
        if (act === 'close') return viewerClose();
        if (act === 'prev') return viewerShow(viewerIdx - 1);
        if (act === 'next') return viewerShow(viewerIdx + 1);
        const entry = (index?.entries ?? []).find((x) => x.id === viewerIds[viewerIdx]);
        if (!entry) return;
        if (act === 'apply') {
          try {
            const res = await onApply(await fetchLibScene(entry), entry);
            if (res && res.ok === false) toast(`打开场景失败：${(res.errors || []).join('；')}`);
            else toast(`已打开场景：${entryLabel(entry)}`);
            viewerClose(); /* 去看场景；姿势库面板保持开着，接着挑下一张 */
          } catch (err) {
            toast(`读取 ${entry.path} 失败：${err.message}`);
          }
          return;
        }
        if (act === 'download') {
          try {
            downloadScene(entry, entryLabel(entry));
          } catch (err) {
            toast(`读取 ${entry.path} 失败：${err.message}`);
          }
        }
      });
      document.addEventListener('keydown', (ev) => {
        if (!viewer?.classList.contains('open')) return;
        if (ev.key === 'Escape') return viewerClose();
        if (ev.key === 'ArrowLeft') {
          ev.preventDefault();
          viewerShow(viewerIdx - 1);
        }
        if (ev.key === 'ArrowRight') {
          ev.preventDefault();
          viewerShow(viewerIdx + 1);
        }
      });
    }
    v.querySelector('.lv-img').src = entry.thumb ? thumbUrl(entry.thumb) : '';
    v.querySelector('.lv-img').style.visibility = entry.thumb ? 'visible' : 'hidden';
    v.querySelector('.lv-cap').textContent = entryLabel(entry);
    v.querySelector('.lv-tags').textContent =
      `${(entry.categories || []).join('/') || '未分类'} · ` +
      `${entry.origin === 'lib' ? '预设' : '本地'} · ` +
      `${GENDER_LABEL[entry.gender] ?? '未标'} · 标签 ${(entry.tags || []).join(' ') || '无'}`;
    v.querySelector('.lv-idx').textContent = `${viewerIdx + 1} / ${viewerIds.length}`;
    v.classList.add('open');
  };
  const viewerClose = () => viewer?.classList.remove('open');
  const openViewer = (id) => {
    viewerIds.length = 0;
    for (const c of body.querySelectorAll('.lib-card')) viewerIds.push(c.dataset.id);
    const i = viewerIds.indexOf(id);
    if (i >= 0) viewerShow(i);
  };

  let index = null;
  let apiAvailable = null; // null = 未探测；false = 无 dev 写端点（构建产物）
  /** 写请求判定「没有写端点」：切只读并重绘（删除按钮收掉、库标成只读） */
  const markUnavailable = () => {
    if (apiAvailable !== false) {
      apiAvailable = false;
      render();
    }
  };

  /** 分类筛选值 → 卡片上显示的名字：categories.json 注册过就取中文名，没注册原样显示 */
  const catLabel = (v) => {
    const c = (index?.categories ?? []).find((x) => String(x.id) === String(v));
    return c ? c.zh || c.en || String(v) : String(v);
  };

  function renderGroupOptions() {
    const cats = index?.categories ?? [];
    const used = new Set((index?.entries ?? []).flatMap((e) => e.categories ?? []));
    groupSel.innerHTML =
      '<option value="">全部分组</option>' +
      LIB_GROUPS.filter((g) => (index?.groups ?? []).some((x) => x.key === g.key) || cats.some((c) => c.group === g.key))
        .map((g) => {
          const n = (index?.entries ?? []).filter((e) => (e.groups ?? []).includes(g.key)).length;
          return `<option value="${g.key}">${g.label}（${n}）</option>`;
        })
        .join('') +
      '<optgroup label="分类（pose-lib/categories.json）">' +
      cats
        .filter((c) => used.has(c.id) || cats.length <= 40)
        .map((c) => `<option value="cat:${c.id}">${c.zh || c.en}</option>`)
        .join('') +
      '</optgroup>';
    /* 性别筛列（基座分派结果：女 = 标准女基座，男 = 标准男，混合 = 女在前男在后）：
       标准库 646 条里女姿占三成，按性别筛是「挑一批女姿套标准女」的实际用法 */
    const entries = index?.entries ?? [];
    const GENDER_ORDER = ['female', 'male', 'mixed'];
    const hasGender = (g) => entries.some((e) => e.gender === g);
    const pickedGender = genderSel.value;
    genderSel.innerHTML =
      '<option value="">全部性别</option>' +
      GENDER_ORDER.filter(hasGender)
        .map((g) => {
          const n = entries.filter((e) => e.gender === g).length;
          return `<option value="${g}">${GENDER_LABEL[g]}（${n}）</option>`;
        })
        .join('');
    /* 重建选项后落回原筛选；一次都没筛过时默认停在页面默认基座那一档 —— GENDER_BASE.male 就是
       进页挂上的那具素体（src/pose/character.js 的 CHARACTERS 表首）。不这么落的后果：满库四成是
       女基座上的姿态，进页第一屏一半卡片对着当前素体套不上 */
    genderSel.value = [...genderSel.options].some((o) => o.value === pickedGender)
      ? pickedGender
      : hasGender(GENDER_BASE.male)
        ? GENDER_BASE.male
        : '';
  }

  function render() {
    const group = groupSel.value || '';
    const list = filterIndex(index, {
      q: search.value,
      group: group.startsWith('cat:') ? null : group || null,
      category: group.startsWith('cat:') ? group.slice(4) : null,
      gender: genderSel.value || null,
      origin: originSel.value || null,
    });
    const entries = index?.entries ?? [];
    const shipN = entries.filter((e) => e.origin === 'lib').length;
    const labN = entries.filter((e) => e.origin !== 'lib').length;
    meta.textContent = index
      ? `${index.count} 个姿势（预设 ${shipN} · 本地 ${labN}）· 显示 ${list.length}${
          apiAvailable === false ? ' · 构建模式下库只读' : ''
        }`
      : '';
    if (!index || !index.entries.length) {
      body.innerHTML = `<p class="lib-empty">${LIB_EMPTY_HINT}</p>`;
      return;
    }
    if (!list.length) {
      body.innerHTML = '<p class="lib-empty">没有匹配的姿势</p>';
      return;
    }
    body.innerHTML = entriesByGroup(list)
      .map(
        (g) => `
      <section class="lib-group">
        <h4>${g.label} <span>${g.items.length}</span></h4>
        <div class="lib-grid">${g.items.map(cardHTML).join('')}</div>
      </section>`,
      )
      .join('');
  }

  /** 预览图 URL 带索引生成时间做缓存穿透：重渲染必然重建索引，
   *  卡片不该拿着浏览器缓存里的旧素体图不放（基座换完看到的还是旧 silhouette 就是这个坑）。
   *  前缀按条目 origin 走 —— 出厂图在 /pose-lib，本地图在 /pose-lab。 */
  const libAsset = (entry, rel) =>
    `${entryUrlBase(entry)}/${rel}${index?.generatedAt ? `?v=${encodeURIComponent(String(index.generatedAt))}` : ''}`;

  const cardHTML = (e) => {
    const thumb = thumbOf(e);
    const img = thumb
      ? `<img src="${libAsset(e, thumb)}" alt="${esc(e.label)}" loading="lazy" />`
      : '<div class="lib-noimg">无预览</div>';
    /* 卡片必须写清「几个人 + 几个物体」：库里一张双人带椅子的卡和一张单人卡
       长得一模一样，点下去才知道（用户最烦这个） */
    const sceneBadge = `<span class="lib-scene" title="场景文件：打开整场（覆盖当前场景：素体裁齐 + 道具先清后加）">${Number(e.people) || 0}人${Number(e.props) ? ` · ${e.props}物` : ''}${e.gender ? ` · ${GENDER_LABEL[e.gender] ?? e.gender}` : ''}</span>`;
    /* 预设 / 本地一眼分清：预设卡片不可删，本地卡片是自己的数据（悬停说清落在哪个目录） */
    const originBadge = `<span class="lib-origin lib-origin-${e.origin === 'lib' ? 'ship' : 'lab'}" title="${
      e.origin === 'lib' ? '预设库 pose-lib/（随仓库分发，只读）' : '本地库 pose-lab/（本机数据，可写可删）'
    }">${LIB_ORIGIN_LABEL[e.origin === 'lib' ? 'lib' : 'lab']}</span>`;
    return `
      <article class="lib-card" data-id="${esc(e.id)}">
        ${img}
        <p class="lib-label" title="${esc(e.label)}">${sceneBadge}${originBadge}${esc(e.label)}</p>
        <p class="lib-tags">${[...new Set((e.categories ?? []).map((v) => catLabel(v)))].slice(0, 2).map(esc).join(' / ')}${e.source && e.source !== 'manual' ? ` · ${esc(e.source)}` : ''}</p>
        <div class="lib-actions">
          <button data-act="apply">打开场景</button>
          <button data-act="download">下载</button>
          ${apiAvailable === false || !entryWritable(e) ? '' : '<button data-act="delete">删除</button>'}
        </div>
      </article>`;
  };

  const esc = (s) =>
    String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);

  // ── 交互 ──
  async function refresh() {
    try {
      index = await fetchLibIndex();
    } catch (err) {
      index = null;
      meta.textContent = `读不到合并索引（${err.message}）`;
    }
    renderGroupOptions();
    render();
    return index;
  }

  groupSel.addEventListener('change', render);
  genderSel.addEventListener('change', render);
  originSel.addEventListener('change', render);
  search.addEventListener('input', render);
  $('libReload').addEventListener('click', () => {
    refresh();
    toast('已重新读取合并索引（预设 + 本地）');
  });

  body.addEventListener('click', async (e) => {
    /* 点缩略图 = 看大图（挑姿势靠图说话，卡片压小时这是唯一能看清脊椎的路径） */
    const thumb = e.target.closest('.lib-card img');
    if (thumb) {
      const id = e.target.closest('.lib-card')?.dataset.id;
      if (id) openViewer(id);
      return;
    }
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const card = e.target.closest('.lib-card');
    const id = card?.dataset.id;
    const entry = (index?.entries ?? []).find((x) => x.id === id);
    if (!entry) return;

    if (btn.dataset.act === 'apply') {
      try {
        const file = await fetchLibScene(entry);
        /* 打开是异步的（场景文件要等 GLB 道具加载），且要回报「几人 / 几物 / 警告」。
           reportApply=false 时面板不出声：由调用方（controls.js）出详细 toast。 */
        const res = await onApply(file, entry);
        if (!reportApply) return;
        if (res && res.ok === false) toast(`打开场景失败：${(res.errors || []).join('；')}`);
        else toast(`已打开场景：${entry.label}`);
      } catch (err) {
        toast(`读取 ${entry.path} 失败：${err.message}`);
      }
      return;
    }

    if (btn.dataset.act === 'download') {
      const file = await fetchLibScene(entry);
      const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
      const a = document.createElement('a');
      a.href = url;
      a.download = entryFileName(entry);
      a.click();
      URL.revokeObjectURL(url);
      return;
    }

    if (btn.dataset.act === 'delete') {
      if (!entryWritable(entry)) {
        toast('出厂库条目只读：pose-lib/ 随仓库分发，删除只作用于本地库 pose-lab/');
        return;
      }
      if (!window.confirm(`从本地库删除「${entry.label}」？（同时删除预览图，不可撤销）`)) return;
      try {
        const r = await libRequest('/delete', { id: entry.id }, markUnavailable);
        toast(`已删除：${entry.label}（库中剩 ${r.count} 个）`);
        await refresh();
      } catch (err) {
        toast(`删除失败：${err.message}`);
      }
    }
  });

  /**
   * 把当前整场写进本地库：场景文件 + 预览图 + 附加文件 → dev 中间件落盘 + reindex。
   * 来源与附加文件按「已生成的场景 id」解析（参考图的库内路径要用 id 命名，
   * 卡片才能按 sourceImage 伺服，见 poseLibrary.js 的 makeEntry）。
   * @param {object} metaIn { label, categories, tags, notes, preview, source?, files? }
   *   source / files 可以是值，也可以是 `(id) => …`（场景 id 生成后才能算的路径）
   */
  async function saveCurrent(metaIn = {}) {
    const label = String(metaIn.label || window.prompt('场景名称（例：双人格斗）', '') || '').trim();
    if (!label) return { ok: false, error: '未填写名称' };
    const categories = (metaIn.categories || '')
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    /* 元数据必须在导出时就给到导出器：场景文件的 integrity.hash 覆盖整份内容，
       落盘前只补 source/tags 这类非关键字段。 */
    const file = currentSceneFile({ ...metaIn, label, categories });
    if (!file) return { ok: false, error: '场景导出未接线' };
    const id = file.meta?.id ?? null;
    const src =
      (typeof metaIn.source === 'function' ? metaIn.source(id) : metaIn.source) ??
      (currentSource ? currentSource(id) : null) ??
      null;
    const extra =
      (typeof metaIn.files === 'function' ? metaIn.files(id) : metaIn.files) ??
      (currentFiles ? currentFiles(id) : []) ??
      [];
    file.meta = {
      ...file.meta,
      label,
      categories,
      tags: (metaIn.tags || '').split(/[,，]/).map((s) => s.trim()).filter(Boolean),
      notes: metaIn.notes || file.meta?.notes || src?.notes || '',
      /* 来源：调用方给的 > 姿态自带的 > manual。
         照片 → 3D 估出的姿态存盘时必须留 photo3d（含参考图与估点参数），不能一律刷成 manual。 */
      source: {
        ...(file.meta?.source ?? {}),
        ...(src ?? {}),
        type: src?.type ?? file.meta?.source?.type ?? 'manual',
      },
    };
    /* 场景文件的 integrity.hash 覆盖整份内容（含 meta）：存库时改了元数据必须重算，
       否则库里每张场景卡套用时都会带一条「文件被手改过」的假警告 */
    if (file.integrity) {
      file.integrity = { ...file.integrity, hash: hashSceneFile(file) };
    }
    const group = assignGroup(categories[0] ?? '');
    const files = [
      {
        path: `poses/${group}/${file.meta.id}${SCENE_FILE_EXT}`,
        content: JSON.stringify(file, null, 2),
      },
    ];
    const preview = metaIn.preview ?? null;
    for (const key of ['clay', 'skeleton', 'silhouette', 'depth']) {
      if (preview?.[key]) files.push({ path: `preview/${file.meta.id}.${key}.png`, content: preview[key], base64: true });
    }
    /* 附加文件（参考图等）由写端点按 pose-lab/ 相对路径校验落盘，库外路径会被拒（poseKit.assertLibRelPath） */
    for (const f of extra) {
      if (f?.path && f.content) files.push({ path: f.path, content: f.content, base64: f.base64 === true });
    }
    try {
      const r = await libRequest('/write', { files }, markUnavailable);
      apiAvailable = true;
      toast(`已存入库：${label}（库中 ${r.count} 个）`);
      await refresh();
      return { ok: true, ...r };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  $('libSave').addEventListener('click', async () => {
    const r = await saveCurrent({
      label: $('libLabel')?.value ?? '',
      categories: $('libCats')?.value ?? '',
      tags: $('libTags')?.value ?? '',
      preview: currentPreviews?.() ?? null,
    });
    if (!r.ok && r.error !== '未填写名称') toast(`保存失败：${r.error}`);
  });

  /** dev 中间件探测：应答体必须是本中间件的 JSON，构建产物里探测失败 → 面板降级为只读 */
  async function probeApi() {
    try {
      const r = await fetch(`${LIB_API}/ping`, { cache: 'no-store' });
      const data = await r
        .text()
        .then((t) => {
          try {
            return JSON.parse(t);
          } catch {
            return null;
          }
        })
        .catch(() => null);
      apiAvailable = r.ok && data?.ok === true && data?.service === LIB_SERVICE;
    } catch {
      apiAvailable = false;
    }
    return apiAvailable;
  }

  /* 必须先探完写端点再首屏渲染：卡片上的「删除」按钮取决于 apiAvailable，
     并发时会出现「构建产物里还挂着删除按钮」的假可用性 */
  const ready = probeApi().then(() => refresh()).then(() => true);

  return {
    ready,
    refresh,
    render,
    saveCurrent,
    get index() {
      return index;
    },
    get apiAvailable() {
      return apiAvailable;
    },
  };
}

