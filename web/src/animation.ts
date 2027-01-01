/**
 * animation.ts — 动画面板（导演台）：自然语言 → LLM 写节拍脚本 → timeline/script 展开 → 播放。
 *
 * 为什么这条路走得通：库的 timeline/scriptAnim 本就是「LLM 的动作意图 → 时间轴关键帧」的
 * 展开器 —— 模型只写动作名与几个参数（哪个动作、哪档镜头、缓动、move 目标坐标），展开过程
 * 确定性、认不出的动作丢掉并回报原因，不崩。这个面板把自然语言喂给 studio 的
 * /studio/llm/stream（task=chat + 自定义系统提示），收回一段 JSON，交给 timeline/script 展开播放。
 *
 * 同源可达：扩展页与宿主同源（/studio 恒代理），回环免 token —— 与 directorFetch 一样裸 fetch，
 * 不经 engine 客户端（注入面的 engine 是 unknown，且扩展的口径就是不 import studio 内部）。
 *
 * 根运动（move）：库侧 rootTrackAt 是旁路通道（与道具轨同纪律），这里只负责把带 move 的脚本
 * 送到 timeline/script；角色真的挪位由 stage.js 的 syncScriptRoot 跟播放头做。
 */
import { EXT, el, onPageLeave, t, tf, toast } from "./ext";
import { btn, group, onPopShow, row, sel } from "./widgets";
import { createMemberList } from "./members";
import { prepRefFrames } from "./camera";
import { rigProfile, type StageController } from "3d-pose-art";

/* ── 纯逻辑：词表 → 系统提示；模型回文 → beats 数组 ── */

/** motion/list 回包里这个面板要用的那几样（其余键不读）。 */
export interface ScriptVocab {
  motions: Array<{ key: string; label: string; group?: string }>;
  cameras: string[];
  easings: string[];
  maxBeats: number;
  maxSeconds: number;
  move: { maxRange: number };
}

/**
 * 系统提示：脚本 schema + 动作词表 + 约束。模型只写 JSON，程序直接解析播放 ——
 * 词表从 motion/list 现读，库改了动作清单提示跟着改，不在这里复刻一份。
 */
export function buildScriptSystem(v: ScriptVocab): string {
  const motionLines = (v.motions ?? []).map((m) => `${m.key}(${m.label})`).join("、");
  const maxRange = v.move?.maxRange ?? 30;
  const cameras = (v.cameras ?? []).join("/");
  const easings = (v.easings ?? []).join("/");
  return [
    "你是 3D 动画脚本作者。把用户的想法拆成一拍一拍的脚本（beats）。",
    "要求：",
    '1. 只输出一个 JSON 对象，不带 markdown 围栏、不带解释、不带标题：{"beats":[...]}',
    `2. 每拍这些键：action（中文动作名，给人看）；source（固定写 {"kind":"motion","key":"<动作key>"}）；seconds（0.2 到 ${v.maxSeconds} 的数）；easing（${easings} 选一个）；camera（${cameras} 选一个）；move（可选）。`,
    `3. move 是根运动（角色真的挪位）：{"to":[x,z],"facing":度数} —— 走到台面目标坐标 [x,z]（米，每轴 ±${maxRange} 以内）；facing 可选（度数，到达后面朝的方向）。不写 move 的拍原地做动作。`,
    `4. 动作 key 只能从这份清单里挑（key(中文名)）：${motionLines}`,
    `5. 把用户的中文动作词映射到清单里的 key；别造清单外的 key；最多 ${v.maxBeats} 拍，按想法写 2-6 拍。`,
    "6. 走路段配 source key=walk 并写 move，角色才会边走边挪位；只写 walk 不写 move 是原地踏步。",
    "7. 只输出 JSON。",
  ].join("\n");
}

/** 剥模型常包的围栏：```json … ``` 或裸 ``` … ```（与库侧 parseStoryboardShots 同口径）。 */
export function stripFences(text: string): string {
  const fenced = /^```[a-zA-Z]*\s*\n?([\s\S]*?)\n?\s*```$/.exec(text.trim());
  return fenced ? fenced[1].trim() : text.trim();
}

/**
 * 模型回文 → beats 数组：整份解析失败就取首 { 末 } / 首 [ 末 ] 再试一次（tolerate 前后带一句人话）；
 * 数组直接用，对象取 beats / timeline / segments；一条没有显式抛，不静默回落。
 */
