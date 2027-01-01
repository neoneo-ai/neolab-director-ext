/**
 * sets.ts — 布景面板（导演台）：环境层这一扇 —— Blender 场景库的 .glb 静态布景层 + HDRI 全景。
 *
 * HDRI 也是一种布景方式（2026-12-27 用户口径）：与场景库互斥、以最后加载为准 ——
 * HDRI 接管清布景，布景上台把 HDRI 收回纯色；互斥在面板内部自理，不靠页上钩子。
 *
 * 来源：host /director/scenes 扫的两处根 —— <数据根>/director/scenes/（面板上传的）
 * 与 <扩展目录>/scripts/blender/scenes/out/（build_interior / build_stage 的出厂产物）。
 * 载入 = GLTFLoader.parse → 整组以 __blenderSet__ 名加进 stage.scene（与道具 / 参考平面
 * 同一套「命名层」口径）；换布景先摘旧层。布景上台期间库自带的地面 / 网格
 * （__poseGround__ / __poseGrid__）临时隐藏 —— 不藏就是网格压在台面与地板上。
 * 布景若带相机（建景脚本必摆一台），它的位置朝向接管导演台机位（视角提示）。
 */
import { el, t, tf, toast } from "./ext";
import { btn, onPopShow } from "./widgets";
import type { StageController } from "3d-pose-art";
import { AgXToneMapping, Box3, Plane, Raycaster, Vector2, Vector3 } from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";

const API = "/director";
/** 布景根节点名（摘层按它找；与库的 __poseGround__ 等编辑物区分） */
export const SET_NAME = "__blenderSet__";
/** 布景上台期间临时隐藏的库地面 / 网格名（摘布景恢复） */
const HIDDEN_WITH_SET = ["__poseGround__", "__poseGrid__"];

interface SceneSummary { name: string; size: number; source: string }

/** 一枚座位锚点（建景脚本 scene_util.seat() 的产物，随 glb 出 <name>.seats.json 侧车）。
 *  x/z 是 three.js 地面坐标（Blender 导 glb 时 y → -z 已换算），rotY 是人朝向（背对椅背朝桌/屏）。 */
interface SeatAnchor { x: number; z: number; rotY: number; pose: string; label?: string }

/* ── 光的再平衡 ────────────────────────────────────────────────────────────────
 * 渲染器没开 tone mapping： irradiance > 1 直接裁白。Blender 的瓦数经 glTF  punctual 换算
 * （实测系数：point/spot ×54、directional ×105）进 three 是几百到十几万 cd 的量级，
 * 直接上台整场过曝 —— 装载布景时按类型压回 three 的光档、库的环境光降到补光档，
 * 摘布景原样恢复。系数对着 out/*.glb 实测强度调的，不是拍脑袋。 */
const SET_SUN_SCALE = 0.003;      // 太阳 683 → ≈2.0（与 look 的主光同档）
const SET_PUNCTUAL_SCALE = 0.002; // 聚光 12万 → ≈240cd、脚灯 978 → ≈2cd、台灯 1630 → ≈3cd
const LIB_LIGHT_KEEP = 0.45;
/** 色调映射：舞台常驻 ACES，Blender 布景是 Cycles 出的（默认视图变换 AgX）——
 *  同一份 glb 上台不换映射就是两档色（AgX 抬中间调脱饱和、ACES 对比饱和更重）。
 *  布景装载期间切 AgX 对齐出帧口径，摘布景还原。 */
let toneSave: number | null = null;

/** 布景装载后素体若落在布景实心足迹里 → 挪到最近空位：舞台装布景不重置角色
 *  位置，上一次会话留的位置会跟桌子/边柜穿模（bkscene 的茶几实测压身上）。
 *  平片（z 向 ≤ 0.15：地毯/地板）不算——素体站地毯上不叫穿模。
 *
 *  ⚠ 只能挪「各素体自己的 holder」，不能挪 characterRoot 整组：整组平移留下的
 *  残差会让之后按世界坐标落座的人整体偏掉（实测 +0.5x：左排插进会议桌、右排离桌）。 */
function nudgeCastOutOfSet(setRoot: any, stage: StageController | null): void {
  const cast = stage?.scene?.getObjectByName("characterRoot");
  if (!cast || !stage) return;
  const solids: Box3[] = [];
  setRoot.traverse((o: any) => {
    if (!o.isMesh) return;
    const bb = new Box3().setFromObject(o);
    if (bb.max.y - bb.min.y > 0.15) solids.push(bb);
  });
  if (!solids.length) return;
  const inside = (x: number, z: number) =>
    solids.some(b => x >= b.min.x - 0.35 && x <= b.max.x + 0.35 &&
                     z >= b.min.z - 0.35 && z <= b.max.z + 0.35);
  // 还得在屋里：实心件总 bbox 缩 1.2 —— spiral 只查「没进足迹」会选到墙边
  // （单面墙背面剔除 / 脚跟抵墙都显怪）；缩 0.6 实测仍贴墙边，1.2 留出走位余量。
  const room = new Box3();
  for (const b of solids) room.union(b);
  room.expandByScalar(-1.2);
  const inRoom = (x: number, z: number) =>
    x >= room.min.x && x <= room.max.x && z >= room.min.z && z <= room.max.z;

  // 先把 characterRoot 的残余偏移摊回各 holder 并把组归零，后面锚点才是世界坐标。
  const offX = cast.position.x, offZ = cast.position.z;
  if (offX || offZ) {
    for (const m of stage.memberTransforms?.() ?? []) {
      stage.setMemberTransform(m.id, { x: m.x + offX, z: m.z + offZ });
    }
    cast.position.x = 0;
    cast.position.z = 0;
  }

  for (const m of stage.memberTransforms?.() ?? []) {
    const cx = m.x, cz = m.z;
    // 触发条件二选一：穿进实心足迹，或根本不在屋里（墙后/场外）
    if (inRoom(cx, cz) && !inside(cx, cz)) continue;
    moved: for (let r = 0.5; r <= 3.001; r += 0.5) {
      for (let a = 0; a < 8; a++) {
        const t = (a / 8) * Math.PI * 2;
        const nx = cx + Math.cos(t) * r, nz = cz + Math.sin(t) * r;
        if (inRoom(nx, nz) && !inside(nx, nz)) {
          stage.setMemberTransform(m.id, { x: nx, z: nz });
          toast(`布景已装载 · 素体挪到空位 (${nx.toFixed(1)}, ${nz.toFixed(1)})`);
          break moved;
        }
      }
    }
  }
}

function setToneAgx(stage: StageController | null, on: boolean): void {
  const r = stage?.renderer;
  if (!r) return;
  if (on) {
    if (toneSave === null) toneSave = r.toneMapping;
    r.toneMapping = AgXToneMapping;
  } else if (toneSave !== null) {
    r.toneMapping = toneSave;
    toneSave = null;
  } else {
    return;
  }
  // three 的 program 缓存按 toneMapping 编 key：运行时改映射要全场 needsUpdate 才重编。
  stage?.scene?.traverse((o: any) => {
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) if (m) m.needsUpdate = true;
  });
}

