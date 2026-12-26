/**
 * shots.ts — 镜头面板（导演台）：把「机位 + 姿势 + 道具 + 备注」存成一条镜头，列表里载入 / 删除。
 *
 * 一条镜头 = 宿主 `<数据根>/director/shots/<id>.json` 里的 `{ id, label, updatedAt, meta, file }`，
 * file 即 `stage.exportSceneFile({})` 的 `3dpose.scene/1`（素体 / 姿势 / 道具 / 机位都在里面）。
 * 载入 = `stage.applySceneFile(file)` —— 整场替换，正是「切到另一条镜头」要的语义。
 *
 * 这是导演台从「单 live 舞台」走向「多条镜头可组织」的第一步（见 docs/director-plan.md 阶段 1）。
 */
import { el, t, tf, toast } from "./ext";
import type { StageController } from "3d-pose-art";

const API = "/director";

interface ShotSummary {
  id: string;
  label: string;
  updatedAt: string;
  people: number;
  props: number;
}

interface ShotMeta {
  note?: string;
  duration?: number;
  transition?: string;
}

async function reqJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(API + path, init);
  const data = await res.json();
  if (!res.ok || data?.success === false) {
    throw new Error(data?.error || data?.code || `http_${res.status}`);
  }
  return data as T;
}

function post(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  return reqJson(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

export interface ShotsPanel {
  /** 弹窗外壳本体：page.ts 拿它给工具条钮点亮暗 */
  modal: LibraryModal;
  modalEl: HTMLElement;
  open(): void;
  close(): void;
  isOpen(): boolean;
}

export function createShotsPanel(
  stage: StageController,
  makeModal: (opts: { storageKey: string; scope: string }) => LibraryModal,
  onLoaded: (loaded: { id: string; label: string; file: Record<string, unknown> }) => void,
  /** 布景摆位缝（sets.ts）：存镜头时把当前布景的逐件位置 / 旋转并进 file.sets，载入时原样套回。 */
  getLayout?: () => Record<string, unknown> | null,
): ShotsPanel {
  const modal = makeModal({ storageKey: "neo_studio_director_shotsmodal", scope: "director" });

  const nameInput = el("input", {
    class: "ns-director-prop-name",
    attrs: { type: "text", spellcheck: "false", placeholder: t("镜头名（例：开场全景 · 回车保存）") },
  }) as HTMLInputElement;
  const noteInput = el("input", {
    class: "ns-director-prop-name",
    attrs: { type: "text", spellcheck: "false", placeholder: t("备注（可选）") },
  }) as HTMLInputElement;
  const saveBtn = el("button", { class: "ns-director-btn", attrs: { type: "button" } }) as HTMLButtonElement;
  saveBtn.textContent = t("存为镜头");
  const list = el("div", { class: "ns-director-list" });

  modal.setContent(el("div", { class: "ns-director-proppane" }, [
    el("div", { class: "ns-director-prop-tools" }, [nameInput, noteInput, saveBtn]),
    el("div", { class: "ns-director-head", text: t("已存镜头") }),
    list,
  ]));

  async function run(fn: () => Promise<unknown>): Promise<void> {
    const gates: Array<HTMLButtonElement | HTMLInputElement> = [nameInput, noteInput, saveBtn];
    gates.forEach((n) => { n.disabled = true; });
    try { await fn(); } catch (e) { toast(tf("失败：{0}", (e as Error).message)); }
    gates.forEach((n) => { n.disabled = false; });
  }

  function row(s: ShotSummary): HTMLElement {
    const loadBtn = el("button", { class: "ns-director-btn", attrs: { type: "button", title: t("载入这条镜头") } }) as HTMLButtonElement;
    loadBtn.textContent = t("载入");
    const delBtn = el("button", { class: "ns-director-btn", attrs: { type: "button", title: t("删除这条镜头") } }) as HTMLButtonElement;
    delBtn.textContent = t("删除");
    loadBtn.onclick = () => void run(async () => {
      const rec = await reqJson<Record<string, unknown>>("/shots/load", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: s.id }),
      });
      await stage.applySceneFile(rec.file as Record<string, unknown>, {});
      onLoaded({ id: s.id, label: s.label, file: rec.file as Record<string, unknown> });
      toast(tf("已载入镜头：{0}", s.label));
    });
    delBtn.onclick = () => void run(async () => {
      await post("/shots/delete", { id: s.id });
      toast(tf("已删除镜头：{0}", s.label));
      await refresh();
    });
    return el("div", { class: "ns-director-prop-item" }, [
      el("span", {
        text: `${s.label} · ${tf("{0}人/{1}道具", s.people, s.props)} · ${s.updatedAt.slice(0, 10)}`,
      }),
      loadBtn,
      delBtn,
    ]);
  }

  async function refresh(): Promise<void> {
    try {
      const { shots } = await reqJson<{ shots: ShotSummary[] }>("/shots");
      list.replaceChildren(...(shots.length
        ? shots.map(row)
        : [el("div", { class: "ns-director-prop-blank", text: t("还没有存过镜头") })]));
    } catch (e) {
      list.replaceChildren(el("div", { class: "ns-director-prop-blank", text: tf("镜头列表读不到：{0}", (e as Error).message) }));
    }
  }

  saveBtn.onclick = () => void run(async () => {
    const label = nameInput.value.trim();
    if (!label) { toast(t("先写镜头名")); nameInput.focus(); return; }
    // 整场序列化是舞台的一条直调；meta 先只带备注，时长 / 转场留给阶段 2。
    // 布景摆位不在 exportSceneFile 的口径里（布景是页面挂的静态层）—— 从缝里并进 file.sets。
    const file = stage.exportSceneFile({}) as Record<string, unknown>;
    const layout = getLayout?.() ?? null;
    if (layout) file.sets = layout;
    await post("/shots/save", { label, file, meta: { note: noteInput.value.trim() } });
    nameInput.value = "";
    noteInput.value = "";
    await refresh();
    toast(tf("已存为镜头：{0}", label));
  });
  nameInput.onkeydown = (e) => {
    if (e.key === "Enter") { e.preventDefault(); saveBtn.click(); }
  };

  function open(): void {
    if (modal.isOpen()) { modal.close(); return; }
    modal.open(t("镜头"));
    void refresh();
  }

  return {
    modal, modalEl: modal.el, open,
    close: () => modal.close(),
    isOpen: () => modal.isOpen(),
  };
}