/**
 * pose.ts — 姿势面板（导演台）。
 *
 * 导演台也要能摆姿势：一屏 T  pose 的素体是摆不了镜头的。但摆法跟姿势页不同 ——
 * 姿势页是「一次一个人」，整场替换无所谓；导演台是**多角色场景**，`scene/apply` 会把
 * 场上其他人清掉，用不得。所以这里的套用是：取库条目场景文件里的**第一副 rig 主体**，
 * 经 `stage.applySubject` 只套到**当前素体**，不动别人。
 *
 * 姿势库 = 同步进数据根的 `/pose-lib/`（sync_pose_lib.ps1）；没同步时面板出指引，不报错。
 * 预览图取 clay 档（写实渲染那张），缺了依次退 skeleton / silhouette / depth。
 */
import { el, t, tf, toast } from "./ext";
import { onPopShow } from "./widgets";
import type { StageController } from "3d-pose-art";

/** 随包姿势库前缀（宿主伺服 <数据根>/pose/lib）。 */
const LIB_PREFIX = "/pose-lib";
/** 一页多少张卡片。 */
const POSE_PAGE_SIZE = 120;
/** 页码是布局偏好，落 localStorage。 */
const POSE_PAGE_KEY = "neo_studio_director_pose_page";
/** 卡片缩略图优先级，与姿势页 previewOf 同一条。 */
const PREVIEW_VARIANTS = ["clay", "skeleton", "silhouette", "depth"];

/** 库索引的一条（面板卡片与 agent 的 pose/list / pose/apply 共用这份形状）。 */
export interface LibEntry {
  id: string;
  label?: string;
  path?: string;
  people?: number;
  props?: number;
  groups?: string[];
  categories?: string[];
  tags?: string[];
  gender?: string;
  origin?: string;
  preview?: Record<string, string>;
  /** 质量标（scripts/poseQuality.mjs 启发式）：'stiff' = 极端关节多/僵硬，可被「隐藏低质」滤掉 */
  quality?: string;
  extremeJoints?: number;
  /** 实验库条目（未进索引的遗留场景文件，宿主 /director/pose/experimental 扫出） */
  experimental?: boolean;
}

/** 库的分组词表行（categories.json / index.json 同形：id + 中文名 + 组键）。 */
export interface PoseCategory {
  id: string;
  zh?: string;
  en?: string;
  group?: string;
}

export interface PoseIndex {
  entries: LibEntry[];
  categories: PoseCategory[];
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`http_${res.status}`);
  return (await res.json()) as T;
}

/** 库索引一次读全：没同步 / 坏索引落空表（面板出指引，agent 的 pose/list 回空）。 */
export async function loadPoseIndex(): Promise<PoseIndex> {
  try {
    const idx = await fetchJson<{ entries?: LibEntry[]; categories?: PoseCategory[] }>(`${LIB_PREFIX}/index.json`);
    return {
      entries: Array.isArray(idx.entries) ? idx.entries : [],
      categories: Array.isArray(idx.categories) ? idx.categories : [],
    };
  } catch {
    return { entries: [], categories: [] };
  }
}

/** 手动质量标侧车（宿主 /director/pose/quality）：{ id: 'stiff' }，清标即无键。 */
const QUALITY_MANUAL_URL = "/director/pose/quality";

export async function loadQualityManual(): Promise<Record<string, string>> {
  try {
    const res = await fetch(QUALITY_MANUAL_URL);
    if (!res.ok) return {};
    const data = (await res.json()) as unknown;
    return (data && typeof data === "object" && !Array.isArray(data) ? data : {}) as Record<string, string>;
  } catch {
    return {};
  }
}

/**
 * 库条目的第一副 rig 套到**当前素体**（不动场上其他人）——
 * 面板卡片点击与 agent 的 pose/apply 同一条腿。失败抛人读原因，不吞。
 * 场景文件按 path 缓存：连点同一张卡不重复 fetch（库内容静态，改库随 reload 失效）。
 */
const sceneCache = new Map<string, Record<string, any>>();