function lightsOf(root: any, kind: (o: any) => boolean): any[] {
  const out: any[] = [];
  root?.traverse?.((o: any) => { if (kind(o)) out.push(o); });
  return out;
}

async function reqJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(API + path, init);
  const text = await res.text();
  let data: unknown;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    // 非 JSON 应答（宿主没重启接上新路由时是 404 纯文本 / 兜底 HTML）：把状态码与原文一起抛，
    // 不然用户只看得见一句 V8 的 JSON 位置错误，猜不出是路由不在。
    const hint = res.status === 404 ? "（宿主还没接上这条路由：重启 studio 重载扩展宿主）" : "";
    throw new Error(`应答不是 JSON（http ${res.status}）${hint}：${text.slice(0, 80) || "(空)"}`);
  }
  const obj = (data ?? {}) as { success?: boolean; error?: string; code?: string };
  if (!res.ok || obj.success === false) {
    throw new Error(obj.error || obj.code || `http_${res.status}`);
  }
  return data as T;
}

/** 字节 → base64（分块 String.fromCharCode，整份 apply 大数组会爆栈） */
async function readFileBase64(file: File): Promise<string> {
  const buf = new Uint8Array(await file.arrayBuffer());
  let bin = "";
  for (let i = 0; i < buf.length; i += 0x8000) bin += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(bin);
}

export interface SetsPanel {
  /** 侧弹层本体（chrome.popPanel 的产物）：page.ts 把它挂进版面；开关归 chrome */
  popEl: HTMLElement;
  currentSet(): string;
  /** 当前布景摆位（含旋转）序列化进镜头存档；没装布景回 null。 */
  serializeLayout(): Record<string, unknown> | null;
  /** 套摆位：布景名对不上先装载那套，再逐件写回位置 / 旋转。 */
  applyLayout(layout: unknown): Promise<void>;
  selectedName(): string;
  /** 按名装载布景（页面默认布景用）：失败抛错。 */
  load(name: string): Promise<void>;
  /** 摘掉布景层（HDRI 接管等外部互斥用）；note 给提示文案。 */
  clear(note?: string): void;
  /** 镜头套场换过素体 / 加过道具后补贴地（不记新基值）。 */
  reground(): void;
  /** agent hdri/set：按库名载一枚 HDRI（与下拉同一条路）；失败抛错。 */
  applyHdri(name: string): Promise<{ label: string }>;
  /** agent hdri/set clear：HDRI 回纯色。 */
  clearHdri(): void;
}

