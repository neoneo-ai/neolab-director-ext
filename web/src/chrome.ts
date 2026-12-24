/**
 * chrome.ts — 画布上的两条透明工具条与那一叠弹层（照姿势页那一套搬）。
 *
 * 导演台与姿势页共用同一套画布外壳：画布吃满整页，控件从左右两条透明工具条上点开弹层，
 * 不在画布上方压一条实心工具栏。关法三条，都不给画布添控件：Esc、点在弹层与工具条之外、
 * 再点同一条弹层钮。
 *
 * 直渲之后画布与控件同属一份文档：在画布里拖动素体**会**冒到文档上，所以 onDocClick
 * 必须认得 .ns-director-dock / .ns-director-pop，否则拖完角色弹层就关了。
 */
import { createLibraryModal, el, icon, setIconLabel, t } from "./ext";

export interface Chrome {
  dockL: HTMLElement;
  dockR: HTMLElement;
  /** 一扇弹层 = 工具条上一颗钮 + 挂在顶栏下方的一块面板 */
  popPanel(o: { key: string; label: string; iconKey: string; side: "left" | "right" }): HTMLElement;
  /** 工具条上直接干一件事的钮（道具就是开那扇弹窗） */
  dockAction(side: "left" | "right", o: { label: string; iconKey: string; action: () => void }): HTMLButtonElement;
  closePop(): void;
  openPop(key: string): void;
  /** 弹窗开着时那颗工具条钮亮着：「再点一次就是关」这件事要在钮上看得见 */
  paintDockModal(chip: HTMLButtonElement, modal: LibraryModal): void;
  /** 舞台未就绪时两条工具条整条收起、弹层全关 */
  setChrome(on: boolean): void;
  /** 共用弹窗外壳：由 page.ts 挂进版面 */
  makeModal(opts: { storageKey: string; scope: string }): LibraryModal;
  /** 卸页时摘掉两条全局监听 */
  detach(): void;
}

export function createChrome(host: HTMLElement): Chrome {
  const dockL = el("div", { class: "ns-director-dock ns-director-dock-left" });
  const dockR = el("div", { class: "ns-director-dock ns-director-dock-right" });
  const popBoxes: { key: string; box: HTMLElement; chip: HTMLButtonElement }[] = [];
  let openKey = "";

  function closePop(): void {
    openKey = "";
    for (const { box, chip } of popBoxes) {
      box.hidden = true;
      chip.classList.remove("ns-director-dock-btn-on");
      chip.setAttribute("aria-expanded", "false");
    }
  }
  function openPop(key: string): void {
    if (openKey === key) { closePop(); return; }   // 同一条钮再点一次就是关
    closePop();   // 一次只留一扇弹层：画布上不许叠两层控件
    const hit = popBoxes.find((p) => p.key === key);
    if (!hit) return;
    openKey = key;
    hit.box.hidden = false;
    hit.chip.classList.add("ns-director-dock-btn-on");
    hit.chip.setAttribute("aria-expanded", "true");
  }
  function popPanel(o: { key: string; label: string; iconKey: string; side: "left" | "right" }): HTMLElement {
    const chip = el("button", {
      class: "ns-director-btn ns-director-dock-btn",
      attrs: { type: "button", "aria-expanded": "false", "aria-label": o.label, title: o.label },
    }) as HTMLButtonElement;
    setIconLabel(chip, o.iconKey, o.label);
    const close = el("button", {
      class: "ns-director-btn ns-director-pop-close",
      attrs: { type: "button", title: t("关闭面板（Esc）") },
    }, [icon("cross", 14)]) as HTMLButtonElement;
    const box = el("div", {
      class: `ns-director-pop ns-director-pop-${o.side}`,
      attrs: { "data-pop": o.key, role: "dialog" },
    }, [
      el("div", { class: "ns-director-pop-head" }, [
        el("span", { class: "ns-director-pop-title", text: o.label }), close,
      ]),
    ]);
    box.hidden = true;   // 开局全关：这一页要的是画布，弹层是点开才有的
    popBoxes.push({ box, chip, key: o.key });
    chip.onclick = () => openPop(o.key);
    close.onclick = () => closePop();
    (o.side === "left" ? dockL : dockR).append(chip);
    return box;
  }
  function dockAction(side: "left" | "right",
                      o: { label: string; iconKey: string; action: () => void }): HTMLButtonElement {
    const chip = el("button", {
      class: "ns-director-btn ns-director-dock-btn",
      attrs: { type: "button", "aria-expanded": "false", "aria-label": o.label, title: o.label },
    }) as HTMLButtonElement;
    setIconLabel(chip, o.iconKey, o.label);
    chip.onclick = () => o.action();
    (side === "left" ? dockL : dockR).append(chip);
    return chip;
  }
  function paintDockModal(chip: HTMLButtonElement, modal: LibraryModal): void {
    chip.classList.toggle("ns-director-dock-btn-on", modal.isOpen());
    chip.setAttribute("aria-expanded", String(modal.isOpen()));
  }
  function setChrome(on: boolean): void {
    dockL.hidden = !on;
    dockR.hidden = !on;
    if (!on) closePop();
  }

  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Escape" || !openKey) return;
    if (document.querySelector(".ns-libmodal:not(.ns-hidden), .neo-lightbox")) return;
    closePop();
  };
  const onDocClick = (e: MouseEvent): void => {
    if (!openKey) return;
    if (e.target instanceof Element && e.target.closest(".ns-director-pop, .ns-director-dock")) return;
    closePop();
  };
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("click", onDocClick);

  host.append(dockL, dockR);

  return {
    dockL, dockR, popPanel, dockAction, closePop, openPop, paintDockModal, setChrome,
    makeModal: (opts) => createLibraryModal({ storageKey: opts.storageKey, scope: opts.scope }),
    detach: () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("click", onDocClick);
    },
  };
}