export async function applyLibEntry(stage: StageController, e: LibEntry): Promise<{ label: string }> {
  if (!e.path) throw new Error(t("这一条没有场景文件"));
  let file = sceneCache.get(e.path);
  if (!file) {
    file = await fetchJson<Record<string, any>>(`${LIB_PREFIX}/${e.path}`);
    sceneCache.set(e.path, file);
  }
  const rig = (Array.isArray(file.subjects) ? file.subjects : []).find((s) => s?.kind === "rig");
  if (!rig) throw new Error(t("这一条里没有骨架主体"));
  const r = stage.applySubject(rig as Record<string, any>, {
    view: null, applyView: false, applyRoot: false, ground: true,
  }) as { ok?: boolean; errors?: string[]; applied?: number } | null;
  if (!r?.ok) throw new Error(r?.errors?.[0] || t("姿势没套上（控制器未就绪）"));
  return { label: e.label || e.id };
}

export interface PosePanel {
  /** 侧弹层本体（chrome.popPanel 的产物）：page.ts 把它挂进版面；开关归 chrome */
  popEl: HTMLElement;
}

export function createPosePanel(stage: StageController, pop: HTMLElement, opts: { admin?: boolean } = {}): PosePanel {

  let entries: LibEntry[] = [];
  let manual: Record<string, string> = {};
  let pageIdx = 0;
  let groupKey = "";
  let poseModeOn = false;
  /* 管理态（#/director?admin=true）：点卡=选/取消，工具行出批量标/删；普通用户看不到这条腿 */
  const admin = opts.admin === true;
  const selected = new Set<string>();
  try { pageIdx = Math.max(0, parseInt(localStorage.getItem(POSE_PAGE_KEY) || "0", 10) || 0); } catch { /* 隐私模式 */ }

  const search = el("input", {
    class: "ns-director-prop-search",
    attrs: { type: "search", spellcheck: "false", placeholder: t("搜索姿势（名字 / 分组）") },
  }) as HTMLInputElement;
  const chips = el("div", { class: "ns-director-chips ns-director-prop-chips" });
  const meta = el("p", { class: "ns-director-prop-meta" });
  const grid = el("div", { class: "ns-director-prop-grid ns-pose-grid" });
  const pager = el("div", { class: "ns-director-prop-pager" });
  pager.hidden = true;
  const modeBtn = el("button", { class: "ns-director-btn", attrs: { type: "button" } }) as HTMLButtonElement;
  modeBtn.textContent = t("姿势模式：关");
  /* 质量 / 实验库的管理控件仅管理态出现：普通模式是干净库 */
  const toolChks: HTMLElement[] = [];
  const makeChk = (text: string): HTMLInputElement => {
    const input = el("input", { class: "ns-director-chk", attrs: { type: "checkbox" } }) as HTMLInputElement;
    const lbl = el("label", { class: "ns-director-chk-lbl", text }) as HTMLLabelElement;
    lbl.prepend(input);
    toolChks.push(lbl);
    return input;
  };
  const hideLowChk: HTMLInputElement | null = admin ? makeChk(t("隐藏低质（僵硬）")) : null;
  const onlyLowChk: HTMLInputElement | null = admin ? makeChk(t("只看低质（僵硬）")) : null;
  const expChk: HTMLInputElement | null = admin ? makeChk(t("实验库")) : null;
  let hideLow = false;
  let onlyLow = false;
  let showExp = false;
  let expLoaded = false;
  let experimental: LibEntry[] = [];
  if (hideLowChk) {
    hideLowChk.onchange = () => {
      hideLow = hideLowChk.checked;
      if (hideLow) onlyLow = onlyLowChk!.checked = false;
      pageIdx = 0; paintGrid();
    };
  }
  if (onlyLowChk) {
    onlyLowChk.onchange = () => {
      onlyLow = onlyLowChk.checked;
      if (onlyLow) hideLow = hideLowChk!.checked = false;
      pageIdx = 0; paintGrid();
    };
  }
  if (expChk) {
    expChk.onchange = () => {
      showExp = expChk.checked;
      pageIdx = 0;
      if (showExp && !expLoaded) void loadExperimental();
      paintGrid();
    };
  }

  /* 管理态工具行：批量标 / 取消标 / 删除（作用于选中的卡）；普通态不造这条腿 */
  let adminRow: HTMLElement | null = null;
  let delBtn: HTMLButtonElement | null = null;
  if (admin) {
    const mk = (text: string, fn: () => void): HTMLButtonElement => {
      const b = el("button", { class: "ns-director-btn", attrs: { type: "button" }, text }) as HTMLButtonElement;
      b.onclick = () => void fn();
      return b;
    };
    delBtn = mk(tf("删除选中（0）"), () => { void delSelected(); });
    adminRow = el("div", { class: "ns-director-prop-tools ns-director-admin" }, [
      mk(t("全选"), () => { for (const e of rows()) selected.add(e.id); paintGrid(); }),
      mk(t("清空选择"), () => { selected.clear(); paintGrid(); }),
      mk(t("标低质"), () => { void bulkMark("stiff"); }),
      mk(t("取消标"), () => { void bulkMark(""); }),
      delBtn,
      el("span", { class: "ns-director-admin-hint", text: t("管理态：勾卡片左上的勾 = 选，点卡片 = 套用；删除同删仓库 + 数据根（git 可回滚）") }),
    ]);
  }

  /* 搜索框原先钉在弹窗标题栏右侧（setTitlebarExtra）—— 侧弹层没有加塞位，进内容首行。 */
  pop.append(
    search,
    el("div", { class: "ns-director-prop-tools" }, [modeBtn, ...toolChks]),
    ...(adminRow ? [adminRow] : []),
    chips,
    meta,
    grid,
    pager,
  );

  async function action(name: string, args: Record<string, unknown> = {}): Promise<Record<string, any>> {
    const res = await stage.hostCommands.dispatch(name, args);
    if (!res.ok) throw new Error(res.error || t("画布动作被拒"));
    return (res.data as Record<string, any>) || {};
  }

  /** 卡片预览图：clay 最直观，缺了依次退；都没有就出「无预览」 */
  function previewOf(e: LibEntry): string {
    for (const k of PREVIEW_VARIANTS) {
      const v = e.preview?.[k];
      if (v) return `${LIB_PREFIX}/${String(v).replace(/^\/+/, "")}`;
    }
    return "";
  }

  /** 一次只留一扇弹层；套用是异步的，连点会排成一队，先锁控件 */
  async function run(fn: () => Promise<unknown>): Promise<void> {
    const gates: Array<HTMLButtonElement | HTMLInputElement> = [search, modeBtn];
    gates.forEach((n) => { n.disabled = true; });
    try { await fn(); } catch (e) { toast(tf("失败：{0}", (e as Error).message)); }
    gates.forEach((n) => { n.disabled = false; });
  }

  /** 把库条目的第一副 rig 套到当前素体（不动场上其他人）；共用腿在 applyLibEntry。
   *  套完主动标脏一帧：按需渲染下「只改骨骼不碰指针」没有别的脏源，
   *  不标画布停在旧帧（看着像套了一半）；超 120ms 把实耗报进 toast 便于排查。 */
  async function applyEntry(e: LibEntry): Promise<void> {
    const t0 = performance.now();
    const r = await applyLibEntry(stage, e);
    (stage as unknown as { invalidate?: () => void }).invalidate?.();
    const ms = Math.round(performance.now() - t0);
    toast(ms > 120 ? tf("已套用到当前素体：{0}（{1}ms）", r.label, ms) : tf("已套用到当前素体：{0}", r.label));
  }

  /** 生效质量标：手动标优先，落回启发式 */
  function effQuality(e: LibEntry): string {
    return manual[e.id] ?? e.quality ?? "";
  }

  /** 手动标切换：写宿主侧车（POST 回更新后的全表），成功后换本地表重画 */
  async function toggleMark(e: LibEntry): Promise<void> {
    const next = effQuality(e) === "stiff" ? "" : "stiff";
    try {
      const res = await fetch(QUALITY_MANUAL_URL, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: e.id, quality: next }),
      });
      const map = (await res.json()) as Record<string, string> & { error?: string };
      if (!res.ok) throw new Error(map?.error || `http_${res.status}`);
      manual = map;
      paintGrid();
    } catch (err) {
      toast(tf("标记失败：{0}", (err as Error).message));
    }
  }

  function card(e: LibEntry): HTMLElement {
    const url = previewOf(e);
    const pic = el("span", { class: "ns-director-prop-pic" });
    if (url) {
      const img = el("img", { class: "ns-director-prop-thumb", attrs: { src: url, alt: e.label || e.id, loading: "lazy" } }) as HTMLImageElement;
      img.onerror = () => img.replaceWith(el("span", { class: "ns-director-prop-noimg", text: t("无预览") }));
      pic.append(img);
    } else {
      pic.append(el("span", { class: "ns-director-prop-noimg", text: t("无预览") }));
    }
    const stiff = effQuality(e) === "stiff";
    const sel = selected.has(e.id);
    const badgeCls = "ns-director-prop-badge" + (admin ? " ns-director-prop-badge-b" : "");
    const apply = el("button", {
      class: "ns-director-prop-card" + (sel ? " ns-director-prop-card-sel" : ""),
      attrs: { type: "button", title: tf("套到当前素体：{0}", e.label || e.id) },
    }, [
      pic,
      el("span", { class: "ns-director-prop-label", text: e.label || e.id }),
      ...(stiff && admin
        ? [el("span", { class: `${badgeCls} ns-director-prop-badge-low`, attrs: { title: t("已标低质（手动或启发式）") }, text: t("僵硬") })]
        : []),
      ...(e.experimental
        ? [el("span", { class: badgeCls, attrs: { title: t("实验场景文件（未进索引，开发期翻看）") }, text: t("实验") })]
        : []),
    ]) as HTMLButtonElement;
    /* 两种模式点卡都=套用；管理态的选择走左上勾选框，选择不再劫持点击 */
    apply.onclick = () => void run(() => applyEntry(e));
    const chk = admin
      ? (el("input", { class: "ns-director-prop-cardchk", attrs: { type: "checkbox", "aria-label": tf("选择：{0}", e.label || e.id) } }) as HTMLInputElement)
      : null;
    if (chk) {
      chk.checked = sel;
      chk.onchange = () => {
        if (chk.checked) selected.add(e.id); else selected.delete(e.id);
        paintGrid();
      };
    }
    /* 手动标钮叠在卡片右上：悬停才露出（已标常亮）；仅管理态有 */
    const mark = admin
      ? (el("button", {
          class: "ns-director-prop-mark" + (stiff ? " ns-director-prop-mark-on" : ""),
          attrs: { type: "button", "aria-pressed": String(stiff), title: stiff ? t("取消低质标记") : t("标为低质（僵硬）") },
          text: t("低质"),
        }) as HTMLButtonElement)
      : null;
    if (mark) mark.onclick = () => void toggleMark(e);
    return el("div", { class: "ns-director-prop-cardwrap" }, [apply, ...(chk ? [chk] : []), ...(mark ? [mark] : [])]);
  }

  function rows(): LibEntry[] {
    const q = search.value.trim().toLowerCase();
    const base = showExp ? entries.concat(experimental) : entries;
    let all = groupKey ? base.filter((e) => (e.groups || []).includes(groupKey)) : base;
    if (onlyLow) all = all.filter((e) => effQuality(e) === "stiff");
    else if (hideLow) all = all.filter((e) => effQuality(e) !== "stiff");
    return q ? all.filter((e) => `${e.label} ${e.id} ${(e.groups || []).join(" ")}`.toLowerCase().includes(q)) : all;
  }
  function savePage(): void {
    try { localStorage.setItem(POSE_PAGE_KEY, String(pageIdx)); } catch { /* 隐私模式 */ }
  }

  function paintPager(pages: number): void {
    if (pages <= 1) { pager.hidden = true; pager.replaceChildren(); return; }
    pager.hidden = false;
    const idx: number[] = [];
    const push = (p: number) => { if (p >= 0 && p < pages && !idx.includes(p)) idx.push(p); };
    push(0); push(1); push(2);
    push(pageIdx - 1); push(pageIdx); push(pageIdx + 1);
    push(pages - 3); push(pages - 2); push(pages - 1);
    idx.sort((a, b) => a - b);
    const kids: Node[] = [];
    let prev = -2;
    for (const p of idx) {
      if (p > prev + 1) kids.push(el("span", { class: "ns-director-prop-dots", text: "…" }));
      const cur = p === pageIdx;
      const b = el("button", {
        class: "ns-director-btn ns-director-prop-page" + (cur ? " ns-director-prop-page-on" : ""),
        attrs: { type: "button", ...(cur ? { "aria-current": "page" } : {}) },
        text: String(p + 1),
      }) as HTMLButtonElement;
      b.onclick = () => { pageIdx = p; savePage(); paintGrid(); };
      kids.push(b);
      prev = p;
    }
    pager.replaceChildren(...kids);
  }

  function paintGrid(): void {
    const all = showExp ? entries.concat(experimental) : entries;
    const hit = rows();
    const pages = Math.max(1, Math.ceil(hit.length / POSE_PAGE_SIZE));
    pageIdx = Math.min(pageIdx, pages - 1);
    const slice = hit.slice(pageIdx * POSE_PAGE_SIZE, (pageIdx + 1) * POSE_PAGE_SIZE);
    // 分组 chip：按条目 groups 数出来，一件没有的组不出
    const counts = new Map<string, number>();
    for (const e of all) for (const g of e.groups || []) counts.set(g, (counts.get(g) || 0) + 1);
    const groups = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([key, n]) => ({ key, label: `${key}（${n}）` }));
    chips.replaceChildren(
      ...[{ key: "", label: tf("全部分组（{0}）", all.length) }, ...groups].map(({ key, label }) => {
        const on = key === groupKey;
        const b = el("button", {
          class: "ns-director-chip" + (on ? " ns-director-chip-on" : ""),
          attrs: { type: "button", title: label, "aria-pressed": String(on) },
          text: label,
        }) as HTMLButtonElement;
        b.onclick = () => { groupKey = key; pageIdx = 0; savePage(); paintGrid(); };
        return b;
      }),
    );
    grid.replaceChildren(...(slice.length
      ? slice.map(card)
      : [el("p", { class: "ns-director-prop-blank", text: all.length ? t("姿势库里没有匹配的条目") : t("姿势库未同步：跑 tools\\sync_pose_lib.ps1 后刷新") })]));
    paintPager(pages);
    meta.textContent = tf("{0} 条姿势 · 第 {1}/{2} 页", all.length, pageIdx + 1, pages);
    if (delBtn) delBtn.textContent = tf("删除选中（{0}）", selected.size);
  }

  /** 姿势模式的真值以舞台为准：面板只是它的镜子，别自己记一套（hostState 里有 poseMode） */
  function syncMode(): void {
    poseModeOn = stage.hostState().poseMode === true;
    modeBtn.textContent = poseModeOn ? t("姿势模式：开") : t("姿势模式：关");
    modeBtn.classList.toggle("ns-director-dock-btn-on", poseModeOn);
  }

  modeBtn.onclick = () => void run(async () => {
    await action("posemode/set", { on: !poseModeOn });
    syncMode();
  });
  search.oninput = () => { pageIdx = 0; paintGrid(); };

  /** 库索引 + 手动质量标一次读全：没同步 / 坏索引落空，面板出指引 */
  async function loadIndex(): Promise<void> {
    const [idx, m] = await Promise.all([loadPoseIndex(), loadQualityManual()]);
    entries = idx.entries;
    manual = m;
    paintGrid();
  }

  /** 实验库（未进索引的遗留场景文件）：勾上才拉，开发期翻看用；拉过就不重复问 */
  async function loadExperimental(): Promise<void> {
    try {
      const res = await fetch("/director/pose/experimental");
      if (!res.ok) return;
      const data = (await res.json()) as { entries?: LibEntry[] };
      experimental = (Array.isArray(data.entries) ? data.entries : []).map((e) => ({ ...e, experimental: true }));
      expLoaded = true;
      paintGrid();
    } catch {
      /* 拉失败留空表，不挡主库 */
    }
  }

  /** 批量标 / 取消标低质：逐条 POST 侧车（管理页选卡量可控），完事回读再画 */
  async function bulkMark(quality: string): Promise<void> {
    const ids = [...selected];
    if (!ids.length) { toast(t("没选卡片")); return; }
    try {
      for (const id of ids) {
        const res = await fetch(QUALITY_MANUAL_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id, quality }),
        });
        if (!res.ok) throw new Error(`http_${res.status}`);
      }
      manual = await loadQualityManual();
      toast(tf("已更新 {0} 条标记", ids.length));
      paintGrid();
    } catch (e) {
      toast(tf("标记失败：{0}", (e as Error).message));
    }
  }

  /** 删除选中条目：宿主仓库 + 数据根同删；删完回读索引 / 手标 / 实验库 */
  async function delSelected(): Promise<void> {
    const ids = [...selected];
    if (!ids.length) { toast(t("没选卡片")); return; }
    if (!window.confirm(tf("删除 {0} 条姿势？场景 + 预览同删仓库与数据根（git 可回滚）", ids.length))) return;
    try {
      const res = await fetch("/director/pose/delete", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      const data = (await res.json()) as { removed?: string[]; error?: string };
      if (!res.ok) throw new Error(data.error || `http_${res.status}`);
      selected.clear();
      toast(tf("已删 {0} 条", (data.removed || []).length));
      await loadIndex();
      if (expLoaded) await loadExperimental();
    } catch (e) {
      toast(tf("删除失败：{0}", (e as Error).message));
    }
  }

  /** 开侧弹层：先对一次模式真值、重画一页、再读库索引（与旧弹窗 open() 同语义） */
  onPopShow(pop, () => { syncMode(); paintGrid(); void loadIndex(); });

  return { popEl: pop };
}