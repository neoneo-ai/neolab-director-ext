/**
 * page.ts — 导演台页装配（阶段 2：3d-pose-art 库直渲）。
 *
 * iframe-free：import { createStage } from "3d-pose-art" 在页面自己的容器上直渲 3D
 * （three.js）。截图走 canvas.toDataURL()（scene.js preserveDrawingBuffer: true，缓冲恒有末帧），
 * 不需要 postMessage 桥。后端调用走 fetch 直接打本扩展自己的路由（/director/*）。
 *
 * 三条闸门（状态形状闸 / 自动重查 / 离页清理）照旧；v1 的 2D 占位与周期重画已移除——
 * 舞台现在是真 3D 渲染。import 次序就是求值次序：i18n-ext 必须先 import。
 */
import "./i18n-ext";
import { el, onPageLeave, t, tf, toast } from "./ext";
import { DIRECTOR_STATUS_POLL_MS } from "./context";
import { btn, row } from "./widgets";
import { createChrome } from "./chrome";
import { createStage } from "3d-pose-art";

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

  // 3D 舞台：createStage 无头直渲（无 iframe）。scene.js 把 renderer 画布 append 进容器。
  // 容器化尺寸（库 v0.1.1 ResizeObserver）：renderer 按 .ns-director-stage 容器 clientWidth/Height 适配；
  // assetBase 指向宿主伺服的模型前缀（/director-models/ → 库 public/），素体走真 GLB 而非程序化骨架。
  const stageHost = el("div", { class: "ns-director-stage" });
  const stage = createStage(stageHost, {
    ui: false,
    debug: false,
    autoStart: true,
    assetBase: "/director-models/",
  });

  const status = el("div", { class: "ns-director-status", text: t("读取导演台状态…") });

  const shotBtn = btn(t("截图导出"), "camera", async () => {
    // 截图 = renderer 画布 toDataURL（preserveDrawingBuffer: true，缓冲始终有上一帧）。
    const canvas = stageHost.querySelector("canvas");
    if (!canvas) {
      toast(t("舞台未就绪"));
      return;
    }
    const dataUrl = (canvas as HTMLCanvasElement).toDataURL("image/png");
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
  host.appendChild(row(stageHost));

  // 状态：首查一次 + 每 4 秒重查（重启后自己接上）。形状闸认 installed 是真布尔。
  const paintStatus = (res: { installed: boolean; hint?: string }) => {
    status.textContent = res.installed ? t("3D 导演台") : t("3D 导演台未安装");
    if (res.hint) status.title = res.hint;
  };
  const poll = window.setInterval(async () => {
    try {
      paintStatus(await directorFetch<{ installed: boolean; hint: string }>("/director/status"));
    } catch { /* 后端未就绪：保持上一帧 */ }
  }, DIRECTOR_STATUS_POLL_MS);
  directorFetch<{ installed: boolean; hint: string }>("/director/status")
    .then(paintStatus)
    .catch(() => { /* 后端未就绪 */ });

  // 离页：停轮询 + 销毁舞台（停渲染循环 + 释放 renderer，否则 rAF 泄漏）。
  onPageLeave(() => {
    window.clearInterval(poll);
    stage.destroy();
  });
}

export default {
  render(host: HTMLElement, ctx: { query: Record<string, string> }): Promise<void> {
    return renderDirector(host, ctx);
  },
};