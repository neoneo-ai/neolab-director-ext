/**
 * director-bridge.ts — 宿主 ↔ 导演台页那条桥（v1 骨架）。
 *
 * 桥的名单与方向：
 *   页面 → 宿主  director:ready        页面装配完
 *   页面 → 宿主  director:state        画布状态快照
 *   宿主 → 页面  director:theme        能力位与语言
 *   宿主 → 页面  director:export-screenshot  请求导出截图
 *   宿主 → 页面  director:call         一个动作
 * 请求类消息带 MessageChannel 回复端口：回复只落在这条端口上。
 * 入站通知只认本页这张 iframe 的同源消息（event.origin === location.origin）。
 *
 * 这份文件是纯逻辑：不 import DOM 之外的东西，t/tf 从 __NEO_EXT__ 注入面拿。
 */

const ext = typeof window !== "undefined" ? window.__NEO_EXT__ : undefined;
const t: (key: string) => string = ext?.t ?? ((key) => key);
const tf: (key: string, ...args: (string | number)[]) => string = ext?.tf ?? ((key, ...args) =>
  t(key).replace(/\{(\d+)\}/g, (whole, index) => {
    const value = args[Number(index)];
    return value === undefined || value === null ? whole : String(value);
  }));

/** 入口页地址：产物是 `base: './'` 的相对 import，必须有目录深度。 */
export const DIRECTOR_DIST_URL = "/director-dist/index.html";

export const BRIDGE = {
  ready: "director:ready",
  state: "director:state",
  theme: "director:theme",
  call: "director:call",
  exportScreenshot: "director:export-screenshot",
} as const;

export const BRIDGE_MESSAGES: string[] = Object.values(BRIDGE);

export const CALL_TIMEOUT_MS = 8000;

/** /director/status 的回复形状闸：`installed` 必须是真布尔才算「后端答过这条」。 */
export function isDirectorStatusShape(raw: unknown): boolean {
  return !!raw && typeof raw === "object" && typeof (raw as { installed?: unknown }).installed === "boolean";
}

/** 请求走 MessageChannel 回复端口（与 pose-bridge 同口径）。 */
export function requestViaChannel(
  frame: HTMLIFrameElement,
  type: string,
  payload: Record<string, unknown> = {},
  timeoutMs = CALL_TIMEOUT_MS,
): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const timer = window.setTimeout(() => {
      channel.port1.close();
      reject(new Error("director_bridge_timeout"));
    }, timeoutMs);
    channel.port1.onmessage = (event) => {
      window.clearTimeout(timer);
      channel.port1.close();
      resolve(event.data);
    };
    channel.port1.start();
    frame.contentWindow?.postMessage({ type, ...payload, __replyPort: channel.port2 }, "*", [channel.port2]);
  });
}

/** 回复解包：{ ok, data } 或 { ok:false, error }。 */
export function unwrapCallReply(reply: unknown): Record<string, unknown> {
  const got = (reply ?? {}) as { ok?: boolean; error?: string; data?: Record<string, unknown> };
  if (got.ok !== true) throw new Error(got.error || "director_call_rejected");
  return got.data || {};
}

/** 入站通知只认本页这张 iframe 的同源消息。 */
export function acceptBridgeMessage(event: MessageEvent, frame: HTMLIFrameElement): boolean {
  if (event.origin !== location.origin) return false;
  if (event.source !== frame.contentWindow) return false;
  const data = event.data as { type?: string };
  return !!data && typeof data.type === "string" && BRIDGE_MESSAGES.includes(data.type);
}
