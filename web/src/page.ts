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
import { el, EXT, onPageLeave, t, tf, toast } from "./ext";
import { streamLlmScript } from "./animation";
import { startAgentBridge } from "./agent-bridge";
import { DIRECTOR_STATUS_POLL_MS } from "./context";
import { btn, group, row, sel, field } from "./widgets";
import { createChrome } from "./chrome";
import { createPropsPanel } from "./props";
import { applyLibEntry, createPosePanel, loadPoseIndex } from "./pose";
import { createShotsPanel } from "./shots";
import { createSetsPanel } from "./sets";
import { createAnimationPanel } from "./animation";
import {
  ASPECT_OPTIONS, SCALE_OPTIONS, applyPose, frameShot, readNamedCameras, readPose, recropShot, writeNamedCameras,
} from "./camera";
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

async function renderDirector(host: HTMLElement, ctx?: { query: Record<string, string> }): Promise<void> {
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
  // 调试 / e2e 句柄：harness 与宿主工具按名取舞台（机位 / 布景层 / hostCommands）。
  (window as unknown as Record<string, unknown>).__DIRECTOR_STAGE__ = stage;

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
  // 外观 / 环境档：库的 look（暗场 / 摄影棚 / HDRI 等），从 meta/list 现读，宿主不复刻定义。
  const lookSel = sel([{ value: "", label: t("外观") }], "", (v) => { if (v) void stage.applyLook(v); });
  async function loadLooks(): Promise<void> {
    try {
      const res = await stage.hostCommands.dispatch("meta/list");
      const looks = ((res.data as { looks?: { key: string; label: string }[] })?.looks) || [];
      if (!looks.length) return;
      lookSel.replaceChildren(
        ...[{ value: "", label: t("外观") }, ...looks.map((l) => ({ value: l.key, label: l.label }))]
          .map((o) => el("option", { attrs: { value: o.value }, text: o.label })),
      );
    } catch { /* 读不到就留一个空档 */ }
  }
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
  // ── 撤销 / 重做：controller 的 history 只记姿势（拖拽 / 预设 / 套主体入栈），
  //    props 与机位不进栈 —— 撤销撤的是「姿势」，不是「场面」。 ──
  const undoBtn = btn(t("撤销"), "", () => { stage.getController()?.undo?.(); });
  const redoBtn = btn(t("重做"), "", () => { stage.getController()?.redo?.(); });

  // ── 走位（D8）：挪当前选中的角色。layout() 按人数重排 x，所以是「排完再改」。 ──
  const STEP = 0.25;
  const ROT_STEP = Math.PI / 12;
  function activeMemberId(): number | null {
    const list = stage.memberTransforms();
    return list.find((m) => m.active)?.id ?? list[0]?.id ?? null;
  }
  function nudgeMember(dx: number, dz: number, dRot = 0): void {
    const id = activeMemberId();
    if (id === null) { toast(t("场上没有角色")); return; }
    const cur = stage.memberTransforms().find((m) => m.id === id);
    if (!cur) return;
    stage.setMemberTransform(id, { x: cur.x + dx, z: cur.z + dz, rotationY: cur.rotationY + dRot });
  }
  const moveRow = row(
    btn(t("左移"), "", () => nudgeMember(-STEP, 0)),
    btn(t("右移"), "", () => nudgeMember(STEP, 0)),
    btn(t("前移"), "", () => nudgeMember(0, -STEP)),
    btn(t("后移"), "", () => nudgeMember(0, STEP)),
    btn(t("左转"), "", () => nudgeMember(0, 0, -ROT_STEP)),
    btn(t("右转"), "", () => nudgeMember(0, 0, ROT_STEP)),
  );

  // ── 参考图平面（D10）：上传描图板。data 模式内嵌 dataURL（>4M 库会拒）。 ──
  const refCount = el("span", { class: "ns-director-status", text: tf("参考图 {0} 张", 0) });
  const refFile = el("input", { attrs: { type: "file", accept: "image/*" } }) as HTMLInputElement;
  const refClearBtn = btn(t("清空参考图"), "", () => { stage.refPlanes.clear(); paintRefCount(); });
  function paintRefCount(): void {
    refCount.textContent = tf("参考图 {0} 张", stage.refPlanes.count());
  }
  refFile.onchange = () => void (async () => {
    const f = refFile.files?.[0];
    refFile.value = "";
    if (!f) return;
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const r = new FileReader();
      r.onload = () => resolve(String(r.result || ""));
      r.onerror = () => reject(new Error(t("读文件失败")));
      r.readAsDataURL(f);
    });
    const res = await stage.refPlanes.add({ src: { mode: "data", value: dataUrl } });
    if (!res.ok) { toast(tf("参考图加不上：{0}", res.error ?? "")); return; }
    paintRefCount();
    toast(t("参考图已加上"));
  })();

  // 人物显隐钮的文案同步：库进全景档会自己把素人关掉，钮上的字得跟着变，否则看着像失灵。
  function syncSubjectsBtn(): void {
    subjectsBtn.textContent = stage.subjectsVisible ? t("人物隐") : t("人物显");
  }

  // HDRI 全景：选 .exr/.hdr 载成环境并切到全景档；「回纯色」切回 look 的纯色底。
  const hdriFile = el("input", { attrs: { type: "file", accept: ".exr,.hdr" } }) as HTMLInputElement;
  // 留一份选中的 HDRI File：送 Blender 渲染时随请求上传，Blender 侧当环境光（IBL）。
  let lastHdriFile: File | null = null;
  const hdriColorBtn = btn(t("回纯色"), "", () => { stage.hdri.useColor(); syncSubjectsBtn(); });
  hdriFile.onchange = () => void (async () => {
    const f = hdriFile.files?.[0];
    hdriFile.value = "";
    if (!f) return;
    lastHdriFile = f;
    try {
      const r = await stage.hdri.loadFromFile(f);
      stage.hdri.useHdri();
      syncSubjectsBtn();
      toast(tf("已载入全景背景：{0}", r.label));
      if (sets.currentSet()) sets.clear(t("HDRI 接管：布景已清除"));
    } catch (e) { toast(tf("HDRI 载入失败：{0}", (e as Error).message)); }
  })();
  /* HDRI 选择：库下拉（<数据根>/director/hdri 的 symlink 目标，host 直读零上传）优先；
     本地文件上传兜底；都没选回 null（渲染不加环境光）。 */
  let selectedHdri = "";
  const hdriSel = el("select", { class: "ns-director-select", attrs: { title: t("HDRI 库") } }) as HTMLSelectElement;
  /* 下拉选中 = 一处选择两边同光：three.js 从 host 伺服 URL 载同一份 HDRI，Blender 走盘名。 */
  async function applyHdriSel(): Promise<void> {
    selectedHdri = hdriSel.value;
    if (!selectedHdri) return;
    try {
      const res = await fetch(`/director/hdri/file?name=${encodeURIComponent(selectedHdri)}`);
      if (!res.ok) throw new Error(`http_${res.status}`);
      const blob = await res.blob();
      const f = new File([blob], selectedHdri);
      const r = await stage.hdri.loadFromFile(f);
      stage.hdri.useHdri();
      syncSubjectsBtn();
      toast(tf("已载入全景背景：{0}", r.label));
      if (sets.currentSet()) sets.clear(t("HDRI 接管：布景已清除"));
    } catch (e) { toast(tf("HDRI 载入失败：{0}", (e as Error).message)); }
  }
  hdriSel.onchange = () => void applyHdriSel();
  void (async () => {
    try {
      const r = await directorFetch<{ hdris: Array<{ name: string; size: number }> }>("/director/hdri");
      const opts = [el("option", { attrs: { value: "" }, text: t("本地文件") })];
      for (const h of r.hdris ?? []) {
        opts.push(el("option", { attrs: { value: h.name }, text: `${h.name}（${(h.size / 1e6).toFixed(1)}MB）` }));
      }
      hdriSel.replaceChildren(...opts);
    } catch { /* 库不在：留空选项 */ }
  })();
  const hdriPayload = async (): Promise<Record<string, string> | null> => {
    if (selectedHdri) return { hdriName: selectedHdri };
    if (!lastHdriFile) return null;
    const buf = await lastHdriFile.arrayBuffer();
    return { hdri: abToB64(buf), hdriName: lastHdriFile.name };
  };

  /* 与布景互斥（2026-12-26 用户口径）：HDRI 与布景仅保留一个，以最后加载为准。
     布景上台时把 HDRI 收回纯色并忘掉文件——送 Blender 渲染不再带环境光过去打架。 */
  function clearHdriForSet(): void {
    if (!selectedHdri && !lastHdriFile) return;
    stage.hdri.useColor();
    selectedHdri = "";
    lastHdriFile = null;
    hdriSel.value = "";
    syncSubjectsBtn();
  }

  // 人物显隐：库进全景档默认把素人关掉（灰模+实拍同框不搭），导演台 ui:false 没工具栏钮，这里补一个。
  const subjectsBtn = btn(t("人物隐"), "", () => {
    stage.setSubjectsVisible(!stage.subjectsVisible);
    syncSubjectsBtn();
  });
  // 材质档：黏土（previz 统一质感）/ 源材质（保留源 GLB 贴图，出片级 PBR）。
  const matBtn = btn(stage.materialMode === "source" ? t("黏土") : t("源材质"), "", () => {
    const src = stage.materialMode !== "source";
    stage.setMaterialMode(src ? "source" : "clay");
    matBtn.textContent = src ? t("黏土") : t("源材质");
  });

  const popCast = chrome.popPanel({ key: "cast", label: t("角色与外观"), iconKey: "user", side: "left" });
  popCast.append(
    group(t("素体"), row(castSel), row(addBtn, removeBtn), row(countEl, subjectsBtn)),
    group(t("外观"), row(lookSel, matBtn), row(hdriSel), row(hdriFile, hdriColorBtn)),
    group(t("走位"), moveRow),
    group(t("参考图"), refFile, row(refClearBtn, refCount)),
    group(t("编辑"), row(undoBtn, redoBtn)),
  );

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
  // ── 镜头语言：景别 / 角度沿当前视线推近拉远、抬压；命名机位存召回。 ──
  const SHOT_FACTORS = [
    { key: "wide", label: t("远景"), factor: 1.8 },
    { key: "full", label: t("全身"), factor: 1.2 },
    { key: "medium", label: t("中景"), factor: 1.0 },
    { key: "close", label: t("近景"), factor: 0.65 },
    { key: "closeup", label: t("特写"), factor: 0.4 },
  ];
  const shotBtns = SHOT_FACTORS.map((s) => btn(s.label, "", () => frameShot(stage, s.factor)));
  const elevBtns = [
    btn(t("平视"), "", () => frameShot(stage, 1, 0)),
    btn(t("俯视"), "", () => frameShot(stage, 1, 0.5)),
    btn(t("仰视"), "", () => frameShot(stage, 1, -0.5)),
  ];
  const camName = el("input", {
    class: "ns-director-prop-name",
    attrs: { type: "text", spellcheck: "false", placeholder: t("机位名（例：开场正面 · 存机位）") },
  }) as HTMLInputElement;
  let namedCams = readNamedCameras();
  const camChips = el("div", { class: "ns-director-chips" });
  function repaintCamChips(): void {
    camChips.replaceChildren(...namedCams.map((c) => {
      const b = el("button", {
        class: "ns-director-chip", attrs: { type: "button", title: t("召回这个机位") }, text: c.name,
      }) as HTMLButtonElement;
      b.onclick = () => applyPose(stage, c.pose);
      return b;
    }));
  }
  const camSaveBtn = btn(t("存机位"), "plus", () => {
    const name = camName.value.trim();
    const pose = readPose(stage);
    if (!name || !pose) { toast(name ? t("舞台未就绪") : t("先写机位名")); return; }
    namedCams = [...namedCams.filter((c) => c.name !== name), { name, pose }];
    writeNamedCameras(namedCams);
    camName.value = "";
    repaintCamChips();
    toast(tf("已存机位：{0}", name));
  });
  repaintCamChips();

  // ── 输出规格：截图的画幅比 / 分辨率倍率（离屏裁切，不动 live renderer）。 ──
  const aspectSel = sel(ASPECT_OPTIONS.map((o) => ({ value: o.key, label: o.label })), "orig", () => {});
  const scaleSel = sel(SCALE_OPTIONS.map((s) => ({ value: String(s), label: `${s}x` })), "1", () => {});

  // 裁切参考框：画布上框出「截图会保留」的那一块，不然选完画幅比看不出裁掉哪边。
  const cropGuide = el("div", { class: "ns-director-crop" });
  cropGuide.hidden = true;
  stageHost.appendChild(cropGuide);
  function updateCropGuide(): void {
    const aspect = ASPECT_OPTIONS.find((o) => o.key === aspectSel.value)?.value ?? null;
    const w = stageHost.clientWidth;
    const h = stageHost.clientHeight;
    if (!aspect || !w || !h) { cropGuide.hidden = true; return; }
    // cover 裁切：画布比目标宽 → 裁左右（保留全高）；比目标窄 → 裁上下（保留全宽）。保留区居中。
    let cw = w;
    let ch = h;
    if (w / h > aspect) cw = h * aspect;
    else ch = w / aspect;
    cropGuide.hidden = false;
    cropGuide.style.left = `${(w - cw) / 2}px`;
    cropGuide.style.top = `${(h - ch) / 2}px`;
    cropGuide.style.width = `${cw}px`;
    cropGuide.style.height = `${ch}px`;
  }
  aspectSel.addEventListener("change", updateCropGuide);
  new ResizeObserver(updateCropGuide).observe(stageHost);

  const popView = chrome.popPanel({ key: "view", label: t("视角"), iconKey: "camera", side: "right" });
  popView.append(
    group(t("视角"), field(t("fov"), fovInput), row(resetBtn)),
    group(t("景别"), row(...shotBtns)),
    group(t("角度"), row(...elevBtns)),
    group(t("命名机位"), row(camName, camSaveBtn), camChips),
    group(t("输出规格"), row(aspectSel, scaleSel)),
  );
  // 弹层壳子也要挂上版面：popPanel 只造不挂，不挂的话 chip 点亮了面板也渲染不出来。
  host.append(popCast, popView);

  // ── 截图：stage.snapshot()（藏掉关节球 / gizmo / 参考图平面的干净帧）→ gallery/Director/ ──
  //    导出是两条出口共用的同一条路：「截图导出」只报文件名；「送生成」再多写一个 director 交接口。
  const exportFrame = async (): Promise<{ filename: string; id: string } | null> => {
    const raw = stage.snapshot();
    if (!raw) {
      toast(t("舞台未就绪"));
      return null;
    }
    // 输出规格：离屏裁切到目标画幅比 / 倍率，不动 live renderer。
    const aspect = ASPECT_OPTIONS.find((o) => o.key === aspectSel.value)?.value ?? null;
    const dataUrl = await recropShot(raw, aspect, Number(scaleSel.value) || 1);
    return directorFetch<{ filename: string; id: string }>("/director/export-screenshot", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ data: dataUrl, name: "director_shot" }),
    });
  };
  const takeShot = async (): Promise<void> => {
    try {
      const res = await exportFrame();
      if (res) toast(tf("已导出帧：{0}", res.filename));
    } catch (exc) {
      toast(String(exc instanceof Error ? exc.message : exc));
    }
  };
  // 送生成（E12）：截图落 gallery + 写 director 交接口；开「生视频」页自动进首帧（图生视频）。
  const sendToGen = async (): Promise<void> => {
    try {
      const res = await exportFrame();
      if (!res) return;
      EXT.handoff.set("director", { id: res.id, label: t("导演台镜头") });
      toast(t("已送生成：开「生视频」页自动进全参考"));
    } catch (exc) {
      toast(String(exc instanceof Error ? exc.message : exc));
    }
  };
  // 送到画布（F14 起步）：截图落 gallery + 写 director-canvas 交接口；画布页起手自动摆一张图片节点。
  const sendToCanvas = async (): Promise<void> => {
    try {
      const res = await exportFrame();
      if (!res) return;
      EXT.handoff.set("director-canvas", {
        path: res.id,
        shot: currentShot ? { id: currentShot.id, label: currentShot.label } : null,
      });
      toast(t("已送到画布：开画布页自动摆上一张"));
    } catch (exc) {
      toast(String(exc instanceof Error ? exc.message : exc));
    }
  };
  // 送 Blender 渲染（最小闭环）：stage.exportSceneGLB() → base64 → host spawn headless blender → 帧落 gallery。
  const abToB64 = (buf: ArrayBuffer): string => {
    const bytes = new Uint8Array(buf);
    let binary = "";
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
    return btoa(binary);
  };
  // Blender 弹层（收成一个钮）：描述框（留空=直渲，填了=LLM 写 bpy look）+ 渲染钮 + flipbook 结果同屏。
  const BPY_LOOK_SYSTEM = [
    "你是 Blender Python（bpy）脚本助手。当前 Blender 场景已导入好一个 glb（蒙皮角色 + 道具 + 地面 + 相机），",
    "基础相机 / 一盏太阳光 / 渲染引擎已设好，你的脚本在其后执行。",
    "只输出一段 Python 代码（不要 markdown 围栏、不要解释、不要 import glb、不要 read_homefile），",
    "用 bpy 按用户描述设置：光照（灯 / 世界环境）、材质、相机微调、色彩管理、渲染引擎与分辨率。",
    "可用命名空间：bpy、math、os。场景对象在 bpy.context.scene.objects / bpy.data 里。",
    "保持脚本短、副作用轻；不要删除已有对象。",
  ].join("\n");
  let lastBlenderFrames: string[] = [];
  const blenderModal = chrome.makeModal({ storageKey: "neo_studio_director_blendermodal", scope: "director" });
  const lookInput = el("textarea", {
    class: "ns-director-anim-input",
    attrs: { rows: "3", spellcheck: "false", placeholder: t("描述想要的 look（留空直渲）。例：黄昏暖光、柔和阴影、胶片感") },
  }) as HTMLTextAreaElement;
  const blenderBtn = el("button", { class: "ns-director-btn", text: t("渲染") }) as HTMLButtonElement;
  const blenderImg = el("img", { class: "ns-director-img", attrs: { draggable: "false", alt: t("Blender 结果") } }) as HTMLImageElement;
  const blenderCap = el("div", { class: "ns-director-status", text: "" });
  let flipTimer = 0;
  let flipIdx = 0;
  function stopFlip(): void {
    if (flipTimer) { window.clearInterval(flipTimer); flipTimer = 0; }
  }
  function paintFlip(): void {
    if (!lastBlenderFrames.length) { blenderCap.textContent = t("还没有 Blender 结果"); return; }
    blenderImg.src = EXT.assetUrl(lastBlenderFrames[flipIdx], "thumb");
    blenderCap.textContent = tf("第 {0} / {1} 帧", flipIdx + 1, lastBlenderFrames.length);
  }
  function startFlip(): void {
    stopFlip();
    flipIdx = 0;
    paintFlip();
    if (lastBlenderFrames.length > 1) {
      flipTimer = window.setInterval(() => { flipIdx = (flipIdx + 1) % lastBlenderFrames.length; paintFlip(); }, 1000 / 12);
    }
  }
  blenderModal.setContent(el("div", { class: "ns-director-anim-pane" }, [
    lookInput,
    el("div", { class: "ns-director-row" }, [blenderBtn]),
    blenderImg,
    blenderCap,
  ]));
  blenderModal.setOnClose(() => stopFlip());
  host.appendChild(blenderModal.el);
  async function renderToBlender(): Promise<void> {
    const desc = lookInput.value.trim();
    blenderBtn.disabled = true;
    try {
      let look = "";
      if (desc) look = await streamLlmScript({ task: "chat", system: BPY_LOOK_SYSTEM, prompt: desc, temperature: 0.2 }, () => { /* 静默收流 */ });
      const buf = await stage.exportSceneGLB();
      // 运动：按当前 clip 时长渲序列（12fps 预览、封顶 48 帧）；没绑 clip 退单帧。
      let dur = 0;
      try {
        const st = await stage.hostCommands.dispatch("playback/state");
        dur = Number((st.data as { duration?: number } | undefined)?.duration) || 0;
      } catch { dur = 0; }
      const fps = 12;
      const frames = dur > 0 ? Math.min(48, Math.max(2, Math.round(dur * fps))) : 1;
      const hd = await hdriPayload();
      const res = await directorFetch<{ frames: string[] }>("/director/blender/render", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ glb: abToB64(buf), frames, fps, engine: "EEVEE", name: "director_scene", look, ...(hd ?? {}) }),
      });
      lastBlenderFrames = res.frames;
      toast(tf("Blender 出帧：{0} 张", res.frames.length));
      startFlip();
    } catch (exc) {
      toast(tf("Blender 渲染失败：{0}", (exc as Error).message));
    } finally {
      blenderBtn.disabled = false;
    }
  }
  blenderBtn.onclick = () => void renderToBlender();
  chrome.dockAction("right", { label: t("Blender"), iconKey: "cube", action: () => { blenderModal.open(t("Blender")); startFlip(); } });
  chrome.dockAction("right", { label: t("截图导出"), iconKey: "image", action: () => void takeShot() });
  chrome.dockAction("right", { label: t("送生成"), iconKey: "send", action: () => void sendToGen() });
  chrome.dockAction("right", { label: t("送到画布"), iconKey: "folder", action: () => void sendToCanvas() });

  // ── 道具：摆物件归导演台（姿势页管摆人）。动作走 stage.hostCommands 的 prop/* ──
  const props = createPropsPanel(stage, chrome.makeModal, { onAdded: () => sets.reground() });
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

  // ── 镜头：把当前场面（机位+姿势+道具）存成一条镜头、列表里载入切场。 ──
  //    currentShot 记「现在场上是哪条镜头」：送到画布时把它的 id/label 带进节点，做互链。
  let currentShot: { id: string; label: string } | null = null;
  const shots = createShotsPanel(stage, chrome.makeModal, (loaded) => {
    currentShot = loaded;
    refreshCount();
    void props.refresh();
    // 镜头存档里的布景摆位：套回舞台（布景名不对会先装载那套布景）。
    void sets.applyLayout((loaded.file as Record<string, unknown> | undefined)?.sets).then(() => sets.reground());
  }, () => sets.serializeLayout());
  let shotsChip: HTMLButtonElement | null = null;
  shotsChip = chrome.dockAction("left", {
    label: t("镜头"),
    iconKey: "film",
    action: () => { shots.open(); if (shotsChip) chrome.paintDockModal(shotsChip, shots.modal); },
  });
  host.appendChild(shots.modalEl);

  // ── 布景：Blender 场景库的 glb 装进舞台当静态布景层（sets.ts）；布景相机接管机位。 ──
  const sets = createSetsPanel(stage, chrome.makeModal, { onSetLoaded: () => clearHdriForSet() });
  let setsChip: HTMLButtonElement | null = null;
  setsChip = chrome.dockAction("left", {
    label: t("布景"),
    iconKey: "folder",
    action: () => { sets.open(); if (setsChip) chrome.paintDockModal(setsChip, sets.modal); },
  });
  host.appendChild(sets.modalEl);

  // 深链（#/director?shot=<id>）：从画布节点「在导演台打开」过来时按镜头存档复原场面，
  // 并把 currentShot 记上 —— 之后「送到画布」就带着这条链回去。
  const deepShot = ctx?.query?.shot ? String(ctx.query.shot) : "";
  if (deepShot) {
    void stage.ready.then(async () => {
      try {
        const rec = await directorFetch<{ label?: string; file: Record<string, unknown> }>("/director/shots/load", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ id: deepShot }),
        });
        await stage.applySceneFile(rec.file, {});
        currentShot = { id: deepShot, label: String(rec.label ?? deepShot) };
        refreshCount();
        void props.refresh();
        void sets.applyLayout((rec.file as Record<string, unknown>).sets).then(() => sets.reground());
      } catch { /* 读不到就留默认布景 */ }
    });
  }

  // ── 默认布景：开页即装 neon 巷（2026-12-26 用户口径）；深链镜头自带布景时由 applyLayout 覆盖。 ──
  if (!deepShot) void sets.load("neon.glb").catch(() => undefined);

  // ── 页级动作（hostCommands 词表之外的：机位 / 走位 / HDRI / 材质 / 人物显隐）──
  //    与页上按钮同源：camera/frame 就是景别 · 角度钮那支 frameShot，member/move 就是走位钮，
  //    hdri/set 就是 HDRI 下拉。其余动作走库命令通道（hostCommands.dispatch）——
  //    词表住库，页面不复刻；agent 先 action="actions" 自述全清单。
  const PAGE_ACTIONS: Record<string, (args: Record<string, unknown>) => Promise<Record<string, unknown>>> = {
    actions: async () => ({
      actions: [...stage.hostCommands.actions(), ...Object.keys(PAGE_ACTIONS)],
    }),
    'member/list': async () => ({ members: stage.memberTransforms() }),
    'member/move': async (args) => {
      const list = stage.memberTransforms();
      const raw = args.id;
      const id = raw === undefined || raw === null || raw === ''
        ? (list.find((m) => m.active)?.id ?? list[0]?.id ?? null)
        : Number(raw);
      const cur = list.find((m) => m.id === id);
      if (cur === undefined) throw new Error(`场上没有这个角色（id=${String(raw ?? '')}）`);
      const num = (v: unknown, fallback: number): number =>
        (v === undefined || v === null || v === '' ? fallback : Number(v));
      const out = stage.setMemberTransform(id, {
        x: num(args.x, cur.x + num(args.dx, 0)),
        z: num(args.z, cur.z + num(args.dz, 0)),
        rotationY: num(args.rotationY, cur.rotationY + num(args.dRot, 0)),
      });
      return { transform: out };
    },
    'pose/list': async (args) => {
      // 姿势库检索（库条目可数百；q 词面命中 label / id / 中文分类 / 英文 tags / 组键）。
      // 结果有顶：默认 16 条（TOOL_RESULT_MAX 4000 字的回喂预算内），limit 提到顶 100；
      // 命中超顶出 truncated 明账 —— 收窄 q 或提 limit 是显式决定，不静默截断。
      const idx = await loadPoseIndex();
      const q = String(args.q ?? "").trim().toLowerCase();
      const group = String(args.group ?? "").trim();
      const gender = String(args.gender ?? "").trim();
      let matched = idx.entries;
      if (group) matched = matched.filter((e) => (e.groups || []).includes(group));
      if (gender) matched = matched.filter((e) => (e.gender || "") === gender);
      if (q) {
        matched = matched.filter((e) =>
          [e.label, e.id, ...(e.categories || []), ...(e.tags || []), ...(e.groups || [])]
            .join(" ").toLowerCase().includes(q));
      }
      const limitRaw = Number(args.limit ?? 0);
      const limit = Number.isFinite(limitRaw) && limitRaw > 0 ? Math.min(100, Math.floor(limitRaw)) : 16;
      const shown = matched.slice(0, limit);
      const out: Record<string, unknown> = {
        total: idx.entries.length,
        matched: matched.length,
        limit,
        truncated: matched.length > shown.length,
        entries: shown.map((e) => ({
          id: e.id, label: e.label || e.id,
          groups: e.groups || [], categories: e.categories || [], tags: e.tags || [],
          gender: e.gender || "", people: e.people ?? 0, props: e.props ?? 0,
        })),
      };
      // 分组词表要钱（58 条 zh / group）：默认不带，withCategories 显式要才给。
      if (args.withCategories === true) {
        out.categories = idx.categories.map((c) => ({ id: c.id, zh: c.zh || "", group: c.group || "" }));
      }
      return out;
    },
    'pose/apply': async (args) => {
      const id = String(args.id ?? "").trim();
      if (!id) throw new Error("pose/apply 要 id（pose/list 里挑）");
      const idx = await loadPoseIndex();
      const hit = idx.entries.find((e) => e.id === id);
      if (!hit) throw new Error(`姿势库里没有：${id}`);
      await stage.ready;
      const r = await applyLibEntry(stage, hit);
      return { id, label: r.label };
    },
    'camera/read': async () => ({ pose: readPose(stage) }),
    'camera/frame': async (args) => {
      frameShot(stage, Number(args.factor ?? 1) || 1, Number(args.elev ?? 0) || 0);
      return { pose: readPose(stage) };
    },
    'camera/pose': async (args) => {
      const pose = (args.pose && typeof args.pose === 'object' ? args.pose : args) as Record<string, unknown>;
      const position = pose.position as number[] | undefined;
      const target = pose.target as number[] | undefined;
      const fov = Number(pose.fov ?? 50);
      if (!Array.isArray(position) || !Array.isArray(target)) throw new Error("camera/pose 要 position / target / fov");
      applyPose(stage, { position, target, fov });
      if (stage.camera) fovInput.value = String(Math.round(fov));
      return { pose: readPose(stage) };
    },
    'camera/fov': async (args) => {
      // 与 fov 滑杆同窗（20-75）：越界收进窗内，不静默照单全收。
      const fov = Math.min(75, Math.max(20, Number(args.fov ?? 50) || 50));
      if (stage.camera) {
        stage.camera.fov = fov;
        stage.camera.updateProjectionMatrix();
        fovInput.value = String(Math.round(fov));
      }
      return { fov };
    },
    'hdri/set': async (args) => {
      if (args.clear === true) {
        stage.hdri.useColor();
        selectedHdri = "";
        hdriSel.value = "";
        syncSubjectsBtn();
        return { mode: "color" };
      }
      const name = String(args.name ?? "").trim();
      if (!name) throw new Error("hdri/set 要 name（HDRI 库里的名字）或 clear");
      const res = await fetch(`/director/hdri/file?name=${encodeURIComponent(name)}`);
      if (!res.ok) throw new Error(`http_${res.status}`);
      const blob = await res.blob();
      const r = await stage.hdri.loadFromFile(new File([blob], name));
      stage.hdri.useHdri();
      selectedHdri = name;
      hdriSel.value = name;
      syncSubjectsBtn();
      if (sets.currentSet()) sets.clear(t("HDRI 接管：布景已清除"));
      return { mode: "hdri", label: r.label };
    },
    'materials/set': async (args) => {
      const mode = String(args.mode ?? "") === "source" ? "source" : "clay";
      stage.setMaterialMode(mode);
      return { mode: stage.materialMode };
    },
    'subjects/visible': async (args) => {
      const on = args.on !== false;
      stage.setSubjectsVisible(on);
      syncSubjectsBtn();
      return { subjectsVisible: stage.subjectsVisible };
    },
  };

  // ── Agent 命令桥（D3）：宿主工具入队命令 → 页执行并回结果（agent-bridge.ts 轮询领取）。 ──
  //    scene/export = 序列化 live 舞台；scene/apply = 整场替换（currentShot 也记上，「送到画布」带链回去）；
  //    snapshot = 按当前已选输出规格裁切的干净帧（宿主侧落 gallery/Director/）；
  //    stage/action = director_stage 的通用动作：页级动作先认，其余走库命令通道。
  const bridge = startAgentBridge({
    "stage/action": async (args) => {
      const action = String(args.action ?? "");
      if (!action) throw new Error("缺少 action");
      const actionArgs = (args.args && typeof args.args === "object" ? args.args : {}) as Record<string, unknown>;
      const pageAction = PAGE_ACTIONS[action];
      if (pageAction) return pageAction(actionArgs);
      const res = await stage.hostCommands.dispatch(action, actionArgs);
      if (!res.ok) throw new Error(res.error || `动作失败：${action}`);
      return (res.data ?? {}) as Record<string, unknown>;
    },
    "scene/export": async () => {
      await stage.ready;
      return { file: stage.exportSceneFile({}) };
    },
    "scene/apply": async (args) => {
      await stage.ready;
      const file = args.file as Record<string, unknown> | undefined;
      if (!file || !Array.isArray(file.subjects)) throw new Error("不是场景文件（要带 subjects 数组）");
      const r = await stage.applySceneFile(file, {});
      const shotId = args.id ? String(args.id) : "";
      if (shotId) {
        currentShot = { id: shotId, label: args.label ? String(args.label) : shotId };
        refreshCount();
        void props.refresh();
      }
      return {
        rigsApplied: Number((r as { rigsApplied?: unknown } | null)?.rigsApplied) || 0,
        propsApplied: Number((r as { propsApplied?: unknown } | null)?.propsApplied) || 0,
        people: stage.members().length,
      };
    },
    snapshot: async () => {
      await stage.ready;
      const raw = stage.snapshot();
      if (!raw) throw new Error("舞台未就绪");
      const aspect = ASPECT_OPTIONS.find((o) => o.key === aspectSel.value)?.value ?? null;
      const dataUrl = await recropShot(raw, aspect, Number(scaleSel.value) || 1);
      return { dataUrl };
    },
  });

  // ── 动画：自然语言 → LLM 写节拍脚本 → timeline/script 展开播放（带 move 的拍角色真的挪位）。 ──
  const anim = createAnimationPanel(stage, chrome.makeModal);
  let animChip: HTMLButtonElement | null = null;
  animChip = chrome.dockAction("left", {
    label: t("动画"),
    iconKey: "sparkles",
    action: () => { anim.open(); if (animChip) chrome.paintDockModal(animChip, anim.modal); },
  });
  host.appendChild(anim.modalEl);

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
      void loadLooks();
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
    bridge.stop();
    document.removeEventListener("keydown", onKey);
    chrome.detach();
    props.close();
    pose.close();
    shots.close();
    sets.close();
    anim.close();
    stopFlip();
    blenderModal.close();
    stage.destroy();
  });
}

export default {
  render(host: HTMLElement, ctx: { query: Record<string, string> }): Promise<void> {
    return renderDirector(host, ctx);
  },
};