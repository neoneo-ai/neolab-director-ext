/**
 * props.ts — 道具面板（导演台）。
 *
 * UI 直接照姿势页那一套搬过来（卡片网格 + 分类 chip + 页码条 + 场上道具清单）：
 * 两个扩展共用一个弹窗外壳与同一套视觉，导演台不另发明一套。
 * 分工是定的：**姿势页管摆「人」**，**导演台管摆「镜头与物件」** —— 道具属于「场上摆了什么」，归这边。
 *
 * 与姿势页那版的差别只在 plumbing：那边控件经 ctx 打给 iframe 里的桥，
 * 这边直调 `stage.hostCommands.dispatch`（3d-pose-art 的 HOST_ACTIONS）：
 * prop/list · prop/add · prop/ground · prop/remove。
 * 道具表只有舞台 meta/list 那一份，面板不复刻定义。
 *
 * 预览图取 `public/models/props/` 下那一批（注册表 preview 字段 / 内置道具的约定名），
 * 经 `stage.assetUrl()` 拼到宿主伺服的资源基上（/director-models/ → 库 public/）。
 */
import { el, t, tf, toast } from "./ext";
import type { StageController, StageMetaRow } from "3d-pose-art";

/**
 * meta/list 的 props 行。库给的键名叫 **propKey**（propKit.js 的 listPropOptions），
 * 不是 key —— 早先按 key 读，每一行都落成空串：卡片标签照显（label 在），
 * 但 addProp 拿到空 key 报「缺少道具 key」，内置道具的预览约定名也永远拼不出来。
 * 这里在边界上归一：propKey 原样留着，另补一个 key 给面板内部用。
 */
interface PropOption extends StageMetaRow {
  propKey: string;
}

/** 道具卡片一页 120 件：页码是布局偏好，落 localStorage，重开停在同一页。 */
export const PROP_PAGE_SIZE = 120;
export const PROP_PAGE_KEY = "neo_studio_director_prop_page";

/** 道具分类 chip 的档位：meta/list 每条道具项的 source 就是前两档。 */
export const PROP_SOURCE_ROWS = [
  { key: "builtin", label: t("程序化") },
  { key: "glb", label: t("注册表") },
  { key: "cloud", label: t("云端") },
];

/** 一件道具落在哪一档：本机那批看 meta/list 每条的 source。 */
export function propSourceOf(choice: { source?: string; cloud?: boolean } | null): string {
  if (choice?.cloud) return "cloud";
  const source = String(choice?.source || "");
  return PROP_SOURCE_ROWS.some((r) => r.key === source) ? source : "";
}

