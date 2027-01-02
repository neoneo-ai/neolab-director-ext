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
import { el, icon, setIconLabel, t } from "./ext";

export interface Chrome {
  dockL: HTMLElement;
  dockR: HTMLElement;
  /** 一扇弹层 = 工具条上一颗钮 + 挂在顶栏下方的一块面板 */
  popPanel(o: { key: string; label: string; iconKey: string; iconSvg?: string; side: "left" | "right" }): HTMLElement;
  /** 工具条上直接干一件事的钮（视角 / 截图导出 / 送生成 / 送到画布） */
  dockAction(side: "left" | "right", o: { label: string; iconKey: string; action: () => void }): HTMLButtonElement;
  /** 工具条上一颗钮 + hover 弹出的小菜单（导出合并菜单：截图/送生成/送画布/视频） */
  dockMenu(side: "left" | "right", o: { label: string; iconKey: string; items: { label: string; iconKey?: string; action: () => void }[] }): HTMLButtonElement;
  closePop(): void;
  /** 只关钉了 key 的那一扇（没开就什么都不做）：装载完自动收自己那扇、别误关手边这扇 */
  closePop(key: string): void;
  openPop(key: string): void;
  /** 舞台未就绪时两条工具条整条收起、弹层全关 */
  setChrome(on: boolean): void;
  /** 卸页时摘掉两条全局监听 */
  detach(): void;
}

export function createChrome(host: HTMLElement): Chrome {
  const dockL = el("div", { class: "ns-director-dock ns-director-dock-left" });
  const dockR = el("div", { class: "ns-director-dock ns-director-dock-right" });
  const popBoxes: { key: string; box: HTMLElement; chip: HTMLButtonElement }[] = [];
  let openKey = "";

  function closePop(key?: string): void {
    if (key && openKey !== key) return;   // 钉了 key：那一扇没开就不动，手边这扇照旧开着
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
  /** studio 图标表没有的图形走 iconSvg：24×24 viewBox、stroke currentColor、圆头圆角，与 icon() 同口径 */
  function customIcon(inner: string, size = 14): SVGElement {
    const box = document.createElement("span");
    box.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"`
      + ` viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"`
      + ` stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"`
      + ` style="flex:none;vertical-align:-3px">${inner}</svg>`;
    return box.firstChild as SVGElement;
  }
  function popPanel(o: { key: string; label: string; iconKey: string; iconSvg?: string; side: "left" | "right" }): HTMLElement {
    const chip = el("button", {
      class: "ns-director-btn ns-director-dock-btn",
      attrs: { type: "button", "aria-expanded": "false", "aria-label": o.label, title: o.label },
    }) as HTMLButtonElement;
    if (o.iconSvg) chip.replaceChildren(customIcon(o.iconSvg, 14), ` ${o.label}`);
    else setIconLabel(chip, o.iconKey, o.label);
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
  function dockMenu(side: "left" | "right",
                    o: { label: string; iconKey: string; items: { label: string; iconKey?: string; action: () => void }[] }): HTMLButtonElement {
    const chip = el("button", {
      class: "ns-director-btn ns-director-dock-btn",
      attrs: { type: "button", "aria-haspopup": "menu", "aria-expanded": "false", "aria-label": o.label, title: o.label },
    }) as HTMLButtonElement;
    setIconLabel(chip, o.iconKey, o.label);
    const menu = el("div", { class: "ns-director-dock-menu", attrs: { role: "menu" } });
    menu.hidden = true;
    host.append(menu);
    let timer: ReturnType<typeof setTimeout> | 0 = 0;
    const place = (): void => {
      const r = chip.getBoundingClientRect();
      menu.style.top = `${r.bottom + 6}px`;
      if (side === "right") menu.style.right = `${window.innerWidth - r.right}px`;
      else menu.style.left = `${r.left}px`;
    };
    const show = (): void => {
      clearTimeout(timer);
      place();
      menu.hidden = false;
      chip.classList.add("ns-director-dock-btn-on");
      chip.setAttribute("aria-expanded", "true");
    };
    const hide = (): void => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        menu.hidden = true;
        chip.classList.remove("ns-director-dock-btn-on");
        chip.setAttribute("aria-expanded", "false");
      }, 220);
    };
    for (const it of o.items) {
      const kids: any[] = [];
      if (it.iconKey) kids.push(icon(it.iconKey, 14));
      kids.push(el("span", { text: it.label }));
      const b = el("button", {
        class: "ns-director-btn ns-director-dock-menu-item",
        attrs: { type: "button", role: "menuitem" },
      }, kids) as HTMLButtonElement;
      b.onclick = () => { hide(); it.action(); };
      menu.append(b);
    }
    chip.addEventListener("mouseenter", show);
    chip.addEventListener("mouseleave", hide);
    menu.addEventListener("mouseenter", show);
    menu.addEventListener("mouseleave", hide);
    (side === "left" ? dockL : dockR).append(chip);
    return chip;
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
    if (e.target instanceof Element) {
      if (e.target.closest(".ns-director-pop, .ns-director-dock")) return;
      // 目标已被自己的 onclick 重绘摘出 DOM（分组 chip / 分页钮都整行 replaceChildren）：
      // 这是面板内交互，别当「点外」误关弹层。
      if (!e.target.isConnected) return;
    }
    closePop();
  };
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("click", onDocClick);

  host.append(dockL, dockR);

  return {
    dockL, dockR, popPanel, dockAction, dockMenu, closePop, openPop, setChrome,
    detach: () => {
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("click", onDocClick);
    },
  };
}