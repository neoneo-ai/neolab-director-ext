/**
 * chrome.ts — 导演台页的工具条与弹窗外壳（v1 骨架）。
 */
import { el, createLibraryModal, t } from "./ext";
import type { LibraryModal } from "./ext-api";

export interface Chrome {
  bar: HTMLElement;
  makeModal(opts?: { storageKey?: string; scope?: string }): LibraryModal;
  detach(): void;
}

export function createChrome(host: HTMLElement): Chrome {
  const bar = el("div", { class: "ns-director-bar" });
  host.appendChild(bar);

  const modal = createLibraryModal({ storageKey: "neo_studio_director_modal", scope: "director" });

  return {
    bar,
    makeModal: (opts) => createLibraryModal(opts),
    detach: () => {
      bar.remove();
      modal.close();
    },
  };
}