export function extractBeats(text: string): unknown[] {
  const cleaned = stripFences(String(text ?? ""));
  let data: unknown;
  try {
    data = JSON.parse(cleaned);
  } catch {
    data = undefined;
    const os = cleaned.indexOf("{");
    const oe = cleaned.lastIndexOf("}");
    if (os >= 0 && oe > os) {
      try { data = JSON.parse(cleaned.slice(os, oe + 1)); } catch { data = undefined; }
    }
    if (data === undefined) {
      const as = cleaned.indexOf("[");
      const ae = cleaned.lastIndexOf("]");
      if (as >= 0 && ae > as) {
        try { data = JSON.parse(cleaned.slice(as, ae + 1)); } catch { data = undefined; }
      }
    }
    if (data === undefined) throw new Error(t("模型回文不是合法 JSON"));
  }
  if (Array.isArray(data)) return data;
  const obj = data as { beats?: unknown; timeline?: unknown; segments?: unknown };
  const beats = obj.beats ?? obj.timeline ?? obj.segments;
  if (!Array.isArray(beats) || !beats.length) throw new Error(t("脚本里没有 beats 数组"));
  return beats;
}

/* ── SSE：打 /studio/llm/stream 收正文（照 studio web engine.ts 的 streamLlm 手解） ── */

interface LlmFrame { text?: string; kind?: string; meta?: unknown }

/**
 * POST /studio/llm/stream，手写 SSE 解析（EventSource 发不出 POST），收集正文（kind≠thinking）交回。
 * 错误面照宿主：HTTP 4xx/5xx 抛带 code/status 的 Error；流里 [ERROR] 同抛；[DONE] 收尾。
 * onContent 每收到一段正文回调一次（累计字数），供界面显示「生成中」。
 */
export async function streamLlmScript(
  payload: Record<string, unknown>,
  onContent: (accumulated: string) => void,
): Promise<string> {
  let res: Response;
  try {
    res = await fetch("/studio/llm/stream", {
      method: "POST",
      body: JSON.stringify(payload),
      headers: { "Content-Type": "application/json", Accept: "text/event-stream" },
    });
  } catch (exc) {
    throw new Error(tf("服务不可达：{0}", String(exc)));
  }
  if (!res.ok || !res.body) {
    const body = (await res.json().catch(() => ({}))) as { error?: string; code?: string };
    const err = new Error(body.error || body.code || `http_${res.status}`) as Error & { code?: string; status?: number };
    err.code = body.code;
    err.status = res.status;
    throw err;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  let collected = "";
  const feed = (chunk: string): boolean => {
    for (const line of chunk.split("\n")) {
      const text = line.startsWith("data:") ? line.slice(5).trim() : "";
      if (!text) continue;
      if (text === "[DONE]") return false;
      if (text.startsWith("[ERROR]")) {
        const err = new Error(text.slice("[ERROR]".length).trim()) as Error & { code?: string };
        err.code = "llm_stream_failed";
        throw err;
      }
      try {
        const frame = JSON.parse(text) as LlmFrame;
        if (frame.meta) continue;
        const kind = frame.kind ?? "content";
        if (kind !== "thinking" && frame.text) {
          collected += frame.text;
          onContent(collected);
        }
      } catch { /* 半截帧：等下一批字节拼齐 */ }
    }
    return true;
  };
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += decoder.decode(value, { stream: true });
    let cut = buf.indexOf("\n\n");
    while (cut >= 0) {
      const keep = feed(buf.slice(0, cut));
      buf = buf.slice(cut + 2);
      if (!keep) { reader.cancel(); return collected; }
      cut = buf.indexOf("\n\n");
    }
  }
  if (buf.trim()) feed(buf);
  return collected;
}

/* ── 面板（侧弹层：chrome.popPanel 的一扇，不再是居中大弹窗） ── */

export interface AnimationPanel {
  /** 侧弹层本体（chrome.popPanel 的产物）：page.ts 把它挂进版面；
   *  dock 钮、Esc / 点外关闭、一次只开一扇都归 chrome，这里只铺控件。 */
  popEl: HTMLElement;
}

interface ScriptResult {
  seconds?: number;
  keys?: number;
  dropped?: Array<{ action: string; reason: string }>;
  playing?: boolean;
}

