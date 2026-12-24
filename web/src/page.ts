/**
 * page.ts — 导演台页装配（v1 骨架，iframe-free）：canvas 直渲 3D 舞台 + 工具条 + 截图导出。
 *
 * 与 pose-ext 的区别：pose-ext 把 3D 包做成独立 SPA 用 iframe 嵌入（postMessage 桥）；
 * 导演台不走 iframe —— 三个直接在页面自己的 canvas 上渲染（three.js 直渲，v1 先占 2D 占位，
 * 三条闸门照旧：状态形状闸 / 自动重查 / 看门狗重载场景）。
 *
 * 后端调用走 fetch 直接打本扩展自己的路由（/director/*）：studio 的 engine 客户端不内置
 * director 方法（与 pose-ext 复用 studio 已内置的 pose 方法不同），扩展自己打自己的路由。
 *
 * import 次序就是求值次序：i18n-ext 必须先 import。
 */
import "./i18n-ext";
import { el, onPageLeave, t, tf, toast } from "./ext";
import { DIRECTOR_STATUS_POLL_MS, DIRECTOR_SCENE_RELOAD_MS, type DirectorCtx, type DirectorDom, type DirectorState } from "./context";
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

  // 3D 舞台：直接在页面 canvas 上渲染（v1 骨架：2D 占位，three.js 场景待接入）。
  // 不走 iframe —— 截图就是 canvas.toDataURL()，不需要 postMessage 桥。
  const canvas = el("canvas", {
    class: "ns-director-stage",
    attrs: { width: "960", height: "540" },
  }) as HTMLCanvasElement;
  const ctx2d = canvas.getContext("2d");
  if (ctx2d) {
    ctx2d.fillStyle = "#111";
    ctx2d.fillRect(0, 0, canvas.width, canvas.height);
    ctx2d.fillStyle = "#666";
    ctx2d.font = "16px sans-serif";
    ctx2d.fillText(t("3D 舞台（待接入 three.js 场景）"), 24, 48);
  }

  const status = el("div", { class: "ns-director-status", text: t("读取导演台状态…") });

  const shotBtn = btn(t("截图导出"), "camera", async () => {
    // 截图 = canvas.toDataURL()，直接交 host 落 gallery/Director/。
    const dataUrl = canvas.toDataURL("image/png");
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
  host.appendChild(row(canvas));

  // 状态轮询（每 4 秒重查一次，重启后自己接上）。
  const poll = window.setInterval(async () => {
    try {
      const res = await directorFetch<{ installed: boolean; hint: string }>("/director/status");
      status.textContent = res.installed ? t("3D 导演台") : t("3D 导演台未安装");
      if (res.hint) status.title = res.hint;
    } catch { /* 后端未就绪：保持上一帧 */ }
  }, DIRECTOR_STATUS_POLL_MS);
  onPageLeave(() => window.clearInterval(poll));

  // 场景重载：缺包 / 后端未就绪时 periodic 重画占位（v1 占 2D，三条�X门照旧）。
  const reload = window.setInterval(() => {
    if (ctx2d) {
      ctx2d.fillStyle = "#111";
      ctx2d.fillRect(0, 0, canvas.width, canvas.height);
      ctx2d.fillStyle = "#666";
      ctx2d.fillText(t("3D 舞台（待接入 three.js 场景）"), 24, 48);
    }
  }, DIRECTOR_SCENE_RELOAD_MS);
  onPageLeave(() => window.clearInterval(reload));
}

export default {
  render(host: HTMLElement, ctx: { query: Record<string, string> }): Promise<void> {
    return renderDirector(host, ctx);
  },
};