/** 道具分类 chip 的条数从整张道具表数出来；一件没有的档不出这一颗。 */
export function propSourceRows(
  choices: { source?: string; cloud?: boolean }[],
): { key: string; label: string }[] {
  const counts = new Map<string, number>();
  for (const c of choices || []) {
    const key = propSourceOf(c);
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  const hits = PROP_SOURCE_ROWS.filter((r) => counts.get(r.key));
  if (!hits.length) return [];
  return [{ key: "", label: tf("全部分类（{0}）", (choices || []).length) },
    ...hits.map((r) => ({ key: r.key, label: `${r.label}（${counts.get(r.key)}）` }))];
}

/** 道具显示名归一：label 带全角括号后缀时，括号前的名字也算同一个名字。 */
export function propChoiceName(text: unknown): string {
  return String(text ?? "").trim().toLowerCase()
    .replace(/[（(].*?[)）]\s*$/, "")
    .replace(/\s+/g, "");
}

/**
 * 自由填写的道具名 → 舞台认的 propKey（内置 `builtin:chair`、注册表 `glb:arrow.glb`）。
 * 认四种写法：全 key、裸 id（chair / arrow.glb）、中文 label（椅子 / 细剑）。
 */
export function resolvePropChoice(input: string, options: StageMetaRow[]): string | null {
  const full = propChoiceName(input);
  if (!full) return "";
  const q = full.replace(/\.glb$/, "");
  const rows = Array.isArray(options) ? options : [];
  const keyOf = (r: StageMetaRow): string => String(r.key ?? "");
  const bareOf = (r: StageMetaRow): string =>
    propChoiceName(keyOf(r).replace(/^(builtin|glb):/, "")).replace(/\.glb$/, "");
  const hit = rows.find((r) => propChoiceName(keyOf(r)) === full)
    || rows.find((r) => propChoiceName(r.label) === full)
    || rows.find((r) => bareOf(r) === q);
  return hit ? keyOf(hit) : null;
}

/** 道具的一页：页码从 1 起，越界页出空。 */
export function propPage<T>(items: T[], page: number, pageSize = PROP_PAGE_SIZE): T[] {
  const start = Math.max(0, (Math.max(1, page) - 1) * pageSize);
  return items.slice(start, start + pageSize);
}

export interface PropsPanel {
  /** 弹窗外壳本体：page.ts 拿它给工具条钮点亮暗（paintDockModal） */
  modal: LibraryModal;
  /** 弹窗外壳的 DOM：由 page.ts 挂进版面（不挂上 open() 什么都看不见） */
  modalEl: HTMLElement;
  open(): void;
  close(): void;
  isOpen(): boolean;
  /** 道具变动则重问一次 prop/list */
  refresh(): Promise<void>;
}

export function createPropsPanel(
  stage: StageController,
  makeModal: (opts: { storageKey: string; scope: string }) => LibraryModal,
  hooks?: { onAdded?: () => void },
): PropsPanel {
  const modal = makeModal({ storageKey: "neo_studio_director_propmodal", scope: "director" });

  let choices: PropOption[] = [];
  let pageIdx = 0;
  let sourceKey = "";
  let pickedProp = "";
  try { pageIdx = Math.max(0, parseInt(localStorage.getItem(PROP_PAGE_KEY) || "0", 10) || 0); } catch { /* 隐私模式读不到偏好就从第一页开 */ }

  const search = el("input", {
    class: "ns-director-prop-search",
    attrs: { type: "search", spellcheck: "false", placeholder: t("搜索道具（名字 / 云端）") },
  }) as HTMLInputElement;
  const propName = el("input", {
    class: "ns-director-prop-name",
    attrs: { type: "text", spellcheck: "false", placeholder: t("道具名（例：椅子 · 回车添加）") },
  }) as HTMLInputElement;
  const chips = el("div", { class: "ns-director-chips ns-director-prop-chips" });
  const meta = el("p", { class: "ns-director-prop-meta" });
  const grid = el("div", { class: "ns-director-prop-grid" });
  const pager = el("div", { class: "ns-director-prop-pager" });
  pager.hidden = true;
  const onStage = el("div", { class: "ns-director-prop-added" });

  const groundBtn = el("button", { class: "ns-director-btn", attrs: { type: "button" } }) as HTMLButtonElement;
  groundBtn.textContent = t("落地");
  const removeBtn = el("button", { class: "ns-director-btn", attrs: { type: "button" } }) as HTMLButtonElement;
  removeBtn.textContent = t("删道具");

  /* 行序照姿势页：名字行、分类 chip 行、数量行、一页卡片、页码条、动作行、场上道具清单 */
  modal.setContent(el("div", { class: "ns-director-proppane" }, [
    el("div", { class: "ns-director-prop-tools" }, [propName]),
    chips,
    meta,
    grid,
    pager,
    el("div", { class: "ns-director-row" }, [groundBtn, removeBtn]),
    el("div", { class: "ns-director-prop-added" }, [
      el("div", { class: "ns-director-head", text: t("场上道具") }),
      onStage,
    ]),
  ]));
  modal.setTitlebarExtra(search);

  /** 一次动作：hostCommands 的 {ok:false, error} 在这变成异常，调用处只写成功路径 */
  async function action(name: string, args: Record<string, unknown> = {}): Promise<Record<string, any>> {
    const res = await stage.hostCommands.dispatch(name, args);
    if (!res.ok) throw new Error(res.error || t("画布动作被拒"));
    return (res.data as Record<string, any>) || {};
  }
  /** 一次动作期间锁住面板控件：动作是异步的，连点会在舞台里排成一队 */
  async function run(fn: () => Promise<unknown>): Promise<void> {
    const gates: Array<HTMLButtonElement | HTMLInputElement> = [search, propName, groundBtn, removeBtn];
    gates.forEach((n) => { n.disabled = true; });
    try { await fn(); } catch (e) { toast(tf("失败：{0}", (e as Error).message)); }
    gates.forEach((n) => { n.disabled = false; });
  }

  /** 卡片的预览图地址：注册表 preview 是道具目录里的相对路径；内置道具按 preview/builtin-<id>.png 约定名取 */
  function previewUrl(c: StageMetaRow): string {
    const builtinId = c.key.startsWith("builtin:") ? c.key.slice("builtin:".length) : "";
    const rel = c.preview || (builtinId ? `preview/builtin-${builtinId}.png` : "");
    if (!rel) return "";
    return stage.assetUrl(`/models/props/${rel.replace(/^\/+/, "")}`);
  }

  function card(c: StageMetaRow): HTMLButtonElement {
    const url = previewUrl(c);
    const pic = el("span", { class: "ns-director-prop-pic" });
    if (url) {
      const img = el("img", {
        class: "ns-director-prop-thumb", attrs: { src: url, alt: c.label, loading: "lazy" },
      }) as HTMLImageElement;
      // 图不在仓库里就在卡片里说，不挂一张坏图
      img.onerror = () => img.replaceWith(el("span", { class: "ns-director-prop-noimg", text: t("无预览") }));
      pic.append(img);
    } else {
      pic.append(el("span", { class: "ns-director-prop-noimg", text: t("无预览") }));
    }
    const node = el("button", {
      class: "ns-director-prop-card",
      attrs: { type: "button", title: tf("点到画布上：{0}", c.label), "data-prop-key": c.key },
    }, [
      pic,
      el("span", { class: "ns-director-prop-label", text: c.label }),
      ...(c.cloud ? [el("span", { class: "ns-director-prop-badge", text: t("云端") })] : []),
    ]) as HTMLButtonElement;
    node.onclick = () => void run(() => addChoice(c.key));
    return node;
  }

  /** 搜索框与分类 chip 当前筛出来的那批：卡片、页码条与「搜索回车」共用这一份 */
  function rows(): StageMetaRow[] {
    const q = search.value.trim().toLowerCase();
    const all = sourceKey ? choices.filter((c) => propSourceOf(c) === sourceKey) : choices;
    return q ? all.filter((c) => `${c.label} ${c.key}`.toLowerCase().includes(q)) : all;
  }
  function savePage(): void {
    try { localStorage.setItem(PROP_PAGE_KEY, String(pageIdx)); } catch { /* 隐私模式写不进偏好，页码本次有效就够 */ }
  }

  /** 页码条：首页三颗、当前页前后各一颗、末页三颗，中间空档用省略号接上；一页装得下就整条不出 */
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

  /** 道具表一页卡片：搜索与分类 chip 一次重画卡片、chip、页码条与数量行，四者同一份筛选结果 */
  function paintGrid(): void {
    const all = choices;
    const hit = rows();
    const pages = Math.max(1, Math.ceil(hit.length / PROP_PAGE_SIZE));
    pageIdx = Math.min(pageIdx, pages - 1);
    const slice = propPage(hit, pageIdx + 1);
    chips.replaceChildren(...propSourceRows(all).map(({ key, label }) => {
      const on = key === sourceKey;
      const b = el("button", {
        class: "ns-director-chip" + (on ? " ns-director-chip-on" : ""),
        attrs: { type: "button", title: label, "aria-pressed": String(on) },
        text: label,
      }) as HTMLButtonElement;
      b.onclick = () => {
        sourceKey = key;
        pageIdx = 0;   // 换分类就是换了一批东西：带着上一页的偏移进新列表会落在空档上
        savePage();
        paintGrid();
      };
      return b;
    }));
    grid.replaceChildren(...(slice.length
      ? slice.map(card)
      : [el("p", { class: "ns-director-prop-blank", text: t("道具表里没有匹配的道具") })]));
    paintPager(pages);
    meta.textContent = tf("{0} 件道具 · 第 {1}/{2} 页", all.length, pageIdx + 1, pages);
  }

  /** 一件道具上画布：propKey 是舞台认的那一条（内置 builtin:chair / 注册表 glb:arrow.glb） */
  async function addChoice(key: string): Promise<void> {
    const hit = choices.find((c) => c.key === key);
    if (!hit) throw new Error(t("道具表里没有这一件"));
    await action("prop/add", { key });
    pickedProp = key;
    paintGrid();
    await refresh();
    toast(tf("已放上道具：{0}", hit.label));
    hooks?.onAdded?.();
  }

  /** 场上道具一行一件：落点写在行上（面板不猜坐标，舞台算完报回来） */
  function paintOnStage(data: Record<string, any>): void {
    const items = (data.items as { id: string; label?: string; attach?: { bone?: string }; position?: number[] }[]) || [];
    if (!items.some((it) => it.id === pickedProp)) pickedProp = items[0]?.id || "";
    onStage.replaceChildren(...(items.length
      ? items.map((it) => {
        const where = it.attach?.bone
          ? tf("挂在 {0}", it.attach.bone)
          : (Array.isArray(it.position)
            ? `(${Number(it.position[0]).toFixed(2)}, ${Number(it.position[2]).toFixed(2)})`
            : t("未挂载"));
        const rowEl = el("div", {
          class: "ns-director-prop-item" + (it.id === pickedProp ? " ns-director-prop-item-on" : ""),
          attrs: { title: it.id },
        }, [el("span", { text: `${it.label || it.id} · ${where}` })]) as HTMLButtonElement;
        rowEl.onclick = () => { pickedProp = it.id; void refresh(); };
        return rowEl;
      })
      : [el("div", { class: "ns-director-prop-blank", text: t("场上没有道具") })]));
  }

  const refresh = (): Promise<void> => action("prop/list").then(paintOnStage)
    .catch((e: Error) => toast(tf("道具列表失败：{0}", e.message)));

  /** 开道具弹窗：先按当前清单重画一页再开壳；同一条钮再点一次就是关 */
  function open(): void {
    if (modal.isOpen()) { modal.close(); return; }
    paintGrid();
    modal.open(t("道具"));
    void refresh();
  }

  search.oninput = () => { pageIdx = 0; paintGrid(); };
  /* 回车即添加（不点任何按钮）：搜索框回车加筛出来的第一件，道具名框回车按名字解析 */
  search.onkeydown = (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const hit = rows()[0];
    if (!hit) { toast(t("道具表里没有匹配的道具")); return; }
    void run(() => addChoice(hit.key));
  };
  propName.onkeydown = (e) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    const typed = propName.value.trim();
    propName.value = "";   // 一次性输入：写完就清，下一发不覆盖上一发
    if (!typed) { toast(t("道具名还空着：写 椅子 / 桌子 / 剑 这类名字再回车")); return; }
    const key = resolvePropChoice(typed, choices);
    if (!key) {
      toast(tf("道具表里没有「{0}」：可输入 椅子 / 桌子 / 剑 这类名字（共 {1} 项），或点一张卡片", typed, choices.length));
      return;
    }
    void run(() => addChoice(key));
  };
  groundBtn.onclick = () => void run(async () => {
    if (!pickedProp) { toast(t("先选一个道具")); return; }
    await action("prop/ground", { id: pickedProp });
    await refresh();
  });
  removeBtn.onclick = () => void run(async () => {
    if (!pickedProp) { toast(t("先选一个道具")); return; }
    await action("prop/remove", { id: pickedProp });
    pickedProp = "";
    await refresh();
  });

  return {
    modal, modalEl: modal.el, open,
    close: () => modal.close(),
    isOpen: () => modal.isOpen(),
    /** 道具表来自 meta/list：面板不复刻定义，开页时问一次就够 */
    refresh: async () => {
      const m = await action("meta/list");
      choices = ((m.props as PropOption[]) || []).map((p) => ({ ...p, key: String(p.propKey ?? "") }));
      paintGrid();
      return refresh();
    },
  };
}