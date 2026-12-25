/**
 * pose.ts — 姿势面板（导演台）。
 *
 * 导演台也要能摆姿势：一屏 T  pose 的素体是摆不了镜头的。但摆法跟姿势页不同 ——
 * 姿势页是「一次一个人」，整场替换无所谓；导演台是**多角色场景**，`scene/apply` 会把
 * 场上其他人清掉，用不得。所以这里的套用是：取库条目场景文件里的**第一副 rig 主体**，
 * 经 `stage.applySubject` 只套到**当前素体**，不动别人。
 *
 * 姿势库 = 同步进数据根的 `/pose-lib/`（sync_pose_lib.ps1）；没同步时弹窗出指引，不报错。
 * 预览图取 clay 档（写实渲染那张），缺了依次退 skeleton / silhouette / depth。
 */
import { el, t, tf, toast } from "./ext";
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

/**
 * 库条目的第一副 rig 套到**当前素体**（不动场上其他人）——
 * 面板卡片点击与 agent 的 pose/apply 同一条腿。失败抛人读原因，不吞。
 */
export async function applyLibEntry(stage: StageController, e: LibEntry): Promise<{ label: string }> {
  if (!e.path) throw new Error(t("这一条没有场景文件"));
  const file = await fetchJson<Record<string, any>>(`${LIB_PREFIX}/${e.path}`);
  const rig = (Array.isArray(file.subjects) ? file.subjects : []).find((s) => s?.kind === "rig");
  if (!rig) throw new Error(t("这一条里没有骨架主体"));
  const r = stage.applySubject(rig as Record<string, any>, {
    view: null, applyView: false, applyRoot: false, ground: true,
  }) as { ok?: boolean; errors?: string[]; applied?: number } | null;
  if (!r?.ok) throw new Error(r?.errors?.[0] || t("姿势没套上（控制器未就绪）"));
  return { label: e.label || e.id };
}

export interface PosePanel {
  /** 弹窗外壳本体：page.ts 拿它给工具条钮点亮暗 */
  modal: LibraryModal;
  modalEl: HTMLElement;
  open(): void;
  close(): void;
  isOpen(): boolean;
}

export function createPosePanel(
  stage: StageController,
  makeModal: (opts: { storageKey: string; scope: string }) => LibraryModal,
): PosePanel {
  const modal = makeModal({ storageKey: "neo_studio_director_posedmodal", scope: "director" });

  let entries: LibEntry[] = [];
  let pageIdx = 0;
  let groupKey = "";
  let poseModeOn = false;
  try { pageIdx = Math.max(0, parseInt(localStorage.getItem(POSE_PAGE_KEY) || "0", 10) || 0); } catch { /* 隐私模式 */ }

  const search = el("input", {
    class: "ns-director-prop-search",
    attrs: { type: "search", spellcheck: "false", placeholder: t("搜索姿势（名字 / 分组）") },
  }) as HTMLInputElement;
  const chips = el("div", { class: "ns-director-chips ns-director-prop-chips" });
  const meta = el("p", { class: "ns-director-prop-meta" });
  const grid = el("div", { class: "ns-director-prop-grid" });
  const pager = el("div", { class: "ns-director-prop-pager" });
  pager.hidden = true;
  const modeBtn = el("button", { class: "ns-director-btn", attrs: { type: "button" } }) as HTMLButtonElement;
  modeBtn.textContent = t("姿势模式：关");

  modal.setContent(el("div", { class: "ns-director-proppane" }, [
    el("div", { class: "ns-director-prop-tools" }, [modeBtn]),
    chips,
    meta,
    grid,
    pager,
  ]));
  modal.setTitlebarExtra(search);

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

  /** 把库条目的第一副 rig 套到当前素体（不动场上其他人）；共用腿在 applyLibEntry */
  async function applyEntry(e: LibEntry): Promise<void> {
    const r = await applyLibEntry(stage, e);
    toast(tf("已套用到当前素体：{0}", r.label));
  }

  function card(e: LibEntry): HTMLButtonElement {
    const url = previewOf(e);
    const pic = el("span", { class: "ns-director-prop-pic" });
    if (url) {
      const img = el("img", { class: "ns-director-prop-thumb", attrs: { src: url, alt: e.label || e.id, loading: "lazy" } }) as HTMLImageElement;
      img.onerror = () => img.replaceWith(el("span", { class: "ns-director-prop-noimg", text: t("无预览") }));
      pic.append(img);
    } else {
      pic.append(el("span", { class: "ns-director-prop-noimg", text: t("无预览") }));
    }
    const node = el("button", {
      class: "ns-director-prop-card",
      attrs: { type: "button", title: tf("套到当前素体：{0}", e.label || e.id) },
    }, [
      pic,
      el("span", { class: "ns-director-prop-label", text: e.label || e.id }),
    ]) as HTMLButtonElement;
    node.onclick = () => void run(() => applyEntry(e));
    return node;
  }

  function rows(): LibEntry[] {
    const q = search.value.trim().toLowerCase();
    const all = groupKey ? entries.filter((e) => (e.groups || []).includes(groupKey)) : entries;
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
    const all = entries;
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

  function open(): void {
    if (modal.isOpen()) { modal.close(); return; }
    syncMode();
    paintGrid();
    modal.open(t("姿势"));
    void loadIndex();
  }

  /** 库索引一次读全：没同步 / 坏索引落空，弹窗出指引 */
  async function loadIndex(): Promise<void> {
    const idx = await loadPoseIndex();
    entries = idx.entries;
    paintGrid();
  }

  return {
    modal, modalEl: modal.el, open,
    close: () => modal.close(),
    isOpen: () => modal.isOpen(),
  };
}