/**
 * page.ts — 导演台页装配（摆镜头闭环：调度 + 机位 + 截图 + 道具）。
 *
 * 画布外壳照姿势页那一套：画布吃满整页，控件浮在左右两条透明工具条上，点开弹层。
 * 不在画布上方压一条实心工具栏 —— 导演台与姿势页是同一类页面，外壳应当一致。
 *
 * iframe-free：import { createStage } from "3d-pose-art" 在页面自己的容器上直渲 3D
 * （three.js）。导演台 = 摆镜头：多角色调度（加/减素体）、机位（fov / 重置视角）、
 * 镜头截图（stage.snapshot → gallery/Director/）与道具（摆物件归这边，姿势页管摆人）。
 */
import "./i18n-ext";
import { el, onPageLeave, t, tf, toast } from "./ext";
import { DIRECTOR_STATUS_POLL_MS } from "./context";
import { btn, group, row, sel, field } from "./widgets";
import { createChrome } from "./chrome";
import { createPropsPanel } from "./props";
import { createPosePanel } from "./pose";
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

interface ViewState {
  position: number[];
  target: number[];
  fov: number;
}

async function renderDirector(host: HTMLElement, _ctx?: { query: Record<string, string> }): Promise<void> {
  host.className = "ns-page ns-director";
  host.replaceChildren();

  const chrome = createChrome(host);

  // 3D 舞台：满幅直渲。容器化尺寸（库 ResizeObserver）按 .ns-director-stage 适配；
  // assetBase 指向宿主伺服的模型前缀（/director-models/ → 库 public/），素体走真 GLB。
  const stageHost = el("div", { class: "ns-director-stage" });
  host.appendChild(stageHost);
  const stage = createStage(stageHost, {
    ui: false,
    debug: false,
    autoStart: true,
    assetBase: "/director-models/",
  });

  // 状态行不占工具条：它是诊断信息，不是控件，落在左条最前一颗淡字上。
  const status = el("span", { class: "ns-director-status", text: t("读取导演台状态…") });
  chrome.dockL.append(status);

  // ── 调度：加 / 减角色（stage.addMember / removeMember / members）──
  // 键名 = 3d-pose-art 的素体键，都是宿主 /director-models/ 伺服得到的标准基座。
  const castOptions = [
    { value: "bodyMale", label: t("标准男") },
    { value: "bodyFemale", label: t("标准女") },
    { value: "ybot", label: "Y Bot" },
    { value: "soldier", label: t("士兵") },
  ];
  let castKey = "bodyMale";
  const castSel = sel(castOptions, castKey, (v) => { castKey = v; });
  const countEl = el("span", { class: "ns-director-status", text: t("场上 1 人") });
  const refreshCount = (): void => {
    try {
      countEl.textContent = tf("场上 {0} 人", stage.members().length);
    } catch {
      /* 未就绪：保持上一帧 */
    }
  };
  const addBtn = btn(t("加角色"), "plus", async () => {
    try {
      await stage.ready;
      await stage.addMember(castKey);
      refreshCount();
    } catch (exc) {
      toast(String(exc instanceof Error ? exc.message : exc));
    }
  });
  const removeBtn = btn(t("减角色"), "cross", async () => {
    try {
      await stage.ready;
      await stage.removeMember();
      refreshCount();
    } catch (exc) {
      toast(String(exc instanceof Error ? exc.message : exc));
    }
  });
  const popCast = chrome.popPanel({ key: "cast", label: t("角色与外观"), iconKey: "user", side: "left" });
  popCast.append(group(t("素体"), row(castSel), row(addBtn, removeBtn), row(countEl)));

  // ── 机位：fov 滑杆 + 重置视角（stage.camera / orbit）──
  const fovInput = el("input", {
    class: "ns-director-fov",
    attrs: { type: "range", min: "20", max: "75", step: "1", value: "50" },
  }) as HTMLInputElement;
  fovInput.addEventListener("input", () => {
    if (!stage.camera) return;
    stage.camera.fov = Number(fovInput.value);
    stage.camera.updateProjectionMatrix();
  });
  let initialView: ViewState | null = null;
  const resetBtn = btn(t("重置视角"), "history", () => {
    if (!initialView || !stage.camera || !stage.orbit) return;
    stage.camera.position.fromArray(initialView.position);
    stage.orbit.target.fromArray(initialView.target);
    stage.camera.fov = initialView.fov;
    stage.camera.updateProjectionMatrix();
    stage.orbit.update();
    fovInput.value = String(Math.round(initialView.fov));
  });
  const popView = chrome.popPanel({ key: "view", label: t("视角"), iconKey: "camera", side: "right" });
  popView.append(group(t("视角"), field(t("fov"), fovInput), row(resetBtn)));
  // 弹层壳子也要挂上版面：popPanel 只造不挂，不挂的话 chip 点亮了面板也渲染不出来。
  host.append(popCast, popView);

  // ── 截图：stage.snapshot()（藏掉关节球 / gizmo / 参考图平面的干净帧）→ gallery/Director/ ──
  const takeShot = async (): Promise<void> => {
    const dataUrl = stage.snapshot();
    if (!dataUrl) {
      toast(t("舞台未就绪"));
      return;
    }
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
  };
  chrome.dockAction("right", { label: t("截图导出"), iconKey: "image", action: () => void takeShot() });

  // ── 道具：摆物件归导演台（姿势页管摆人）。动作走 stage.hostCommands 的 prop/* ──
  const props = createPropsPanel(stage, chrome.makeModal);
  let propsChip: HTMLButtonElement | null = null;
  propsChip = chrome.dockAction("left", {
    label: t("道具"),
    iconKey: "cube",
    action: () => { props.open(); if (propsChip) chrome.paintDockModal(propsChip, props.modal); },
  });
  host.appendChild(props.modalEl);

  // ── 姿势：摆姿势归导演台这边也配一份（只套当前素体，不动场上其他人）──
  const pose = createPosePanel(stage, chrome.makeModal);
  let poseChip: HTMLButtonElement | null = null;
  poseChip = chrome.dockAction("left", {
    label: t("姿势"),
    iconKey: "pose",
    action: () => { pose.open(); if (poseChip) chrome.paintDockModal(poseChip, pose.modal); },
  });
  host.appendChild(pose.modalEl);

  // ── 默认布景：素体开场是绑定姿势（T 字），看着怪 —— 套库里的「自然站姿」。
  //    preset/apply 只打当前素体（rig() 就是活动控制器），所以默认是一个人站在这个场面里；
  //    要两个人各摆各的，得等库给「按成员摆姿势」的入口，现在套不了第二个。 ──
  async function stageDefaultScene(): Promise<void> {
    try { await stage.hostCommands.dispatch("preset/apply", { key: "stand" }); } catch { /* 预设没套上就留绑定姿势 */ }
    for (const key of ["builtin:chair", "builtin:table"]) {
      try { await stage.hostCommands.dispatch("prop/add", { key }); } catch { /* 道具表没有就算了 */ }
    }
    // 默认布景不带关节球：导演台摆的是镜头与场面，手动摆关节留给姿势面板的开关。
    try { await stage.hostCommands.dispatch("posemode/set", { on: false }); } catch { /* 未就绪就算了 */ }
    // 布景换了人数（补到两个人）：就绪时那次 refreshCount 跑在布景之前，得补一次。
    refreshCount();
  }

  // 就绪后：暗色外观（与姿势页同一档）+ 默认布景 + 记初始机位 + 同步 fov 滑杆 + 场上人数 + 道具表。
  stage.ready
    .then(() => {
      stage.applyLook("dark");
      void stageDefaultScene();
      refreshCount();
      if (stage.camera && stage.orbit) {
        initialView = {
          position: stage.camera.position.toArray(),
          target: stage.orbit.target.toArray(),
          fov: stage.camera.fov,
        };
        fovInput.value = String(Math.round(initialView.fov));
      }
      void props.refresh();
    })
    .catch(() => {
      /* 回落程序化骨架也 resolve true；真失败保持空机位，重置按钮自守卫 */
    });
  chrome.setChrome(true);

  // ── 状态：首查一次 + 每 4 秒重查（重启后自己接上）。形状闸认 installed 是真布尔。──
  const paintStatus = (res: { installed: boolean; hint?: string }) => {
    status.textContent = res.installed ? t("3D 导演台") : t("3D 导演台未安装");
    if (res.hint) status.title = res.hint;
  };
  const poll = window.setInterval(async () => {
    try {
      paintStatus(await directorFetch<{ installed: boolean; hint: string }>("/director/status"));
    } catch {
      /* 后端未就绪：保持上一帧 */
    }
  }, DIRECTOR_STATUS_POLL_MS);
  directorFetch<{ installed: boolean; hint: string }>("/director/status")
    .then(paintStatus)
    .catch(() => {
      /* 后端未就绪 */
    });

  // ── 快捷键：Delete / Backspace 删画布上选中的东西（点中的物体优先，没物体选中时删当前素体）。
  //    库里的 deleteSelected 本来就接在 controls.js 的按键上，ui:false 不挂那套，这里自己绑。
  //    焦点在输入框 / 下拉 / 可编辑区里时不劫持：那些控件里退格是删字，不是删人。 ──
  const onKey = (e: KeyboardEvent): void => {
    if (e.key !== "Delete" && e.key !== "Backspace") return;
    const target = e.target as HTMLElement | null;
    const tag = target?.tagName ?? "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
    if (stage.deleteSelected()) {
      e.preventDefault();
      refreshCount();
      void props.refresh();
    }
  };
  document.addEventListener("keydown", onKey);

  // 离页：停轮询 + 摘全局监听 + 收弹窗 + 销毁舞台（停渲染循环 + 释放 renderer，否则 rAF 泄漏）。
  onPageLeave(() => {
    window.clearInterval(poll);
    document.removeEventListener("keydown", onKey);
    chrome.detach();
    props.close();
    pose.close();
    stage.destroy();
  });
}

export default {
  render(host: HTMLElement, ctx: { query: Record<string, string> }): Promise<void> {
    return renderDirector(host, ctx);
  },
};