export function createAnimationPanel(stage: StageController, pop: HTMLElement): AnimationPanel {

  const hint = el("div", { class: "ns-director-anim-hint", text: t("读取 LLM 配置…") });
  const input = el("textarea", {
    class: "ns-director-anim-input",
    attrs: {
      spellcheck: "false",
      rows: "4",
      placeholder: t("描述你想要的动画。例：角色走到台心，挥挥手，再转身面向镜头"),
    },
  }) as HTMLTextAreaElement;
  const genBtn = el("button", { class: "ns-director-btn", attrs: { type: "button" } }) as HTMLButtonElement;
  genBtn.textContent = t("生成动画");
  const exportBtn = el("button", { class: "ns-director-btn", attrs: { type: "button" } }) as HTMLButtonElement;
  exportBtn.textContent = t("导出参考帧");
  const out = el("div", { class: "ns-director-anim-out" });

  /* ── 动作片段：原语或素体动画 → 可复用片段挂到当前角色（不必经 LLM；agent 走 motion/clip 同款）。
     周期动作默认循环（整周期无缝）；时长 / 速度可调。 ── */
  const clipFilter = el("select", { class: "ns-director-sel" }) as HTMLSelectElement;
  clipFilter.replaceChildren(
    Object.assign(document.createElement("option"), { value: "all", textContent: "全部" }),
    Object.assign(document.createElement("option"), { value: "primitive", textContent: "仅原语" }),
    Object.assign(document.createElement("option"), { value: "glb", textContent: "仅素体动画" }),
    Object.assign(document.createElement("option"), { value: "video", textContent: "仅视频导入" }),
  );
  const clipList = el("div", { class: "ns-director-clip-list" });
  let selectedClipKey = "";
  /* 秒 = 挂载时截断（只对原语片段有意义；素体动画时长跟动画自身）。
     倍速 / 循环不在这：片段组里那两颗挂载后就是死控件（倍速只烘进原语、循环只读挂载瞬间），
     全局活控制归下面播放块（倍速 / 循环改了立刻生效）。 */
  const secInput = el("input", { class: "ns-director-fov", attrs: { type: "number", min: "0.2", max: "12", step: "0.1", value: "1.1", title: t("挂载时播放秒数（仅原语片段）") } }) as HTMLInputElement;
  const secLbl = el("span", { class: "ns-director-clip-lbl", text: t("秒") });
  /* 秒只对原语片段有意义：选中素体/预烘片段时整行藏掉，别留个没用的框。
     行类自带 display:flex 会盖过 [hidden] 的 UA 规则，得用 style.display 压。 */
  const secRow = row(secLbl, secInput);
  secRow.style.display = "none";
  const clipBtn = el("button", { class: "ns-director-btn", attrs: { type: "button" } }) as HTMLButtonElement;
  clipBtn.textContent = t("挂到当前角色");
  const clipOut = el("div", { class: "ns-director-anim-out" });

  /** 动作条目缓存：key → { source, character?, baked? } —— addClip 时判断走原语还是 GLB 路径 */
  const motionMetaCache = new Map<string, { source?: string; character?: string; baked?: boolean }>();
  /** 完整词表（过滤前）—— clipFilter 切换时重新渲染 clipSel */
  let fullMotionList: Array<{ key: string; label: string; cycle?: boolean; cyclical?: boolean; source?: string; character?: string; group?: string; baked?: boolean }> = [];
  const MAX_MULTI_MEMBERS = 4;
  const MULTI_PERSON_SUFFIX = /_p(\d+)(?:_[A-Za-z0-9]+)*$/;
  const multiIndex = (key: string): number | null => {
    const m = MULTI_PERSON_SUFFIX.exec(key);
    return m ? Number(m[1]) : null;
  };
  const multiBase = (key: string): string | null => {
    const m = MULTI_PERSON_SUFFIX.exec(key);
    return m ? key.slice(0, -m[0].length) : null;
  };
  const multiVariant = (key: string): string | null => {
    const m = MULTI_PERSON_SUFFIX.exec(key);
    if (!m) return null;
    return m[0].replace(/^_p\d+/, "").replace(/_glb$/, "");
  };
  const isMultiPersonMeta = (key: string): boolean => {
    const meta = motionMetaCache.get(key);
    return !!meta && (meta.baked === true || meta.source === "glb");
  };
  /** 一组多人视频动作：同一个 base / 变体、带 `_p<i>` 后缀、至少两条。 */
  function multiGroupOf(key: string): { base: string; rows: typeof fullMotionList } | null {
    const base = multiBase(key);
    const variant = multiVariant(key);
    if (!base || variant === null || !isMultiPersonMeta(key)) return null;
    const rows = fullMotionList
      .filter((m) => multiBase(m.key) === base && multiVariant(m.key) === variant && isMultiPersonMeta(m.key))
      .sort((a, b) => (multiIndex(a.key) ?? 0) - (multiIndex(b.key) ?? 0));
    return rows.length > 1 ? { base, rows } : null;
  }
  type MultiLayoutItem = { index: number; key: string; x: number; z: number; rotationY: number; sortX: number };
  const multiLayoutCache = new Map<string, MultiLayoutItem[] | null>();
  async function loadMultiLayout(base: string): Promise<MultiLayoutItem[] | null> {
    if (multiLayoutCache.has(base)) return multiLayoutCache.get(base) ?? null;
    try {
      const res = await fetch(stage.assetUrl(`/motion/${base}.layout.json`));
      if (!res.ok) {
        multiLayoutCache.set(base, null);
        return null;
      }
      const data = await res.json();
      const items = Array.isArray(data?.items)
        ? data.items
          .map((i: Record<string, any>) => {
            const x = Number(i.x);
            const z = Number(i.z);
            const medianX = Number(i.medianX);
            return {
              index: Number(i.index) || 0,
              key: String(i.key ?? ""),
              x: Number.isFinite(x) ? x : 0,
              z: Number.isFinite(z) ? z : 0,
              rotationY: Number(i.rotationY ?? 0),
              sortX: Number.isFinite(medianX) ? medianX : x,
            };
          })
          .filter((i: MultiLayoutItem) => Number.isFinite(i.sortX))
          .sort((a: MultiLayoutItem, b: MultiLayoutItem) => a.sortX - b.sortX)
        : [];
      const out = items.length > 1 ? items : null;
      multiLayoutCache.set(base, out);
      return out;
    } catch {
      multiLayoutCache.set(base, null);
      return null;
    }
  }

  const clipChips = el("div", { class: "ns-director-chips" });
  let groupFilter = "";
  /** 组排序词表：与 clipRegistry GROUP_MAP 的值对齐；没登记的组排最后 */
  const GROUP_ORDER = ["移动", "待机", "手势", "头部", "坐姿", "舞蹈", "运动", "格斗", "射箭", "其他"];
  const groupRank = (g: string): number => {
    const i = GROUP_ORDER.indexOf(g);
    return i < 0 ? GROUP_ORDER.length : i;
  };
  const groupOf = (m: { group?: string }): string => (m.group && m.group !== "其他" ? m.group : "其他");

  /** 来源过滤（原语 / 素体）后的词表：chips 计数与列表共用 */
  function sourceFiltered(): typeof fullMotionList {
    const f = clipFilter.value;
    return fullMotionList.filter((m) => {
      if (f === "primitive") return !m.source || m.source === "primitive";
      if (f === "glb") return m.source === "glb";
      if (f === "video") return m.source === "video";
      return true;
    });
  }

  /** 类别标签（chips）：点组 = 只看该组；计数随来源过滤变 */
  function renderClipChips(): void {
    const base = sourceFiltered();
    const counts = new Map<string, number>();
    for (const m of base) counts.set(groupOf(m), (counts.get(groupOf(m)) ?? 0) + 1);
    const keys = [...counts.keys()].sort((a, b) => groupRank(a) - groupRank(b) || a.localeCompare(b, "zh"));
    const chips = [{ key: "", label: tf("全部（{0}）", base.length) }, ...keys.map((k) => ({ key: k, label: tf("{0}（{1}）", k, counts.get(k) ?? 0) }))];
    clipChips.replaceChildren(...chips.map(({ key, label }) => {
      const on = key === groupFilter;
      const b = el("button", {
        class: "ns-director-chip" + (on ? " ns-director-chip-on" : ""),
        attrs: { type: "button", title: label, "aria-pressed": String(on) },
        text: label,
      }) as HTMLButtonElement;
      b.onclick = () => { groupFilter = key; renderClipChips(); renderClipList(); };
      return b;
    }));
  }

  /** 播放钮字形统一同步：只有「选中且正在播」的那行显示 ⏸，其余一律 ▶。
   *  切换 / 暂停 / 停 / 重画都调它 —— 单点改一个钮会留下旧 ⏸ 残影。 */
  function syncPlayGlyphs(): void {
    for (const btn of clipList.querySelectorAll<HTMLButtonElement>(".ns-director-clip-play")) {
      btn.textContent = playing && btn.dataset.clipKey === selectedClipKey ? "⏸" : "▶";
    }
  }

  /** 展开列表（不再是下拉）：按组排序 + 组头分隔；点行 = 选中 + 直接挂到当前角色 */
  function renderClipList(): void {
    const filtered = sourceFiltered()
      .filter((m) => !groupFilter || groupOf(m) === groupFilter)
      .sort((a, b) => groupRank(groupOf(a)) - groupRank(groupOf(b)) || a.label.localeCompare(b.label, "zh"));
    const nodes: HTMLElement[] = [];
    let curGroup = "";
    const seenGroups = new Set<string>();
    for (const m of filtered) {
      const g = groupOf(m);
      if (g !== curGroup) {
        curGroup = g;
        nodes.push(el("div", { class: "ns-director-clip-head", text: g }));
      }
      /* 多人组只留一条：同 base + 变体的成员行折进首行（点它仍走 multiGroup 整组铺人挂载） */
      const grp = multiGroupOf(m.key);
      let rowLabel = m.label;
      if (grp) {
        const gid = `${grp.base}|${multiVariant(m.key) ?? ""}`;
        if (seenGroups.has(gid)) continue;
        seenGroups.add(gid);
        rowLabel = `${m.label.replace(/\s*#\d+\s*/, "")}（${grp.rows.length} 人）`;
      }
      /* 周期标记：原语用 cycle，GLB 用 cyclical */
      const isCyclical = m.cycle ?? m.cyclical ?? false;
      /* 来源标记：预烘包（baked）label 已是中文，不挂来源尾巴；GLB 素体动画显示素体名 */
      const sourceTag = !m.baked && m.source === "glb" && m.character ? `·${m.character}` : "";
      const isGlb = (m.source === "glb" || m.source === "video") && !!m.character;
      const pick = (btn: HTMLElement): void => {
        selectedClipKey = m.key;
        secRow.style.display = isGlb ? "none" : "";
        for (const n of clipList.children) n.classList.remove("ns-director-clip-on");
        btn.classList.add("ns-director-clip-on");
        syncPlayGlyphs();
      };
      /* 行内钮：选中行播放中 = ⏸（点它暂停当前播放）；否则 ▶ 挂上并播。点行身仍只挂不播 */
      const playBtn = el("button", {
        class: "ns-director-clip-play",
        attrs: { type: "button", title: t("播放 / 暂停当前片段") },
        text: "▶",
      }) as HTMLButtonElement;
      playBtn.dataset.clipKey = m.key;
      const rowBtn = el("div", {
        class: "ns-director-clip-row" + (m.key === selectedClipKey ? " ns-director-clip-on" : ""),
        attrs: { role: "button", tabindex: "0", title: m.key },
      }, [
        el("span", { class: "ns-director-clip-label", text: `${rowLabel}${sourceTag}${isCyclical ? "（循环）" : ""}` }),
        playBtn,
      ]) as HTMLElement;
      playBtn.onclick = (e) => {
        e.stopPropagation();
        if (playing && selectedClipKey === m.key) { void setPlaying(false); return; }
        pick(rowBtn);
        void (async () => { await addClip(m.key); await setPlaying(true); })();
      };
      rowBtn.onclick = () => { pick(rowBtn); void addClip(m.key); };
      nodes.push(rowBtn);
    }
    clipList.replaceChildren(...nodes);
    syncPlayGlyphs();
  }

  /* ── 成员列表：共用组件（members.ts）——场上角色逐行（● = 当前），行内换基座 / 显隐；
     多人组铺人、显隐、裁人之后都要 refresh 对账。 ── */
  const memberList = createMemberList(stage);

  /* 多人 → 单人：挂单人片段时裁回 1 人（保留当前角色）。只裁「多人组铺进来的」成员
     （lastGroupMemberIds）——手动「加角色」加的是用户有意摆的场，不动。
     removeMember 只删活动的那个，裁人得点 id。裁完对账成员列表。 */
  let lastGroupMemberIds = new Set<number>();
  function trimMembersToSingle(): void {
    try {
      const list = stage.memberTransforms();
      const keep = list.find((m) => m.active) ?? list[0];
      for (const m of list) {
        if (keep && m.id === keep.id) continue;
        if (!lastGroupMemberIds.has(m.id)) continue;
        stage.removeMemberById(m.id);
      }
    } catch { /* 未就绪：不动场 */ }
    memberList.refresh();
  }

  async function loadMotionVocab(): Promise<void> {
    try {
      const res = await stage.hostCommands.dispatch("motion/list");
      const v = res.data as { motions?: typeof fullMotionList } | undefined;
      if (!Array.isArray(v?.motions) || !v.motions.length) return;

      /* 缓存元数据：addClip 时读 */
      motionMetaCache.clear();
      for (const m of v.motions) {
        motionMetaCache.set(m.key, { source: m.source, character: m.character, baked: m.baked });
      }

      fullMotionList = v.motions;
      renderClipChips();
      renderClipList();
    } catch { /* 词表读不到：列表留空 */ }
  }

  clipFilter.addEventListener("change", () => { renderClipChips(); renderClipList(); });

  function clipArgsFor(key: string): Record<string, unknown> {
    const meta = motionMetaCache.get(key);
    const args: Record<string, unknown> = {};
    if ((meta?.source === "glb" || meta?.source === "video") && meta.character) {
      args.source = { kind: "glb", character: meta.character, key };
    } else {
      args.key = key;
      const seconds = Number(secInput.value);
      if (Number.isFinite(seconds) && seconds > 0) args.seconds = seconds;
    }
    return args;
  }

  async function addClipGroup(group: { base: string; rows: typeof fullMotionList }, primaryKey: string): Promise<boolean> {
    const layoutItems = await loadMultiLayout(group.base);
    const layoutByIndex = new Map<number, MultiLayoutItem>(
      (layoutItems ?? []).map((item) => [item.index, item]),
    );
    const sourceRows = [...group.rows].sort((a, b) => {
      const ax = layoutByIndex.get(multiIndex(a.key) ?? 0)?.sortX ?? (multiIndex(a.key) ?? 0);
      const bx = layoutByIndex.get(multiIndex(b.key) ?? 0)?.sortX ?? (multiIndex(b.key) ?? 0);
      return ax - bx;
    });
    const wanted = Math.min(sourceRows.length, MAX_MULTI_MEMBERS);
    const rows = sourceRows.slice(0, wanted);
    try {
      const members = await stage.setMembers(wanted);
      /* 本组铺进来的成员 id：切单人片段时只裁这批（手动「加角色」的不动） */
      lastGroupMemberIds = new Set(members.map((m) => Number(m.id)));
      const outLines: string[] = [];
      for (let i = 0; i < rows.length; i += 1) {
        const member = members[i];
        if (!member) continue;
        const row = rows[i];
        const meta = motionMetaCache.get(row.key);
        if (meta?.baked && !rigProfile(member.key).canonical.compatible) {
          await stage.switchCharacter("bodyMale").catch(() => undefined);
        }
        const layoutItem = layoutByIndex.get(multiIndex(row.key) ?? 0);
        if (layoutItem) {
          stage.setMemberTransform(member.id, {
            x: layoutItem.x,
            y: 0,
            z: layoutItem.z,
            rotationY: layoutItem.rotationY,
          });
        }
        stage.selectMember(member.id);
        const res = await stage.addMotionClip(clipArgsFor(row.key));
        if (!res) throw new Error(tf("挂不上片段：{0}", row.key));
        outLines.push(tf("{0} → 成员 {1}", row.label ?? row.key, i + 1));
      }
      if (layoutItems) stage.fitMembers();
      const primaryIdx = rows.findIndex((r) => r.key === primaryKey);
      if (primaryIdx >= 0 && members[primaryIdx]) stage.selectMember(members[primaryIdx].id);
      selectedClipKey = primaryKey;
      const secRow = clipList.querySelector<HTMLElement>(".ns-director-clip-on");
      if (secRow) {
        for (const n of clipList.children) n.classList.remove("ns-director-clip-on");
        secRow.classList.add("ns-director-clip-on");
      }
      const warning = group.rows.length > wanted ? tf("（场上限 {0} 人，本组取前 {0} 条）", MAX_MULTI_MEMBERS) : "";
      clipOut.replaceChildren(line(tf("已自动补齐到 {0} 人并挂上 {1} 条动作{2}", wanted, rows.length, warning), "ns-director-anim-line"));
      for (const text of outLines) clipOut.appendChild(line(text, "ns-director-anim-line"));
      memberList.refresh();
      void syncPlayback();
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      clipOut.replaceChildren(line(tf("多人动作自动挂失败：{0}", msg), "ns-director-anim-err"));
      memberList.refresh();
      return false;
    }
  }

  async function addClip(pickKey?: string): Promise<void> {
    const key = pickKey ?? selectedClipKey;
    if (!key) { toast(t("先选一个动作")); return; }
    clipBtn.disabled = true;
    try {
      const group = multiGroupOf(key);
      if (group?.rows.length) {
        await addClipGroup(group, key);
        return;
      }
      /* 判断走原语还是 GLB 路径 */
      const meta = motionMetaCache.get(key);
      /* rigProfiles 数据层：soldier 的骨架带 Character 朝向节点（-90° 俯仰）+ bind 翻转，canonical 片段
         在最小重定向路径上会整身趴地 —— 拦截挂载并引导换男女素体（rig 边界见 AGENTS.md） */
      const curKey = stage.memberTransforms().find((m) => m.active)?.key;
      if (meta?.baked && curKey && !rigProfile(curKey).canonical.compatible) {
        toast(t("soldier 与男女素体是不同骨架，canonical 片段挂上会朝向错乱；请换男女素体"));
        return;
      }
      const args = clipArgsFor(key);
      const res = await stage.hostCommands.dispatch("motion/clip", args);
      const d = res.data as { name?: string; duration?: number; loop?: boolean } | undefined;
      if (res.ok && d) {
        clipOut.replaceChildren(line(tf("已挂片段：{0} · {1}s · {2}", d.name ?? "", (Number(d.duration) || 0).toFixed(2), d.loop ? t("循环") : t("单次")), "ns-director-anim-line"));
        trimMembersToSingle();
      } else {
        clipOut.replaceChildren(line(res.error || t("挂片段失败"), "ns-director-anim-line"));
      }
      void syncPlayback();
    } finally {
      clipBtn.disabled = false;
    }
  }
  clipBtn.addEventListener("click", () => void addClip());
  void loadMotionVocab();

  /* ── 播放控制：角色动画的全局时钟（播放 / 暂停 / 循环 / 速度 / scrub / 读数）。
     从导演台「视角」弹层挪进动画面板 —— 播放服务的是动画，不该混在机位控件里。
     读写走 playback/set / playback/state；库侧状态字段是 isPlaying（读成 playing 会把
     本地播放态锁回 false，播放键就永远发不出 playing:false）。 ── */
  let playing = false;
  const playBtn = btn(t("播放"), "", () => void setPlaying(!playing));
  const loopBtn = btn(t("循环"), "", () => void setLooping(!loopBtn.classList.contains("ns-director-dock-btn-on")));
  const speedSel = sel([
    { value: "0.5", label: "0.5x" }, { value: "1", label: "1x" }, { value: "2", label: "2x" },
  ], "1", (v) => void setSpeed(Number(v) || 1));
  async function setPlaying(on: boolean): Promise<void> {
    playing = on;
    playBtn.textContent = on ? t("暂停") : t("播放");
    try { await stage.hostCommands.dispatch("playback/set", { playing: on }); } catch { /* 未就绪 */ }
  }
  async function setLooping(on: boolean): Promise<void> {
    loopBtn.classList.toggle("ns-director-dock-btn-on", on);
    try { await stage.hostCommands.dispatch("playback/set", { loop: on }); } catch { /* 未就绪 */ }
  }
  async function setSpeed(v: number): Promise<void> {
    try { await stage.hostCommands.dispatch("playback/set", { speed: v }); } catch { /* 未就绪 */ }
  }
  const timeScrub = el("input", {
    class: "ns-director-fov",
    attrs: { type: "range", min: "0", max: "0", step: "0.05", value: "0" },
  }) as HTMLInputElement;
  const timeRead = el("span", { class: "ns-director-status", text: "0.0s / 0.0s" });
  let scrubbing = false;
  timeScrub.addEventListener("pointerdown", () => { scrubbing = true; });
  timeScrub.addEventListener("pointerup", () => { scrubbing = false; });
  timeScrub.addEventListener("input", () => void seekTo(Number(timeScrub.value)));
  async function seekTo(sec: number): Promise<void> {
    try { await stage.hostCommands.dispatch("playback/set", { time: sec }); } catch { /* 无播放通道 */ }
  }
  async function syncPlayback(): Promise<void> {
    try {
      const res = await stage.hostCommands.dispatch("playback/state");
      const st = res.data as { time?: number; isPlaying?: boolean; duration?: number } | undefined;
      if (!st) return;
      const dur = Number(st.duration) || 0;
      timeScrub.max = String(Math.max(dur, 0.001));
      if (!scrubbing) timeScrub.value = String(Number(st.time) || 0);
      timeRead.textContent = `${(Number(st.time) || 0).toFixed(1)}s / ${dur.toFixed(1)}s`;
      playing = !!st.isPlaying;
      playBtn.textContent = playing ? t("暂停") : t("播放");
      syncPlayGlyphs();
    } catch { /* 无播放通道：保持上一帧 */ }
  }

  /* 内容直接进侧弹层：壳（标题 + 关闭钮 + Esc / 点外）归 chrome.popPanel，这里只铺控件。
     动作片段最顶（展开列表点行直接挂）；播放其次；LLM 生成放最下面。 */
  pop.append(
    group(t("动作片段"), row(clipFilter), clipChips, clipList, secRow, row(clipBtn), clipOut),
    group(t("成员"), memberList.el),
    group(t("播放"), row(playBtn, loopBtn), row(speedSel, timeRead), row(timeScrub)),
    hint,
    input,
    row(genBtn, exportBtn),
    out,
  );

  /* 开面板时读一眼 LLM 配置，给条提示（不硬挡：本机 LM Studio / Ollama 免密钥，真正的闸在 stream 的 409）。 */
  onPopShow(pop, () => { void checkLlm(); memberList.refresh(); });

  /* 播放头对账：scrub / 播放键 / 读数跟 playback/state 同步（拖拽时不抢滑杆）。离页停表。 */
  const playbackPoll = window.setInterval(() => void syncPlayback(), 400);
  onPageLeave(() => window.clearInterval(playbackPoll));

  let busy = false;
  /** 生成成功的那条提示词原文：导出参考帧时拿它当交接 label / note（预填生视频提示框）。 */
  let lastPrompt = "";

  const line = (text: string, cls: string): HTMLElement => el("div", { class: cls, text });

  /** 开面板时读一眼 LLM 配置，给条提示（不硬挡：本机 LM Studio / Ollama 免密钥，真正的闸在 stream 的 409）。 */
  async function checkLlm(): Promise<void> {
    try {
      const res = await fetch("/studio/llm/config");
      const cfg = (await res.json()) as { api_key_set?: boolean; model?: string };
      if (cfg?.api_key_set || cfg?.model) {
        hint.textContent = tf("LLM：{0}", cfg.model || t("已配置"));
        hint.classList.remove("ns-director-anim-hint-off");
      } else {
        hint.textContent = t("未配置 LLM —— 生成时若提示缺密钥，去 设置 → 模型（LLM）填接口地址与密钥（本机 LM Studio / Ollama 可免密钥）");
        hint.classList.add("ns-director-anim-hint-off");
      }
    } catch {
      hint.textContent = t("LLM 配置读不到");
      hint.classList.add("ns-director-anim-hint-off");
    }
  }

  async function generate(): Promise<void> {
    if (busy) return;
    const prompt = input.value.trim();
    if (!prompt) { toast(t("先描述想要的动画")); input.focus(); return; }
    busy = true;
    genBtn.disabled = true;
    out.replaceChildren(line(t("生成动画脚本…"), "ns-director-anim-line"));
    try {
      await stage.ready;
      const vocabRes = await stage.hostCommands.dispatch("motion/list");
      const vocab = vocabRes.data as unknown as ScriptVocab;
      if (!vocabRes.ok || !Array.isArray(vocab?.motions)) {
        throw new Error(vocabRes.error || t("读不到动作词表"));
      }
      const collected = await streamLlmScript(
        { task: "chat", system: buildScriptSystem(vocab), prompt, temperature: 0.3 },
        (acc) => out.replaceChildren(line(tf("生成中… {0} 字", acc.length), "ns-director-anim-line")),
      );
      const beats = extractBeats(collected);
      out.replaceChildren(line(t("套用脚本…"), "ns-director-anim-line"));
      const res = await stage.hostCommands.dispatch("timeline/script", { script: { beats }, name: t("AI 动画") });
      if (!res.ok) throw new Error(res.error || t("脚本套用失败"));
      lastPrompt = prompt;
      const d = (res.data ?? {}) as ScriptResult;
      const rows: HTMLElement[] = [
        line(tf("已生成 {0} 秒 · {1} 个关键帧", d.seconds ?? 0, d.keys ?? 0), "ns-director-anim-line"),
      ];
      for (const drop of d.dropped ?? []) {
        rows.push(line(tf("丢掉一拍「{0}」：{1}", drop.action, drop.reason), "ns-director-anim-warn"));
      }
      out.replaceChildren(...rows);
      toast(t("动画已生成，正在播放"));
    } catch (e) {
      const err = e as Error & { code?: string; status?: number };
      if (err.status === 409 || err.code === "llm_key_missing") {
        out.replaceChildren(line(t("未配置 LLM 密钥：设置 → 模型（LLM）里填接口地址与密钥"), "ns-director-anim-err"));
      } else {
        out.replaceChildren(line(tf("生成失败：{0}", err.message), "ns-director-anim-err"));
      }
      toast(tf("动画生成失败：{0}", err.message));
    } finally {
      busy = false;
      genBtn.disabled = false;
    }
  }

  genBtn.onclick = () => void generate();
  input.onkeydown = (e) => {
    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void generate(); }
  };

  /* ── 导出参考帧（动画 → 参考帧 → 生视频闭环）：anim/frames 对当前脚本 clip 逐帧取画布
     → /director/anim/export 落 gallery/Director/<name>/（宿主采样 ≤9 含首尾）
     → 写 director 交接口（frames 载荷）。生视频页取交接：有 frames 整批进参考图槽（ref2va），
     note（提示词原文）预填提示框。无脚本 clip 时 anim/frames 显式拒（与生成按钮同一提示路）。 ── */
  async function exportRefs(): Promise<void> {
    if (busy) return;
    busy = true;
    exportBtn.disabled = true;
    out.replaceChildren(line(t("取帧并导出参考帧…"), "ns-director-anim-line"));
    try {
      await stage.ready;
      const res = await stage.hostCommands.dispatch("anim/frames");
      if (!res.ok) throw new Error(res.error || t("取帧失败"));
      const d = res.data as { shots?: Array<{ time: number; data: string }>; fps?: number; seconds?: number } | undefined;
      const shots = d?.shots ?? [];
      if (!shots.length) throw new Error(t("没有可导出的帧"));
      /* 出窗预处理：均匀采样 ≤9（含首尾）+ 缩到 ≤1024 —— 全幅帧过不了宿主 64MB 请求体上限。 */
      const prepped = await prepRefFrames(shots);
      const prompt = (lastPrompt || input.value.trim()).trim();
      const label = prompt ? (prompt.length > 20 ? `${prompt.slice(0, 20)}…` : prompt) : t("导演台动画");
      const exp = await fetch("/director/anim/export", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: label,
          fps: Number(d?.fps) || 24,
          seconds: Number(d?.seconds) || 0,
          frames: prepped,
        }),
      });
      const body = (await exp.json()) as {
        success?: boolean; error?: string; dir?: string; ids?: string[]; sampled?: boolean;
      };
      if (!exp.ok || body.success === false) throw new Error(body.error || `http_${exp.status}`);
      const ids = body.ids ?? [];
      EXT.handoff.set("director", { label, note: prompt, frames: ids });
      const sampleNote = prepped.length < shots.length ? tf("（{0} 帧取 {1}）", shots.length, prepped.length) : "";
      out.replaceChildren(line(tf("已导出 {0} 帧参考 → {1}{2}{3}", ids.length, body.dir ?? "", body.sampled ? t("（宿主再采样 ≤9）") : "", sampleNote), "ns-director-anim-line"));
      toast(tf("已导出 {0} 帧参考", ids.length));
    } catch (e) {
      const msg = String(e instanceof Error ? e.message : e);
      out.replaceChildren(line(tf("导出失败：{0}", msg), "ns-director-anim-err"));
      toast(tf("导出参考帧失败：{0}", msg));
    } finally {
      busy = false;
      exportBtn.disabled = false;
    }
  }
  exportBtn.onclick = () => void exportRefs();

  return { popEl: pop };
}