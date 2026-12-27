/**
 * widgets.ts — 导演台页的控件工厂（v1 骨架）。
 */
import { el, icon, t } from "./ext";

export function btn(label: string, iconName: string, onClick: () => void): HTMLButtonElement {
  const b = el("button", {
    class: "ns-director-btn",
    attrs: { type: "button", title: label, "aria-label": label },
    on: { click: onClick },
  }) as HTMLButtonElement;
  if (iconName) b.appendChild(icon(iconName, 14));
  b.appendChild(el("span", { text: label }));
  return b;
}

export function field(label: string, input: HTMLInputElement): HTMLElement {
  return el("label", { class: "ns-director-field" }, [
    el("span", { text: label }),
    input,
  ]);
}

export function row(...kids: (HTMLElement | null)[]): HTMLElement {
  return el("div", { class: "ns-director-row" }, kids.filter(Boolean) as HTMLElement[]);
}

export function group(title: string, ...kids: (HTMLElement | null)[]): HTMLElement {
  return el("div", { class: "ns-director-group" }, [
    el("div", { class: "ns-director-group-title", text: title }),
    ...kids.filter(Boolean) as HTMLElement[],
  ]);
}

export function sel(options: { value: string; label: string }[], value: string, onChange: (v: string) => void): HTMLSelectElement {
  const s = el("select", { class: "ns-director-select" }) as HTMLSelectElement;
  for (const o of options) {
    const opt = el("option", { attrs: { value: o.value }, text: o.label }) as HTMLOptionElement;
    s.appendChild(opt);
  }
  s.value = value;
  s.addEventListener("change", () => onChange(s.value));
  return s;
}

export function chipRow(...chips: HTMLElement[]): HTMLElement {
  return el("div", { class: "ns-director-chips" }, chips);
}

export function head(title: string): HTMLElement {
  return el("div", { class: "ns-director-head", text: title });
}

export function imgEl(src: string, alt: string): HTMLImageElement {
  return el("img", { class: "ns-director-img", attrs: { src, alt, draggable: "false" } }) as HTMLImageElement;
}

export function list(className: string): HTMLElement {
  return el("div", { class: `ns-director-list ${className}` });
}

/**
 * 侧弹层打开那一刻（pop 的 hidden 翻成 false）跑一次 fn：旧弹窗 open() 里的钩子，
 * 搬到观察器上 —— 开关在 chrome.popPanel 手里（dock 钮 / Esc / 点外），观察器只接住那一刻。
 * pop 随页面一起死，观察器不必显式 disconnect。
 */
export function onPopShow(pop: HTMLElement, fn: () => void): void {
  new MutationObserver(() => { if (!pop.hidden) fn(); })
    .observe(pop, { attributes: true, attributeFilter: ["hidden"] });
}
