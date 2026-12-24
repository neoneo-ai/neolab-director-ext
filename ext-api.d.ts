/**
 * ext-api.d.ts — window.__NEO_EXT__ 注入面的类型（宿主 SPA 在 import 扩展 page 模块之前注入）。
 *
 * 签名照抄 studio 源码：el/toast（web/src/ui.ts）、t/tf（web/src/lib/i18n.ts）、
 * icon/setIconLabel（web/src/lib/icons.ts）、createLibraryModal/LibraryModal
 * （web/src/lib/lib-modal.ts）、onPageLeave（web/src/composer.ts）。
 *
 * 注意：studio 的 engine 客户端不内置 director 方法（与 pose-ext 复用 studio 已内置的
 * pose 方法不同），本扩展自己 fetch 打 /director/* 路由 —— 这一份只声明注入面本体，
 * 不声明 engine 上的 director 方法。
 *
 * 全局（script 式）声明：所有 interface 直接进全局作用域，web 侧不 import 这一份。
 */

interface ElOptions {
  class?: string;
  text?: string;
  html?: string;
  attrs?: Record<string, string>;
  on?: Record<string, (e: Event) => void>;
}

type PickAccept = "image" | "video" | "audio";
type CloseReason = "pick" | "close";

interface PickedMedia {
  id: string;
  filename: string;
  subfolder: string;
  kind: string;
}

interface PickMode {
  onPick?: (items: PickedMedia[]) => void;
  onBulk?: () => void;
  onClear?: () => void;
  accept?: PickAccept | null;
  onReject?: (kind: string) => void;
}

interface LibraryModal {
  el: HTMLElement;
  open: (title?: string) => void;
  close: () => void;
  isOpen: () => boolean;
  setContent: (node: Node) => void;
  setTitlebarExtra: (...nodes: (Node | null)[]) => void;
  setPickMode: (mode?: PickMode) => void;
  setPickCount: (n: number) => void;
  setOnClose: (fn: ((reason: CloseReason) => void) | null) => void;
}

/** 注入面本体 ---- */

interface NeoExtApi {
  version: string;
  el: (tag: string, opts?: ElOptions, children?: (Node | null)[]) => HTMLElement;
  toast: (text: string) => void;
  t: (key: string) => string;
  tf: (key: string, ...args: (string | number)[]) => string;
  engine: unknown;
  /** 素材直链（与内置图位同一口径）：坐标先归一成媒体 id 再走这一口。 */
  assetUrl: (id: string, mode: "file" | "thumb", w?: number) => string;
  onPageLeave: (fn: () => void) => void;
  icon: (name: string, size?: number) => SVGElement;
  setIconLabel: (btn: HTMLElement, name: string, label: string, size?: number) => void;
  createLibraryModal: (opts?: { storageKey?: string; scope?: string }) => LibraryModal;
  /** 命名槽交接总线（带 TTL、取一次就没了）：导演台写槽 "director"。 */
  handoff: {
    set: <T>(slot: string, payload: T) => void;
    take: <T>(slot: string) => T | null;
    peek: <T>(slot: string) => T | null;
    clear: (slot: string) => void;
  };
  /** 把 EN 覆盖并进字典查找（缺项回落中文原文）。 */
  i18n: { add: (enDict: Record<string, string>) => void };
}

declare module "*.css" {
  const css: string;
  export default css;
}

interface Window {
  __NEO_EXT__: NeoExtApi;
}