export function createSetsPanel(
  stage: StageController,
  pop: HTMLElement,
  hooks?: { closeSelf?: () => void; onEnvChange?: () => void },
): SetsPanel {
  const list = el("div", { class: "ns-director-list" });
  const hdriList = el("div", { class: "ns-director-list" });
  const capEl = el("div", { class: "ns-director-status", text: t("未装载布景") });
  const fileInput = el("input", { attrs: { type: "file", accept: ".glb" } }) as HTMLInputElement;
  const upBtn = el("button", { class: "ns-director-btn", attrs: { type: "button" } }) as HTMLButtonElement;
  upBtn.textContent = t("上传 .glb");
  const resetBtn = el("button", { class: "ns-director-btn", attrs: { type: "button", title: t("把拖过的物件放回原位") } }) as HTMLButtonElement;
  resetBtn.textContent = t("复位布景");
  const clearBtn = el("button", { class: "ns-director-btn", attrs: { type: "button" } }) as HTMLButtonElement;
  clearBtn.textContent = t("清除布景");
  const castBtn = el("button", { class: "ns-director-btn", attrs: { type: "button", title: t("把当前人物（含姿势 / 多人 / 走位）存进这套布景，下次装载自动恢复") } }) as HTMLButtonElement;
  castBtn.textContent = t("存人物");
  /* 带人物 / 不带人 开关：开 = 装载布景时套回存过的人物（cast）；关 = 只上布景不带人。
     glb 本身就是「不带人」的那份，cast.json 是「带人」的那份，开关选读哪份。 */
  const CAST_KEY = "neolab.sets.cast";
  const castToggle = el("button", {
    class: "ns-director-chip ns-director-chip-on",
    attrs: { type: "button", "aria-pressed": "true", title: t("装载布景时带不带人物（cast）") },
    text: t("带人物"),
  }) as HTMLButtonElement;
  const castOn = (): boolean => { try { return localStorage.getItem(CAST_KEY) !== "0"; } catch { return true; } };
  const syncCastToggle = (): void => {
    const on = castOn();
    castToggle.classList.toggle("ns-director-chip-on", on);
    castToggle.setAttribute("aria-pressed", String(on));
  };
  syncCastToggle();
  castToggle.onclick = () => {
    try { localStorage.setItem(CAST_KEY, castOn() ? "0" : "1"); } catch { /* 隐私模式 */ }
    syncCastToggle();
  };
  /* HDRI 也是一种布景方式（与场景库互斥、以最后加载为准）—— 挂在这扇面板，不挂「角色」。
     库条目直接列行（场景库同款），不再套一层下拉：tab 里展开就是选，省一步（2026-12-27 用户口径）。 */
  const hdriFile = el("input", { attrs: { type: "file", accept: ".exr,.hdr" } }) as HTMLInputElement;
  const hdriColorBtn = btn(t("回纯色"), "", () => clearHdriState());

  /* 两节 tab：布景与 HDRI 是互斥的两路环境源，各占一节侧条 —— 堆一列会顶高面板、
     把 HDRI 埋进场景库列表底下（2026-12-27 用户口径：放最下面或单独 tab，取 tab）。 */
  const tabSet = el("button", {
    class: "ns-director-chip ns-director-chip-on",
    attrs: { type: "button", "aria-pressed": "true" },
    text: t("布景"),
  }) as HTMLButtonElement;
  const tabHdri = el("button", {
    class: "ns-director-chip",
    attrs: { type: "button", "aria-pressed": "false" },
    text: t("HDRI"),
  }) as HTMLButtonElement;
  const boxSet = el("div", { class: "ns-director-setbox" });
  const boxHdri = el("div", { class: "ns-director-setbox" });
  boxHdri.hidden = true;
  const pickTab = (which: "set" | "hdri"): void => {
    const onSet = which === "set";
    tabSet.classList.toggle("ns-director-chip-on", onSet);
    tabSet.setAttribute("aria-pressed", String(onSet));
    tabHdri.classList.toggle("ns-director-chip-on", !onSet);
    tabHdri.setAttribute("aria-pressed", String(!onSet));
    boxSet.hidden = !onSet;
    boxHdri.hidden = onSet;
  };
  tabSet.onclick = () => pickTab("set");
  tabHdri.onclick = () => pickTab("hdri");

  pop.append(el("div", { class: "ns-director-row" }, [tabSet, tabHdri]), boxSet, boxHdri);
  boxSet.append(
    el("div", { class: "ns-director-prop-tools" }, [fileInput, upBtn, resetBtn, clearBtn, castBtn, castToggle]),
    el("div", { class: "ns-director-head", text: t("场景库（Blender 产物）") }),
    list,
    capEl,
  );
  boxHdri.append(
    el("div", { class: "ns-director-head", text: t("HDRI 库") }),
    hdriList,
    el("div", { class: "ns-director-prop-tools" }, [hdriFile, hdriColorBtn]),
    el("p", { class: "ns-director-anim-hint", text: t("与布景互斥：以最后加载为准；HDRI 接管会清布景。") }),
  );

  let current = "";
  let setRoot: any = null;
  let entries: SceneSummary[] = [];
  /* 当前布景的座位锚点（<name>.seats.json 侧车）：装载时读、摘布景清。
     带人物且没存过 cast 时，自动落座就按它摆人（见 sitOnSeats）。 */
  let seatAnchors: SeatAnchor[] = [];
  let lightSave: Array<{ light: any; prev: number }> = [];
  /* HDRI 层状态：selectedHdri = 库名字；lastHdriFile = 本地上传那份（互斥判定与忘掉用）；
     hdriOn = 全景档在台上（库地面 / 网格跟布景同一条藏匿闸）。 */
  let selectedHdri = "";
  let lastHdriFile: File | null = null;
  let hdriOn = false;
  let hdriEntries: Array<{ name: string; size: number }> = [];

  /** 按库名载一枚 HDRI 并切全景档（下拉与 agent hdri/set 共用一条路）。 */
  async function loadHdriByName(name: string): Promise<{ label: string }> {
    const res = await fetch(`${API}/hdri/file?name=${encodeURIComponent(name)}`);
    if (!res.ok) throw new Error(`http_${res.status}`);
    const blob = await res.blob();
    const r = await stage.hdri.loadFromFile(new File([blob], name));
    stage.hdri.useHdri();
    hdriOn = true;
    selectedHdri = name;
    paintHdriList();
    hooks?.onEnvChange?.();
    if (current) clearSet(t("HDRI 接管：布景已清除"));
    syncLibraryFloor();
    return r;
  }

  /** HDRI 库一行一件：点装载 = applyHdri；台上那件选中框（场景库列表同款样式）。 */
  function paintHdriList(): void {
    hdriList.replaceChildren(...(hdriEntries.length
      ? hdriEntries.map((h) => {
        const loadBtn = el("button", { class: "ns-director-btn", attrs: { type: "button", title: t("载这枚 HDRI") } }) as HTMLButtonElement;
        loadBtn.textContent = t("装载");
        loadBtn.onclick = () => void loadHdriByName(h.name).catch((e: Error) => toast(tf("HDRI 载入失败：{0}", e.message)));
        return el("div", {
          class: "ns-director-prop-item" + (selectedHdri === h.name ? " ns-director-prop-item-on" : ""),
          attrs: { title: h.name },
        }, [
          el("span", { text: `${h.name} · ${(h.size / 1e6).toFixed(1)}MB` }),
          loadBtn,
        ]);
      })
      : [el("div", { class: "ns-director-prop-blank", text: t("HDRI 库是空的：往 <数据根>/director/hdri 放 .exr/.hdr，或用下面的本地文件") })]));
  }

  hdriFile.onchange = () => void (async () => {
    const f = hdriFile.files?.[0];
    hdriFile.value = "";
    if (!f) return;
    lastHdriFile = f;
    try {
      const r = await stage.hdri.loadFromFile(f);
      stage.hdri.useHdri();
      hdriOn = true;
      hooks?.onEnvChange?.();
      toast(tf("已载入全景背景：{0}", r.label));
      if (current) clearSet(t("HDRI 接管：布景已清除"));
      syncLibraryFloor();
    } catch (e) { toast(tf("HDRI 载入失败：{0}", (e as Error).message)); }
  })();
  /* 库条目：host /director/hdri 直读（<数据根>/director/hdri 的 symlink 目标，零上传）；
     库不在列空行，本地文件上传仍兜底。 */
  void (async () => {
    try {
      const r = await reqJson<{ hdris: Array<{ name: string; size: number }> }>("/hdri");
      hdriEntries = r.hdris ?? [];
    } catch { hdriEntries = []; }
    paintHdriList();
  })();

  /* 与布景互斥（2026-12-26 用户口径）：HDRI 与布景仅保留一个，以最后加载为准。
     HDRI 关的三个出口（回纯色 / 布景上台 / agent clear）共用这一条：回纯色、
     忘掉库名与本地文件、清选中框、地面闸按「布景还在不在」重算。 */
  function clearHdriState(): void {
    stage.hdri.useColor();
    selectedHdri = "";
    lastHdriFile = null;
    hdriOn = false;
    paintHdriList();
    syncLibraryFloor();
    hooks?.onEnvChange?.();
  }

  function dimLibraryLights(): void {
    if (!stage.scene || lightSave.length) return;
    const lib = [
      ...lightsOf(stage.scene, (o) => o.isHemisphereLight),
      ...lightsOf(stage.scene, (o) => o.isDirectionalLight),
    ];
    for (const light of lib) {
      lightSave.push({ light, prev: light.intensity });
      light.intensity = light.intensity * LIB_LIGHT_KEEP;
    }
  }

  function restoreLibraryLights(): void {
    for (const { light, prev } of lightSave) light.intensity = prev;
    lightSave = [];
  }

  function applyLibraryFloor(hidden: boolean): void {
    if (!stage.scene) return;
    for (const nm of HIDDEN_WITH_SET) {
      stage.scene.traverse((o: any) => { if (o.name === nm) o.visible = !hidden; });
    }
  }

  /* 库地面 / 网格的可见性 = 任一层环境在台上就藏（布景或 HDRI，2026-12-27 用户口径：
     加载 HDRI 后网格线还在——全景地上压着 previz 网格不像话）；两层都摘才回台面。 */
  function syncLibraryFloor(): void {
    applyLibraryFloor(Boolean(setRoot) || hdriOn);
  }

  /** 房间壳件（墙 / 地板·底部）：世界包围盒判——地板 = 薄的大平面；墙 = 薄一片且竖直高。
   *  它们不登记进 dragTargets → 拖不动（房间壳固定）；家具（桌 / 椅 / 板）才挪。
   *  2026-12-27 用户口径：墙和底部不能挪动，其他（课桌椅子）可以。 */
  function isFixedSetPiece(o: any): boolean {
    if (!o.geometry) return false;
    const bb = new Box3().setFromObject(o);
    const s = bb.max.clone().sub(bb.min);
    const dims = [s.x, s.y, s.z].sort((a, b) => a - b);
    if (s.y < 0.2 && s.x > 2 && s.z > 2) return true;                       // 地板 / 底部大平面
    if (/floor|ground|bottom|base/i.test(o.name) && s.x > 2 && s.z > 2) return true;
    if (dims[0] < 0.5 && s.y > 1.0) return true;                            // 墙：薄一片竖直高
    return false;
  }

  function removeSet(): void {
    if (setRoot && stage.scene) stage.scene.remove(setRoot);
    setRoot = null;
    current = "";
    seatAnchors = [];
    dragTargets = [];
    origPos.clear();
    drag = null;
    clearSelect();
    if (stage.orbit) stage.orbit.enabled = true;
    syncLibraryFloor();
    restoreLibraryLights();
    setToneAgx(stage, false);  // 摘布景：回舞台常驻映射（ACES）
    ungroundAll();
    stopOcclusionLoop();
    occluders.length = 0;
    capEl.textContent = t("未装载布景");
  }

  /* ── 贴地（2026-12-26 用户口径：还是穿、道具也穿、从地板下面看得到）：
     布景地面在 y=0；素体是蒙皮网格（rest bbox 量不到变形后的脚底），道具贴的是库地面 -0.01。
     装载布景把 characterRoot 与每件道具抬到变形后 minY=0 并记基值；清除布景还原。 ── */
  const baseY = new Map<any, number>();
  function restMinYOf(obj: any): number | null {
    let min: number | null = null;
    obj.traverse((o: any) => {
      if (!o.geometry || !o.geometry.boundingBox || o.isSkinnedMesh) return;
      const bb = o.geometry.boundingBox;
      const e = o.matrixWorld.elements;
      for (let i = 0; i < 8; i++) {
        const cx = i & 1 ? bb.max.x : bb.min.x;
        const cy = i & 2 ? bb.max.y : bb.min.y;
        const cz = i & 4 ? bb.max.z : bb.min.z;
        const wy = e[1] * cx + e[5] * cy + e[9] * cz + e[13];
        if (min === null || wy < min) min = wy;
      }
    });
    return min;
  }
  /** 蒙皮网格逐顶点走骨骼变换量真实 minY（rest bbox 不含变形后的脚底）。 */
  function skinnedMinYOf(mesh: any): number | null {
    const pos = mesh.geometry?.attributes?.position;
    if (!pos) return null;
    mesh.updateWorldMatrix(true, false);
    const v = new (mesh.position.constructor)();
    let min: number | null = null;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      mesh.applyBoneTransform(i, v);
      v.applyMatrix4(mesh.matrixWorld);
      if (min === null || v.y < min) min = v.y;
    }
    return min;
  }
  function minYOf(obj: any): number | null {
    let min: number | null = restMinYOf(obj);
    obj.traverse((o: any) => {
      if (!o.isSkinnedMesh) return;
      const m = skinnedMinYOf(o);
      if (m !== null && (min === null || m < min)) min = m;
    });
    return min;
  }
  function liftTo(obj: any, targetY: number): void {
    if (!baseY.has(obj)) baseY.set(obj, obj.position.y);
    obj.updateWorldMatrix(true, false);
    const min = minYOf(obj);
    if (min === null) return;
    const delta = targetY - min;
    if (Math.abs(delta) < 1e-5) return;
    obj.position.y += delta;
    obj.updateWorldMatrix(true, false);
  }
  function groundAll(): void {
    if (!setRoot || !stage.scene) return;
    const char = stage.scene.getObjectByName("characterRoot");
    if (char) liftTo(char, 0);
    const props = stage.scene.getObjectByName("__poseProps__");
    if (props) for (const p of props.children) liftTo(p, 0);
  }
  function ungroundAll(): void {
    for (const [obj, y] of baseY) {
      obj.position.y = y;
      obj.updateWorldMatrix(true, false);
    }
    baseY.clear();
  }

  /* ── 视线不被墙挡（2026-12-26 用户问：游戏里常见的 camera occlusion fade）：
     每帧从相机往人物胸口（没人物往注视点）射一根线，射线上的布景大mesh 半透明让视线，
     相机转开即还原。小物件（招牌薄板 / 电缆）不挡视线，不参与。 ── */
  const occluders: any[] = [];
  const fadeBase = new Map<any, { transparent: boolean; opacity: number; depthWrite: boolean }>();
  let faded: any[] = [];
  let occlRaf = 0;
  const _occlDir = new Vector3();
  /** 独立 raycaster：far 每帧按视线距离设，不污染拖拽腿共用的 caster。 */
  const occlCaster = new Raycaster();

  function collectOccluders(root: any): void {
    occluders.length = 0;
    root.traverse((o: any) => {
      if (!o.geometry || !o.geometry.boundingBox) return;
      const bb = o.geometry.boundingBox;
      const dx = bb.max.x - bb.min.x, dy = bb.max.y - bb.min.y, dz = bb.max.z - bb.min.z;
      const dims = [dx, dy, dz].sort((a, b) => a - b);
      if (dims[1] < 1.5 || dims[2] < 1.5) return;   // 墙 = 最大两维都过阈（厚 0.12 的墙也算）；招牌薄板 / 沙发 / 木箱排除
      if (/floor|asphalt|ground|puddle|deck/i.test(o.name)) return;
      o.material = Array.isArray(o.material) ? o.material.map((m: any) => m?.clone?.() ?? m) : o.material?.clone?.() ?? o.material;
      occluders.push(o);
    });
  }

  function setFade(o: any, on: boolean): void {
    const mats = Array.isArray(o.material) ? o.material : [o.material];
    for (const m of mats) {
      if (!m) continue;
      if (on) {
        if (!fadeBase.has(m)) fadeBase.set(m, { transparent: m.transparent, opacity: m.opacity, depthWrite: m.depthWrite });
        m.transparent = true;
        m.opacity = 0.12;   // 2026-12-26 用户口径：挡视线的墙再透一点
        m.depthWrite = false;
      } else {
        const b = fadeBase.get(m);
        if (b) {
          m.transparent = b.transparent;
          m.opacity = b.opacity;
          m.depthWrite = b.depthWrite;
          fadeBase.delete(m);
        }
      }
    }
  }

  /** 视线落点：有素体打胸口（rest bbox 高度 65%），没有打 orbit 注视点。 */
  function focusPoint(): Vector3 | null {
    const char = stage.scene ? stage.scene.getObjectByName("characterRoot") : null;
    if (char) {
      char.updateWorldMatrix(true, false);
      let minY = Infinity, maxY = -Infinity;
      char.traverse((o: any) => {
        if (!o.geometry || !o.geometry.boundingBox || o.isSkinnedMesh) return;
        const bb = o.geometry.boundingBox;
        const e = o.matrixWorld.elements;
        for (let i = 0; i < 8; i++) {
          const cx = i & 1 ? bb.max.x : bb.min.x;
          const cy = i & 2 ? bb.max.y : bb.min.y;
          const cz = i & 4 ? bb.max.z : bb.min.z;
          const wy = e[1] * cx + e[5] * cy + e[9] * cz + e[13];
          if (wy < minY) minY = wy;
          if (wy > maxY) maxY = wy;
        }
      });
      if (Number.isFinite(minY) && Number.isFinite(maxY)) {
        const e = char.matrixWorld.elements;
        return new Vector3(e[12], minY + (maxY - minY) * 0.65, e[14]);
      }
    }
    const t = stage.orbit ? stage.orbit.target : null;
    return t ? new Vector3(t.x, t.y, t.z) : null;
  }

  function occlusionTick(): void {
    if (!setRoot || !stage.camera || !occluders.length) return;
    const fp = focusPoint();
    if (!fp) return;
    _occlDir.copy(fp).sub(stage.camera.position);
    const dist = _occlDir.length();
    if (dist < 1e-4) return;
    _occlDir.normalize();
    occlCaster.set(stage.camera.position, _occlDir);
    occlCaster.far = dist;
    const want = new Set(occlCaster.intersectObjects(occluders, false).map((h) => h.object));
    for (const o of occluders) {
      const isFaded = faded.includes(o);
      if (want.has(o) && !isFaded) setFade(o, true);
      else if (!want.has(o) && isFaded) setFade(o, false);
    }
    faded = [...want];
  }

  function startOcclusionLoop(): void {
    if (occlRaf) return;
    const tick = () => { occlRaf = requestAnimationFrame(tick); occlusionTick(); };
    occlRaf = requestAnimationFrame(tick);
  }

  function stopOcclusionLoop(): void {
    if (occlRaf) cancelAnimationFrame(occlRaf);
    occlRaf = 0;
    for (const o of faded) setFade(o, false);
    faded = [];
  }

  /* ── 手拖布景物件 ───────────────────────────────────────────────────────────
   * 口径（2026-12-26 用户修正）：**默认左键拖 = 转视角**（OrbitControls 拿指针，布景不抢），
   * **Ctrl/Meta+拖 = 移物件**（才抢指针：捕获阶段 stopPropagation 赶在 OrbitControls 前，
   * 拖物件时视角不转）；**点一下 = 选中**（换克隆材质高亮），Q/E 旋转、Esc / 点空白取消。
   * 拖拽沿物件当前高度的水平面走，grab 偏移保持物件不跳出手心；复位按钮放回原位。 */
  const caster = new Raycaster();
  const ndc = new Vector2();
  const dragPlane = new Plane();
  const camPlane = new Plane();
  const hit = new Vector3();
  const tmp = new Vector3();
  let drag: { obj: any; offset: Vector3; grab: Vector3; mode: string; group: any[]; objPrevLocal: Vector3 } | null = null;
  let dragTargets: any[] = [];
  let groupOf = new Map<any, any[]>();
  const origPos = new Map<any, any>();

  /** 整件分组：布景里一件家具是多个网格（桌面 + 桌腿 / 椅面 + 椅背 + 椅腿），
   *  世界包围盒相交的网格并查集连成一件（2026-12-27 用户口径：课桌椅子不是整体挪动，而是一片）。
   *  拖任意一片 → 同组全部一起走。 */
  function buildGroups(targets: any[]): Map<any, any[]> {
    const map = new Map<any, any[]>();
    const boxes: any[] = targets.map((o) => {
      o.updateWorldMatrix(true, false);
      return new Box3().setFromObject(o);
    });
    const parent = targets.map((_, i) => i);
    const find = (i: number): number => {
      while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; }
      return i;
    };
    for (let i = 0; i < targets.length; i++) {
      for (let j = i + 1; j < targets.length; j++) {
        const a = boxes[i].clone(); a.expandByScalar(0.05);
        const b = boxes[j].clone(); b.expandByScalar(0.05);
        if (a.intersectsBox(b)) { const ra = find(i), rb = find(j); if (ra !== rb) parent[ra] = rb; }
      }
    }
    const byRoot = new Map<number, any[]>();
    for (let i = 0; i < targets.length; i++) {
      const r = find(i);
      const list = byRoot.get(r) ?? [];
      list.push(targets[i]);
      byRoot.set(r, list);
    }
    for (const list of byRoot.values()) for (const o of list) map.set(o, list);
    return map;
  }

  function ndcAt(clientX: number, clientY: number): boolean {
    const cv = stage.renderer?.domElement as HTMLCanvasElement | undefined;
    if (!cv) return false;
    const r = cv.getBoundingClientRect();
    ndc.set(((clientX - r.left) / r.width) * 2 - 1, -(((clientY - r.top) / r.height) * 2 - 1));
    return true;
  }

  function ndcFrom(ev: PointerEvent): boolean {
    return ndcAt(ev.clientX, ev.clientY);
  }

  function onSetDown(ev: PointerEvent): void {
    downAt = { x: ev.clientX, y: ev.clientY, obj: null };
    if (drag || !setRoot || !dragTargets.length || !ndcFrom(ev)) return;
    caster.setFromCamera(ndc, stage.camera);
    const hits = caster.intersectObjects(dragTargets, false);
    if (!hits.length) return;
    const obj = hits[0].object;
    downAt.obj = obj;   // 点选口径也认这一发命中（不按 Ctrl 时同样要能选中）
    // 按 Ctrl/Meta 才抢指针：不按就放给 OrbitControls —— 视角默认归手，
    // 站的位置不被布景锁死（2026-12-26 用户口径：布景上台后相机位置要动得了）。
    if (!(ev.ctrlKey || ev.metaKey)) return;
    obj.getWorldPosition(hit);
    dragPlane.normal.set(0, 1, 0);
    dragPlane.constant = -hit.y;
    const objWorld = new Vector3();
    obj.getWorldPosition(objWorld);
    /* 墙类（薄一片、竖直高）走「相机朝向面」拖：平视时相机射线与水平拖拽面平行，
     * intersectPlane 出 null → 墙拖不动（2026-12-27 用户口径：墙/地板拖不动、课桌椅子能拖）。
     * 地板 / 桌 / 椅走水平面（贴地滑）。 */
    const wbb = new Box3().setFromObject(obj);
    const sz = wbb.max.clone().sub(wbb.min);
    const dims = [sz.x, sz.y, sz.z].sort((a, b) => a - b);
    const wallLike = dims[0] < 0.5 && sz.y > 1.0;
    drag = {
      obj, offset: hit.clone().sub(objWorld), grab: objWorld.clone(),
      mode: wallLike ? "cam" : "ground",
      group: groupOf.get(obj) || [obj],
      objPrevLocal: obj.position.clone(),
    };
    if (stage.orbit) stage.orbit.enabled = false;
    ev.stopPropagation();
    ev.preventDefault();
  }

  function onSetMove(ev: PointerEvent): void {
    if (drag) {
      if (!ndcFrom(ev)) return;
      caster.setFromCamera(ndc, stage.camera);
      let p: Vector3 | null = null;
      if (drag.mode === "ground") p = caster.ray.intersectPlane(dragPlane, hit);
      if (!p) {
        // 墙类 / 水平面平行：相机朝向面过抓取点，拖拽在屏幕面内走
        const cam: any = stage.camera;
        const n: any = new (tmp.constructor as any)();
        if (typeof cam.getWorldDirection === "function") cam.getWorldDirection(n);
        else n.set(0, 0, -1);
        const plane: any = camPlane;
        plane.normal = n;
        plane.constant = -(n as any).dot(drag.grab);
        p = caster.ray.intersectPlane(plane, hit);
      }
      if (!p) return;
      tmp.copy(p).sub(drag.offset);
      const newLocal = drag.obj.parent.worldToLocal(tmp);
      /* 整件挪：把 obj 的增量应用到同组全部成员（桌 / 椅是一片网格拼的，抓一片带整件走）。 */
      const delta = newLocal.clone().sub(drag.objPrevLocal);
      for (const m of drag.group) m.position.add(delta);
      drag.objPrevLocal.copy(newLocal);
      return;
    }
    const cv = stage.renderer?.domElement as HTMLCanvasElement | undefined;
    if (!cv) return;
    if (ev.target !== cv || !setRoot || !dragTargets.length || !ndcFrom(ev)) {
      cv.style.cursor = "";
      return;
    }
    caster.setFromCamera(ndc, stage.camera);
    // 光标反馈跟着 Ctrl 走：按住才提示可拖物件，不按 = 转视角的默认手感。
    cv.style.cursor = (ev.ctrlKey || ev.metaKey) && caster.intersectObjects(dragTargets, false).length ? "grab" : "";
  }

  function onSetUp(ev: PointerEvent): void {
    if (drag) {
      drag = null;
      if (stage.orbit) stage.orbit.enabled = true;
    }
    // 点击判定独立于拖拽分支：按下没怎么动就抬手 = 点击（拖拽零位移也算），
    // 命中选中 / 空白取消；转视角拖 > 4px 不误伤选中。
    const moved = downAt ? Math.hypot(ev.clientX - downAt.x, ev.clientY - downAt.y) : 99;
    if (moved < 4) {
      if (downAt?.obj) select(downAt.obj === selected ? null : downAt.obj);
      else clearSelect();
    }
    downAt = null;
  }

  /* ── 点选与旋转：布景件升级为布局对象 ───────────────────────────────────────
   * 点选换一份带自发光的克隆材质高亮（材质共享，不能直接改原件）；Q/E 绕 Y ±15°；
   * Esc / 点空白取消。存镜头时把整套摆位（含旋转）序列化进 file.sets（shots.ts）。 */
  let selected: any = null;
  let selSaved: { mat: any; clone: any } | null = null;
  let downAt: { x: number; y: number; obj: any } | null = null;

  function clearSelect(): void {
    if (selected && selSaved) selected.material = selSaved.mat;
    selSaved?.clone?.dispose?.();
    selected = null;
    selSaved = null;
  }

  function select(obj: any): void {
    clearSelect();
    if (!obj) return;
    const clone = obj.material.clone();
    const bsdf = clone.node_tree?.nodes?.find((n: any) => n.type === "BSDF_PRINCIPLED");
    if (bsdf && "Emission Color" in bsdf.inputs) {
      bsdf.inputs["Emission Color"].default_value = [0.9, 0.55, 0.15, 1];
      bsdf.inputs["Emission Strength"].default_value = 0.35;
    }
    selSaved = { mat: obj.material, clone };
    obj.material = clone;
    selected = obj;
  }

  window.addEventListener("keydown", (ev) => {
    const tag = (ev.target as HTMLElement | null)?.tagName;
    if (tag === "INPUT" || tag === "TEXTAREA") return;
    if (ev.key === "Escape") { clearSelect(); return; }
    if (!selected || (ev.key !== "q" && ev.key !== "e")) return;
    selected.rotation.y += (ev.key === "q" ? -1 : 1) * Math.PI / 12;
    selected.updateMatrixWorld(true);
    ev.preventDefault();
  });

  function meshByName(name: string): any {
    let out: any = null;
    for (const o of dragTargets) if (o.name === name) { out = o; break; }
    return out;
  }

  function serializeLayout(): Record<string, unknown> | null {
    if (!setRoot || !dragTargets.length) return null;
    return {
      name: current,
      transforms: dragTargets.map((o) => ({
        n: o.name,
        p: o.position.toArray(),
        r: [o.rotation.x, o.rotation.y, o.rotation.z],
      })),
    };
  }

  async function applyLayout(layout: unknown): Promise<void> {
    const lay = (layout ?? null) as { name?: string; transforms?: Array<{ n: string; p: number[]; r: number[] }> } | null;
    if (!lay || !lay.name) return;
    if (lay.name !== current) await loadSet(lay.name);
    if (!setRoot) return;
    for (const tr of lay.transforms ?? []) {
      const obj = meshByName(tr.n);
      if (!obj) continue;
      obj.position.fromArray(tr.p);
      obj.rotation.set(tr.r[0], tr.r[1], tr.r[2]);
    }
    setRoot.updateMatrixWorld(true);
  }

  {
    // 挂容器捕获阶段（照库内道具拖拽的口径）：挂 canvas 自身的话 stopPropagation
    // 拦不住同目标的 OrbitControls 监听，拖物件时会连视角一起转。
    const cv0 = stage.renderer?.domElement as HTMLCanvasElement | undefined;
    const hostEl: HTMLElement | null = cv0?.parentElement ?? null;
    if (hostEl) {
      hostEl.addEventListener("pointerdown", onSetDown, true);
      window.addEventListener("pointermove", onSetMove);
      window.addEventListener("pointerup", onSetUp);
    }
  }

  // 调试 / e2e 句柄：拖拽态、候选网格数与摆位 API（harness 验拖拽 / 存镜头用）。
  (window as unknown as Record<string, unknown>).__DIRECTOR_SETS__ = {
    dragging: () => drag !== null,
    dragName: () => (drag ? String(drag.obj.name) : ""),
    groups: () => {
      const seen = new Set<any>();
      const out: string[][] = [];
      for (const o of dragTargets) {
        if (seen.has(o)) continue;
        const g = groupOf.get(o) || [o];
        g.forEach((m) => seen.add(m));
        out.push(g.map((m) => String(m.name)));
      }
      return out;
    },
    targets: () => dragTargets.length,
    selectedName: () => (selected ? String(selected.name) : ""),
    serialize: () => serializeLayout(),
    apply: (layout: unknown) => applyLayout(layout),
    state: (x: number, y: number) => ({ set: !!setRoot, targets: dragTargets.length, ndc: ndcAt(x, y), canvas: !!stage.renderer?.domElement }),
    occl: () => ({ active: occlRaf !== 0, occluders: occluders.map((o) => o.name), faded: faded.map((o) => o.name) }),
    probe: () => {
      const fp = focusPoint();
      if (!fp || !stage.camera) return { fp: null };
      const dir = new Vector3().copy(fp).sub(stage.camera.position);
      const dist = dir.length();
      dir.normalize();
      occlCaster.set(stage.camera.position, dir);
      occlCaster.far = dist;
      const hits = occlCaster.intersectObjects(occluders, false);
      return { cam: [stage.camera.position.x, stage.camera.position.y, stage.camera.position.z], fp: [fp.x, fp.y, fp.z], dist: +dist.toFixed(2), hits: hits.map((h) => h.object.name) };
    },
    hover: (x: number, y: number): string => {
      if (!setRoot || !dragTargets.length || !ndcAt(x, y)) return "NOSET";
      caster.setFromCamera(ndc, stage.camera);
      const hs = caster.intersectObjects(dragTargets, false);
      if (hs.length) return String(hs[0].object.name);
      const o = caster.ray.origin;
      const d = caster.ray.direction;
      return `MISS ndc=${ndc.x.toFixed(2)},${ndc.y.toFixed(2)} o=${o.x.toFixed(1)},${o.y.toFixed(1)},${o.z.toFixed(1)} d=${d.x.toFixed(2)},${d.y.toFixed(2)},${d.z.toFixed(2)}`;
    },
  };

  resetBtn.onclick = () => void run(async () => {
    if (!origPos.size) { toast(t("布景没拖过，或还没装载")); return; }
    for (const [obj, pos] of origPos) obj.position.copy(pos);
    toast(t("布景物件已复位"));
  });

  function parseGlb(buf: ArrayBuffer): Promise<{ scene: any }> {
    return new Promise((resolve, reject) => {
      new GLTFLoader().parse(buf, "", (g) => resolve(g), (e: unknown) => reject(new Error(String((e as Error)?.message ?? e))));
    });
  }

  async function loadSet(name: string): Promise<void> {
    const res = await fetch(`${API}/scenes/file?name=${encodeURIComponent(name)}`);
    if (!res.ok) throw new Error(`http_${res.status}`);
    const buf = await res.arrayBuffer();
    const magic = new TextDecoder().decode(new Uint8Array(buf, 0, Math.min(4, buf.byteLength)));
    if (magic !== "glTF") {
      throw new Error(`「${name}」不是 GLB（magic=${JSON.stringify(magic)}）：.gltf 是分体格式，请用 Blender 导出成 .glb`);
    }
    await stage.ready;
    const gltf = await parseGlb(buf);
    removeSet();
    // 换场景清场：上个场景的人 / 姿势 / 走位不带进下个场景。裁回 1 个默认素人并把
    // 它放回原点、套回站姿——否则上一场的坐姿会悬空留在新场里（roof 没座位最明显）。
    try {
      const n0 = stage.members?.().length ?? 0;
      while ((stage.members?.().length ?? 0) > 1) stage.removeMember();
      const only = stage.members?.()[0];
      if (only) {
        stage.setMemberTransform(only.id, { x: 0, z: 0, rotationY: 0 });
        stage.applyPresetToMember(only.id, "stand");
      }
      const n1 = stage.members?.().length ?? 0;
      if (n0 !== n1) toast(tf("换场清场 {0} → {1} 人", n0, n1));
    } catch (e) { toast(tf("换场清场失败：{0}", (e as Error).message)); }
    const root = gltf.scene;
    root.name = SET_NAME;
    setRoot = root;   // 摘层 / 拖拽 / 复位都认这个句柄；漏赋值会让清除与拖拽全落空
    current = name;   // saveCast / 座位自动落座都在装载中段跑，认的就是这个名（removeSet 刚清过）
    dimLibraryLights();   // 先认库的光（add 之后分不出谁是库的）
    stage.scene.add(root);
    for (const d of lightsOf(root, (o) => o.isDirectionalLight)) d.intensity *= SET_SUN_SCALE;
    for (const p of lightsOf(root, (o) => o.isPointLight || o.isSpotLight)) p.intensity *= SET_PUNCTUAL_SCALE;
    setToneAgx(stage, true);   // 布景上台期间对齐 Blender 出帧的视图变换（AgX）
    nudgeCastOutOfSet(root, stage);   // 素体出生/遗留位置别跟布景实心件穿模
    seatAnchors = await readSeatAnchors(name);   // 座位锚点侧车（没出 = 空表）
    if (castOn()) {
      const applied = await restoreCast(name);   // 存过人物（多人 / 姿势 / 走位）就套回
      // 带人物但还没存过 cast：布景有座位锚点就自动落座（人坐在椅子上比一排站着像戏）；
      // 没座位才把当前人物（默认素人 / 已摆姿势）自动存成它的 cast，省一次手点。
      if (!applied) {
        if (seatAnchors.length) {
          try {
            const seated = await sitOnSeats(seatAnchors);
            toast(tf("已按布景座位落座 {0} 人", seated));
          } catch (e) { toast(tf("自动落座失败：{0}", (e as Error).message)); }
        } else {
          try { await saveCast(true); } catch { /* 存不下就算了，不打断装载 */ }
        }
      }
    } else if (seatAnchors.length) {
      toast(t("带人物关着：这套布景的座位没套人（开关在布景面板）"));
    }
    // 透射玻璃在 three 里没有 env 可折射 → 一片黑：降级成半透明片（窗还是窗，不再吸光）。
    root.traverse((o: any) => {
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        if (m && m.transmission > 0) {
          m.transmission = 0;
          m.transparent = true;
          m.opacity = 0.28;
          m.roughness = 0.15;
        }
      }
    });
    root.updateMatrixWorld(true);
    // 拖拽登记：布景里每个网格都是候选拖拽对象；原位记下来给「复位布景」。
    dragTargets = [];
    origPos.clear();
    root.traverse((o: any) => {
      if (!o.geometry) return;
      if (isFixedSetPiece(o)) return;   // 墙 / 地板固定，不登记可拖
      dragTargets.push(o);
      origPos.set(o, o.position.clone());
    });
    groupOf = buildGroups(dragTargets);   // 桌 / 椅等整件分组（抓一片带整件走）
    syncLibraryFloor();
    groundAll();
    collectOccluders(root);
    startOcclusionLoop();
    capEl.textContent = tf("布景：{0} · 拖=转视角 · Ctrl+拖=移物件 · 点选+Q/E=旋转", name);
    // 视角提示：布景相机（建景脚本必摆一台）的位置朝向接管导演台机位。
    let cam: any = null;
    root.traverse((o: any) => { if (!cam && o.isCamera) cam = o; });
    if (cam && stage.camera && stage.orbit) {
      const e = cam.matrixWorld.elements as number[];
      const px = e[12], py = e[13], pz = e[14];
      stage.camera.position.fromArray([px, py, pz]);
      stage.orbit.target.fromArray([px - e[8] * 2, py - e[9] * 2, pz - e[10] * 2]);
      stage.orbit.update();
    }
    toast(tf("布景已装载：{0}", name));
    // 2026-12-26 用户口径：装载完弹层直接关——面板/上传/套镜头/默认装载都算，不再让用户补一次关闭。
    // 侧弹层口径同旧弹窗 isOpen() 闸：只收布景自己那扇（closePop("sets")），手边别扇不陪葬。
    hooks?.closeSelf?.();
    // 互斥（面板内部自理，不再经 page.ts 钩子）：布景上台把 HDRI 收回纯色。
    clearHdriState();
  }

  /** 读这套布景的座位锚点侧车 <stem>.seats.json（host 与 glb 同一条 /scenes/file 路由伺服）；
   *  没出侧车 / 坏文件 = 空表（自动落座按「无座位」走老路）。 */
  async function readSeatAnchors(name: string): Promise<SeatAnchor[]> {
    try {
      const stem = name.replace(/\.glb$/i, "");
      const r = await reqJson<{ seats?: SeatAnchor[] }>(
        `/scenes/file?name=${encodeURIComponent(stem + ".seats.json")}`,
      );
      return (Array.isArray(r.seats) ? r.seats : []).filter(
        (s) => s && Number.isFinite(s.x) && Number.isFinite(s.z),
      );
    } catch {
      return [];
    }
  }

  /** 自动落座：人数补足到座位数，逐席摆位（setMemberTransform）+ 套坐姿预设，
   *  再把这份坐好的阵容存成该布景的 cast —— 下次装载直接套回，不再重摆。
   *  成员句柄用 setMembers 返回的 id（id 从 1 起，直接喂下标会跟 id 撞车找错人）。 */
  async function sitOnSeats(seats: SeatAnchor[]): Promise<number> {
    const members = await stage.setMembers(seats.length);
    // 场上素体有上限（MAX_SCENE_RIGS），座位比上限多时只坐得下的那些
    const n = Math.min(members.length, seats.length);
    for (let i = 0; i < n; i += 1) {
      const s = seats[i];
      const id = Number(members[i]?.id ?? i + 1);
      stage.setMemberTransform(id, { x: s.x, z: s.z, rotationY: s.rotY || 0 });
      stage.applyPresetToMember(id, s.pose || "sitChair");
    }
    try { await saveCast(true); } catch { /* 存不下就算了，坐好的阵容别丢 */ }
    return n;
  }

  /** 读这套布景的 cast（多人 + 姿势 + 走位）并套回；返回是否套上（没存过 = false）。 */
  async function restoreCast(name: string): Promise<boolean> {
    try {
      const cast = await reqJson<Record<string, any>>(`/scenes/cast?name=${encodeURIComponent(name)}`);
      if (!cast || !(cast.subjects ?? []).length) return false;
      await stage.applySceneFile(cast, { applyView: false, replace: true });
      return true;
    } catch { return false; }
  }

  /** 把当前场上人物（rig subjects，含姿势 / 走位）存成这套布景的 cast。quiet = 自动捕获不弹提示。 */
  async function saveCast(quiet = false): Promise<void> {
    if (!current) { toast(t("先装载一套布景")); return; }
    const file = stage.exportSceneFile({});
    const cast = { ...file, subjects: (file.subjects ?? []).filter((s: any) => s.kind === "rig") };
    await reqJson<{ name: string }>("/scenes/cast", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: current, file: cast }),
    });
    if (!quiet) toast(tf("人物已存进布景：{0}", current));
  }

  function row(s: SceneSummary): HTMLElement {
    const loadBtn = el("button", { class: "ns-director-btn", attrs: { type: "button", title: t("装载这套布景") } }) as HTMLButtonElement;
    loadBtn.textContent = t("装载");
    loadBtn.onclick = () => void run(async () => { await loadSet(s.name); });
    return el("div", { class: "ns-director-prop-item" }, [
      el("span", {
        text: `${s.name.replace(/\.glb$/i, "")} · ${(s.size / 1e6).toFixed(2)}MB · ${s.source === "builtin" ? t("出厂") : t("上传")}`,
      }),
      loadBtn,
    ]);
  }

  function paintList(): void {
    list.replaceChildren(...(entries.length
      ? entries.map(row)
      : [el("div", { class: "ns-director-prop-blank", text: t("场景库是空的：先跑 node scripts/blender/run_scene.mjs --scene interior|stage|neon|camp|bedroom|classroom|living|meeting|ktv|cafe|office|bar|street|roof|dance") })]));
  }

  async function refresh(): Promise<void> {
    try {
      entries = (await reqJson<{ scenes: SceneSummary[] }>("/scenes")).scenes ?? [];
    } catch (e) {
      entries = [];
      list.replaceChildren(el("div", { class: "ns-director-prop-blank", text: tf("场景列表读不到：{0}", (e as Error).message) }));
      return;
    }
    paintList();
  }

  async function run(fn: () => Promise<unknown>): Promise<void> {
    const gates: Array<HTMLInputElement | HTMLButtonElement> = [fileInput, upBtn, clearBtn];
    gates.forEach((n) => { n.disabled = true; });
    try { await fn(); } catch (e) { toast(tf("失败：{0}", (e as Error).message)); }
    gates.forEach((n) => { n.disabled = false; });
  }

  upBtn.onclick = () => void run(async () => {
    const f = fileInput.files?.[0];
    fileInput.value = "";
    if (!f) { toast(t("先选一个 .glb")); return; }
    const saved = await reqJson<{ name: string }>("/scenes/save", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: f.name, glb: await readFileBase64(f) }),
    });
    toast(tf("已上传：{0}", saved.name));
    await refresh();
    await loadSet(saved.name);
  });
  clearBtn.onclick = () => void run(async () => { clearSet(); });
  castBtn.onclick = () => void run(async () => { await saveCast(); });

  function clearSet(note?: string): void {
    if (!current && !setRoot) return;
    removeSet();
    toast(note ?? t("布景已清除"));
  }

  /** 开侧弹层即重问一遍场景库（与旧弹窗 open() 同语义）；开关归 chrome.popPanel */
  onPopShow(pop, () => { void refresh(); });

  return {
    popEl: pop,
    currentSet: () => current,
    serializeLayout,
    applyLayout,
    selectedName: () => (selected ? String(selected.name) : ""),
    load: (name: string) => loadSet(name),
    clear: (note?: string) => clearSet(note),
    reground: () => groundAll(),
    applyHdri: (name: string) => loadHdriByName(name),
    clearHdri: () => clearHdriState(),
  };
}