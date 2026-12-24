/**
 * page.ts — 导演台页装配（v1 骨架）：3D 舞台 iframe + 工具条 + 截图导出。
 *
 * 三条闸门：
 *   1) 状态回复的形状闸（isDirectorStatusShape）：旧后端没有这条路由时请求落进 SPA 兜底；
 *   2) 自动重查：缺包 / 后端未就绪，每 4 秒自动重查；
 *   3) 桥看门狗：画布挂上后 15 秒没有 director:ready 就重载画布一次（只一次）。
 *
 * 后端调用走 fetch 直接打本扩展自己的路由（/director/*）：studio 的 engine 客户端不内置
 * director 方法（与 pose-ext 复用 studio 已内置的 pose 方法不同），扩展自己打自己的路由。
 *
 * import 次序就是求值次序：i18n-ext 必须排在 director-bridge 之前。
 */
import "./i18n-ext";
import { el, onPageLeave, t, tf, toast } from "./ext";
import {
  BRIDGE, CALL_TIMEOUT_MS, DIRECTOR_DIST_URL, acceptBridgeMessage, isDirectorStatusShape,
  requestViaChannel, unwrapCallReply,
} from "./director-bridge";
import {
  DIRECTOR_BRIDGE_WATCHDOG_MS, DIRECTOR_STATUS_POLL_MS, type DirectorCtx, type DirectorDom, type DirectorState,
} from "./context";
import { btn, field, group, row, sel } from "./widgets";
import { createChrome } from "./chrome";
import "./page.css";

/** 打本扩展自己的路由：studio engine 不内置 director 方法，扩展自己 fetch。 */
async function directorFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, init);
  const data = await res.json();
  if (!res.ok || data?.success === false) {
    throw new Error(data?.error || data?.code || `director_http_${res.status}`);
  }
  return data as T;
}

async function renderDirector(host: HTMLElement, _ctx?: { query: Record<string, string> }): Promise<void> {
  host.className = "ns-page ns-director";
  host.replaceChildren();

  const chrome = createChrome(host);

  // 3D 舞台 iframe（v1 骨架：先占位，3D 场景待接入 director-dist/index.html）。
  const stage = el("iframe", {
    class: "ns-director-stage",
    attrs: {
      src: DIRECTOR_DIST_URL,
      sandbox: "allow-scripts allow-same-origin",
      title: t("3D 舞台"),
    },
  }) as HTMLIFrameElement;

  const status = el("div", { class: "ns-director-status", text: t("读取导演台状态…") });

  const shotBtn = btn(t("截图导出"), "camera", async () => {
    // v1 骨架：页面先占一个 1×1 PNG,dataURL 采集待接入 3D 场景的 canvas。
    const dataUrl = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
    try {
      const res = await directorFetch<{ filename: string; id: string }>("/director/export-screenshot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ data: dataUrl, name: "director_shot" }),
      });
      toast(tf("已导出帧：{0}", res.filename));
    } catch (exc) {
      toast(String(exc instanceof Error ? exc.message : exc));
    }
  });

  chrome.bar.append(status, shotBtn);
  host.appendChild(row(stage));

  // 状态轮询（每 4 秒重查一次，重启后自己接上）。
  const poll = window.setInterval(async () => {
    try {
      const res = await directorFetch<{ installed: boolean; hint: string }>("/director/status");
      if (isDirectorStatusShape(res)) {
        status.textContent = res.installed ? t("3D 导演台") : t("3D 导演台未安装");
        if (res.hint) status.title = res.hint;
      }
    } catch { /* 后端未就绪：保持上一帧 */ }
  }, DIRECTOR_STATUS_POLL_MS);
  onPageLeave(() => window.clearInterval(poll));

  // 桥看门狗：15 秒没有 director:ready 就重载一次。
  const watchdog = window.setTimeout(() => {
    stage.src = DIRECTOR_DIST_URL + `?t=${Date.now()}`;
  }, DIRECTOR_BRIDGE_WATCHDOG_MS);
  onPageLeave(() => window.clearTimeout(watchdog));
}

export default {
  render(host: HTMLElement, ctx: { query: Record<string, string> }): Promise<void> {
    return renderDirector(host, ctx);
  },
};
