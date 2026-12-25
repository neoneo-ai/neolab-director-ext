import { createToast } from './toast.js';
import { PRESET_LABELS, presetGroups } from '../pose/presets.js';
import { SCENE_FILE_EXT, summarizeSceneFile, hashSceneFile } from '../pose/sceneFile.js';
import { createLibraryPanel } from './libraryPanel.js';
import { createPropPanel } from './propPanel.js';
import { createPropImport, mountPropImportPanel } from './propImport.js';
import { mountLocationPanel } from './locationImport.js';
import { createPanoCropPanel } from './panoCropPanel.js';

import { createRefPlanePanel } from './refPlanePanel.js';
import { createPhoto3D, PHOTO3D_OFFLINE_HINT, PHOTO3D_VIEW, PHOTO3D_VIEWS, PHOTO3D_VIEW_HINTS, PHOTO3D_VIEW_LABELS, normalizeView } from './photo3d.js';
import {
  createPhoto3DMesh,
  meshMetaNote,
  meshTimingNote,
  normalizeMeshPersons,
  MESH_ENGINE_DEFAULT,
  MESH_ENGINE_HINTS,
  MESH_ENGINE_LABELS,
  MESH_ENGINES,
  MESH_PERSONS_MAX,
  MESH_PERSONS_DEFAULT,
  PHOTO3D_MESH_OFFLINE_HINT,
} from './photo3dMesh.js';
import { createMeshViewer } from './meshViewer.js';
import { createBodyImport, mountBodyImportPanel } from './bodyImport.js';
import { mountBodyShapePanel } from './bodyShapePanel.js';
import { mountHandPanel } from './handPanel.js';
import { handBoneEulers } from '../pose/handPoses.js';


import { EXPORT_FORMATS, exportFormatOf } from '../export/poseImage.js';
import { HDRI_VIEW_FOVS, HDRI_VIEW_FOV_DEFAULT } from '../core/hdriBackground.js';
import { createAnimationPanel } from './animationPanel.js';
import { createVideoPanel } from './videoPanel.js';
import { retargetSmpl24, assignPeopleToTargets } from '../pose/hmr2Retarget.js';

/** 参考网格最多取几个人（与 scripts/hmr2glb.py 的 MAX_PERSONS 同值） */
const MAX_MESH_PERSONS = 4;

const STORAGE_KEY = 'poseDemo.rigData';
/** 照片方向持久化：这是「左右手反不反」的开关，重开页面必须还在（见 src/ui/photo3d.js 约定 4） */
const PHOTO3D_VIEW_KEY = 'poseDemo.photo3dView';
/** 照片 → 3D 引擎选择持久化（v2：默认档从「骨架」改成「HMR2 关节」，旧键不再读 → 老用户也能用上新默认） */
const PHOTO3D_ENGINE_KEY = 'poseDemo.photo3dEngine.v2';
/** 要几个人持久化：双人照片要全部人 / 只要主角时取 1 人，是「重建几个人」的开关 */
const PHOTO3D_PERSONS_KEY = 'poseDemo.photo3dPersons';
/** 工具栏收起状态持久化：窗口矮时收起工具栏是「我要看画布」的开关，重开页面要在 */
const CHROME_KEY = 'poseDemo.chromeCollapsed';
/** 收起态要替 #toolbar 补回的外框高度：上下 padding 各 8 + border 各 1（见 main.css） */
const CHROME_PAD = 18;
/** 默认档：HMR2 的 SMPL 24 关节直接摆骨架（实测精度明显好于 MediaPipe 的骨架通路） */
const PHOTO3D_DEFAULT_ENGINE = 'hmr2-joints';
/** 引擎下拉里「骨架」那一档的 value（其余取值 = 网格引擎 id） */
const ENGINE_SKELETON = 'skeleton';
const SNAP_DEG = 15;

/** 触发一次下载（data URL / blob URL 通用） */
function downloadDataUrl(url, filename) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
}

/**
 * UI 接线（对应 ArtCraft 的 PoseModeSelector + PageSceneStore 状态）。
 * 所有 DOM 交互集中在这里，业务逻辑保留在 PoseController 中。
 *
 * 切换素体会重建控制器，所以这里不能缓存 controller 实例，
 * 一律通过 getController() 取当前实例。
 */
export function setupUI({
  camera,
  renderer,
  scene,
  orbit,
  getController,
  getCharacter,
  characters = [],
  onSwitchCharacter,
  onOutlineChange,
  onAddMember,
  onRemoveMember,
  /* 选中项的删 / 复制 / 粘贴（D / Delete / Ctrl+C / Ctrl+V）：动作都在 main.js，这里只接线 */
  onDeleteSelection = null,
  onCopySelection = null,
  onPasteSelection = null,
  /** () => 复制板里有没有内容（空时 Ctrl+V 把按键留给浏览器的常规粘贴） */
  hasClipboard = null,
  onSwitchLook,
  onExportPoseImages,
  /** () => { bound, clipName, muted, hasLane }：当前角色的动画接管状态（可缺省） */
  getAnimStatus = () => null,
  /** () => {x,y,z}：当前角色脚下的世界位置（参考网格对齐用；可缺省 = 原点） */
  getAnchor = () => null,
  /** () => [{ id, hips, x, active }]：场上所有素体（多人关节套用按 x 分配；可缺省） */
  getPoseTargets = () => [],
  /** () => 道具运行时（src/core/props.js 的 createPropRuntime 返回值；可缺省 = 物体面板不可用） */
  getPropRuntime = null,
  /** () => 参考图层（src/core/refPlanes.js 的 createRefPlanes 返回值；可缺省 = 参考图面板不可用） */
  getRefPlanes = null,
  /** () => HDRI 全景背景层（src/core/hdriBackground.js 的 createHdriBackground 返回值；可缺省 = 按钮提示未接线） */
  getHdriBg = null,
  /** () => 场地资产导入层（src/ui/locationImport.js 的 createLocationImport 返回值；可缺省 = 面板不可用） */
  getLocationImport = null,
  /** (on:boolean) => void（全景框选面板的「视口框选」开关 → main.js 的渲染画布拖框控制器） */
  onViewportPick = null,

  /** () => 当前活动骨架的髋骨（物体挂点用；可缺省） */
  getHips = null,
  /** (mode:'translate'|'rotate'|'scale') => void：面板上切了物体 gizmo 的档位（可缺省） */
  onPropGizmoMode = null,
  /** (opts) => 场景文件：整场导出（全部素体 + 全部物体 + 机位） */
  onExportSceneFile = null,
  /** (file) => Promise<结果>：打开整场（覆盖当前场景：素体裁齐、道具先清后加、按左右对号入座） */
  onApplySceneFile = null,
  /** () => 素体下拉条目（注册表口径：内置 + localStorage 自定义）；给了就走动态口径 */
  getCharacterOptions = null,
  /** 内置素体键名（网页导入不得覆盖它们；面板与状态层两道保险） */
  bodyReserved = [],
  /** (cfg, detail) => 登记进运行时注册表（导入成功后调用） */
  onBodyRegistered = null,
  /** () => 场上实例正在用的 key（删除登记时提示「还有几个实例在用」） */
  listBodyKeys = null,
  /** () => 活动角色的身材形变运行时（src/core/bodyMorphApply.js 的产物；无 = 面板显示不可形变） */
  getMorphRuntime = null,
  /** (morph) => 形变落到网格 + 落盘，返回 { ok, error, morph, metrics, notes } */
  onApplyMorph = null,
  /** (on:boolean) => void：「素人：显示/隐藏」开关（状态交 main 落地；可缺省 = 按钮只切文案） */
  onSubjectsVisible = null,
  /** () => boolean：main 的素人显隐真值（载入全景会自动关人物 → 按钮文案要跟它同步） */
  getSubjectsVisible = null,
  /** () => void：画布上的吸附 / 姿势模式变了 → 宿主桥把状态快照发回面板镜像（单机不传 = 不发生） */
  onStateChange = null,
}) {

  const $ = (id) => document.getElementById(id);
  const c = () => (getController ? getController() : null);
  /** 握姿落骨（面板「挂到骨骼」与换姿势后的重握共用同一条口径）：
   *  handBoneEulers 而不是 gestureBoneEulers —— palm 不给 = 掌向照用户摆的，握姿只闭手指。
   *  history=false：换姿势重握不该在撤销栈里多占一条（那次动作本身才是用户要撤销的东西）。
   */
  function applyGripPose({ side = null, gesture = null, curl = null, spread = null } = {}, { history = true, label = "握姿" } = {}) {
    const cc = c();
    if (!cc || !side) return false;
    const shape = handBoneEulers({ side, curl, spread });
    if (!shape) return false;
    cc.applyHandPose(shape, { history, label });
    return true;
  }

  /**
   * 重定向套完之后的自查（越界拉回可行域 + 手插身体沿体表解穿）。
   *
   * 重定向是把 SMPL 的关节方向硬贴到骨架的骨轴上：估计噪点会带来「反折膝 / 过伸肘」
   * 这类解剖上不存在的位置；手插进骨盆/大腿（插兜、手背到腰后）这类穿模，
   * 当前角色的控制器带绑定基线 → 走同一条 clampPoseLimits + resolvePenetration
   * （只推有自由末端的手臂）；非活动角色没有控制器（拿不到那副骨架的绑定基线），跳过，
   * 不硬套别人骨架的基线。
   * @returns {null | { clamped:number, maxOverDeg:number, penCount:number, worstCm:number, pushed:number, notes:string[] }}
   */
  function selfCheckRetarget(target) {
    const cc = c();
    if (!cc || !target?.active || cc.hips !== target.hips) return null;
    const clampRes = cc.clampPoseLimits() ?? { hits: [], maxOverDeg: 0 };
    const pen = cc.resolvePenetration({ report: false }) ?? { count: 0, maxOverlapCm: 0, movedSides: [] };
    const notes = [];
    if (clampRes.hits?.length) {
      notes.push(`关节活动域限幅 ${clampRes.hits.length} 根（最大越界 ${clampRes.maxOverDeg ?? 0}°，已拉回可行域）`);
    }
    const pushed = pen.movedSides?.length ?? 0;
    if (pushed) {
      notes.push(`自身穿模已解穿 ${[...new Set(pen.movedSides)].join(' + ')} 手沿体表推出 ${pen.rounds} 轮${pen.count ? `，余 ${pen.count} 处` : ''}`);
    } else if (pen.count) {
      notes.push(`自身穿模 ${pen.count} 处，最深 ${pen.maxOverlapCm}cm`);
    }
    /* 网格级残留（胶囊近似的盲区：检测报 0 而蒙皮扎进去几厘米）单独说 */
    notes.push(...cc.penWarnings({ meshDepthCm: pen.meshDepthCm, meshHits: pen.meshHits }));

    return {
      clamped: clampRes.hits?.length ?? 0,
      maxOverDeg: clampRes.maxOverDeg ?? 0,
      penCount: pen.count ?? 0,
      worstCm: pen.maxOverlapCm ?? 0,
      pushed,
      notes,
    };
  }




  const btnPose = $('btnPose');
  const btnSnap = $('btnSnap');
  const btnSave = $('btnSave');
  const btnLoad = $('btnLoad');
  const btnReset = $('btnReset');
  const btnSnapshot = $('btnSnapshot');
  const toolbar = $('toolbar');
  const btnChrome = $('btnChrome');
  const btnOutline = $('btnOutline');
  const btnLook = $('btnLook');
  const modelSel = $('modelSel');
  const btnAddMember = $('btnAddMember');
  const btnRemoveMember = $('btnRemoveMember');
  const modePill = $('modePill');
  const rigJson = $('rigJson');
  const presetSel = $('presetSel');
  const readout = $('boneReadout');
  const toast = createToast($('toast'));
  const btnSceneSave = $('btnSceneSave');
  const btnSceneLoad = $('btnSceneLoad');
  const fileInputScene = $('fileInputScene');
  const btnProps = $('btnProps');
  const propHost = $('propPanel');
  const btnPropImport = $('btnPropImport');
  const propImportHost = $('propImportPanel');
  const btnRefPlanes = $('btnRefPlanes');
  const refPlaneHost = $('refPlanePanel');
  const btnLib = $('btnLib');
  const libPanel = $('poseLibPanel');
  const btnBody = $('btnBodyImport');
  const bodyHost = $('bodyPanel');
  const btnBodyShape = $('btnBodyShape');
  const bodyShapeHost = $('bodyShapePanel');
  const btnHand = $('btnHand');
  const handHost = $('handPanel');
  const btnLocation = $('btnLocation');
  const locationHost = $('locationPanel');
  const btnPanoCrop = $('btnPanoCrop');
  const panoCropHost = $('panoCropPanel');



  // ── 素体下拉（Y Bot / Soldier / 程序化骨架 / 网页导入的自定义素体）──
  /* 条目来源：注册表 getter（内置 + localStorage 自定义）优先，静态数组兜底。
     导入新素体后要能刷新下拉，所以填充逻辑抽成函数，不写死在初始化里。 */
  const charList = () => (getCharacterOptions ? getCharacterOptions() : characters) ?? [];

  /** 重建下拉条目（keep 优先保住当前选中；选中项没了就回落到第一项并同步到运行时） */
  function fillModelOptions(keep = null) {
    const items = charList();
    const prev = keep ?? modelSel.value;
    modelSel.innerHTML = '';
    for (const item of items) {
      const opt = document.createElement('option');
      opt.value = item.key;
      /* 自定义条目带标记：一眼看出「这是本机导入的」，也方便发现登记簿脏数据 */
      opt.textContent = item.custom ? `${item.label} ·本机` : item.label;
      modelSel.appendChild(opt);
    }
    if (items.length === 0) modelSel.style.display = 'none';
    else modelSel.style.display = '';
    if (items.some((i) => i.key === prev)) modelSel.value = prev;
    else modelSel.value = items[0]?.key ?? '';
  }

  fillModelOptions();

  modelSel.addEventListener('change', async (e) => {
    const key = e.target.value;
    if (!onSwitchCharacter) return;
    toast.show('正在加载素体…');
    try {
      await onSwitchCharacter(key);
    } catch (err) {
      toast.show('素体加载失败：' + err.message);
      /* 加载失败要回落：下拉停在一个「其实没装上」的素体上，比报个 toast 更坑 */
      modelSel.value = getCharacter?.()?.key ?? modelSel.value;
    }
  });

  function setModelSelect(key) {
    if (!key) return;
    /* 注册表里新登记的条目要先补进下拉，否则「导入成功 → 下拉里没有 → 切不过去」 */
    if (![...modelSel.options].some((o) => o.value === key)) fillModelOptions(key);
    else modelSel.value = key;
  }

  /** 刷新素体下拉（网页导入新素体 / 删除登记后调用；保留当前选中） */
  function refreshModelSelect() {
    fillModelOptions(getCharacter?.()?.key ?? modelSel.value);
  }


  // ── 多人：添加 / 删除素体 ──
  btnAddMember.addEventListener('click', async () => {
    if (!onAddMember) return;
    toast.show('正在加载素体…');
    try {
      await onAddMember();
    } catch (err) {
      toast.show('添加失败：' + err.message);
    }
  });

  btnRemoveMember.addEventListener('click', () => {
    if (!onRemoveMember) return;
    if (!onRemoveMember()) toast.show('至少保留一个素体');
  });

  // ── 姿势模式 ──
  function syncModeUI() {
    const cc = c();
    const on = cc ? cc.poseMode : false;
    btnPose.textContent = on ? '完成姿势 (K)' : '进入姿势模式 (K)';
    modePill.textContent = on ? '模式：姿势（点红球转骨骼 · 再点人像出移动箭头）' : '模式：选择（点击人像开始摆姿势）';
    modePill.classList.toggle('pose', on);
    syncSubjectsUI(); // 人物按钮文案跟 main 真值走（全景档会自动关人物）
    onStateChange?.();
  }

  function setPoseMode(on) {
    const cc = c();
    if (!cc) return;
    cc.setPoseMode(on);
    syncModeUI();
  }

  btnPose.addEventListener('click', () => setPoseMode(!(c()?.poseMode ?? false)));

  // ── 旋转吸附 ──
  function syncSnapUI() {
    const on = c()?.snapEnabled ?? false;
    btnSnap.textContent = on ? `吸附：${SNAP_DEG}° (N)` : '吸附：关 (N)';
    onStateChange?.();
  }
  btnSnap.addEventListener('click', () => {
    const cc = c();
    if (!cc) return;
    cc.toggleSnap();
    syncSnapUI();
    toast.show(cc.snapEnabled ? `旋转吸附 ${SNAP_DEG}°` : '关闭吸附');
  });

  // ── 姿态预设（按分组生成 optgroup，新增预设只需改 presets.js）──
  presetSel.innerHTML = '<option value="">姿态预设…</option>';
  for (const group of presetGroups()) {
    const og = document.createElement('optgroup');
    og.label = group.label;
    for (const item of group.items) {
      const opt = document.createElement('option');
      opt.value = item.key;
      opt.textContent = item.label;
      og.appendChild(opt);
    }
    presetSel.appendChild(og);
  }

  // ── 姿态预设 ──
  presetSel.addEventListener('change', (e) => {
    const key = e.target.value;
    const cc = c();
    if (key && cc) {
      cc.applyPreset(key);
      toast.show(`已套用预设：${PRESET_LABELS[key] ?? key}`);
    }
    e.target.value = ''; // 允许重复选同一项
  });

  // ── 保存 / 恢复 / 重置 ──
  btnSave.addEventListener('click', () => {
    const cc = c();
    const json = cc ? cc.exportRigData() : '';
    if (!json) {
      toast.show('未找到髋骨');
      return;
    }
    rigJson.value = json;
    localStorage.setItem(STORAGE_KEY, json); // 对应 rigData 存入场景 JSON
    toast.show(`已保存 rigData（${json.length} 字节）`);
  });

  btnLoad.addEventListener('click', () => {
    const src = rigJson.value.trim() || localStorage.getItem(STORAGE_KEY);
    if (!src) {
      toast.show('没有可恢复的姿态');
      return;
    }
    try {
      c()?.importRigData(src);
      toast.show('已从 rigData 恢复姿态');
    } catch (err) {
      toast.show('rigData 解析失败：' + err.message);
    }
  });

  btnReset.addEventListener('click', () => {
    c()?.resetPose();
    toast.show('已重置为初始姿态');
  });

  // ── OpenPose 导入 / 导出 ──
  const btnImportOP = $('btnImportOP');
  const btnExportOP = $('btnExportOP');
  const fileInputOP = $('fileInputOP');

  btnImportOP.addEventListener('click', () => {
    fileInputOP.click();
  });

  /* 导入结果的 toast：2D / 3D 通路都会自动做腿部校正与接地，把结果说清楚才方便排查 */
  function reportOpenPoseImport(result) {
    const parts = [];
    if (result.legsFixed) parts.push(`腿部校正 ${result.legsFixed}`);
    if (result.yaw) parts.push(`朝向 ${result.yaw > 0 ? '+' : ''}${result.yaw}°`);
    if (result.groundShift) parts.push(`接地 ${result.groundShift.toFixed(2)}m`);
    const extra = parts.length ? ` · ${parts.join(' · ')}` : '';
    /* 有动画在写骨骼时补一句：刚套的姿态会被动画盖掉（这是"导入没变化"的头号原因） */
    const anim = getAnimStatus() ?? null;
    const warn = anim?.bound
      ? anim.muted
        ? ` · 泳道「${anim.clipName}」已静音，姿态不会被覆盖`
        : ` · 注意：动画「${anim.clipName}」正接管骨骼，会盖掉这个姿态（时间轴里静音该泳道，或按 K 进姿势模式）`
      : '';
    toast.show(`已套用姿态（${result.joints} 个关节${extra}）${warn}`);
  }

  /**
   * 把 OpenPose 载荷（JSON 文本或 { people } 对象）套进当前骨架。
   * 文件导入与照片估点共用这一条通路 —— 估点的 3D 关键点必须原样进 importOpenPose，
   * 任何「顺手换算」（翻 Y / 取反 x / 归一化）都会把躯干与腿翻面。
   */
  function applyOpenPosePayload(payload) {
    const cc = c();
    if (!cc) {
      toast.show('控制器未就绪');
      return null;
    }
    try {
      const result = cc.importOpenPose(payload);
      reportOpenPoseImport(result);
      return result;
    } catch (err) {
      toast.show('姿态套用失败：' + err.message);
      return null;
    }
  }

  fileInputOP.addEventListener('change', async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    fileInputOP.value = ''; // 允许重复导入同一文件

    try {
      applyOpenPosePayload(await file.text());
    } catch (err) {
      toast.show('OpenPose 导入失败：' + err.message);
    }
  });

  // ── 照片 → 3D 姿态（本机 MediaPipe 估点；估点端点只在 dev / preview 挂载）──
  const btnPhoto3D = $('btnPhoto3D');
  const fileInputPhoto = $('fileInputPhoto');
  const photo3dViewSel = $('photo3dViewSel');
  /** 引擎下拉：骨架（MediaPipe）/ 网格·胶囊 / 网格·HMR2（新增的通路，见 src/ui/photo3dMesh.js） */
  const photo3dEngineSel = $('photo3dEngineSel');
  const meshPersonsSel = $('meshPersonsSel');
  const btnMeshClear = $('btnMeshClear');
  /** 读持久化的照片方向（脏数据 / 老版本一律回 front） */
  let savedPhoto3DView = PHOTO3D_VIEW;
  try {
    savedPhoto3DView = normalizeView(localStorage.getItem(PHOTO3D_VIEW_KEY) || PHOTO3D_VIEW);
  } catch {
    savedPhoto3DView = PHOTO3D_VIEW;
  }
  const photo3d = createPhoto3D({
    toast: (msg) => toast.show(msg),
    /* 姿态签名：保存时据此判定「来源元数据是否还对应当前姿态」（画布内撤销不经 UI） */
    getSignature: () => c()?.capturePose?.() ?? null,
    view: savedPhoto3DView,
  });

  /** 持久化的引擎选择：脏值 / 老用户（没有这个键）一律回默认档（HMR2 关节） */
  let savedPhoto3DEngine = PHOTO3D_DEFAULT_ENGINE;
  /** 「要几个人」的当前值（下拉 ↔ localStorage，脏值回默认） */
  let savedMeshPersons = MESH_PERSONS_DEFAULT;
  try {
    savedMeshPersons = normalizeMeshPersons(localStorage.getItem(PHOTO3D_PERSONS_KEY));
  } catch {
    savedMeshPersons = MESH_PERSONS_DEFAULT;
  }
  try {
    const raw = localStorage.getItem(PHOTO3D_ENGINE_KEY);
    if (raw === ENGINE_SKELETON || MESH_ENGINES.includes(raw)) savedPhoto3DEngine = raw;
  } catch {
    savedPhoto3DEngine = PHOTO3D_DEFAULT_ENGINE;
  }

  /** 网格通路客户端（照片 → GLB）+ 场景里的参考网格查看器（半透明叠加，见 src/ui/meshViewer.js） */
  const photo3dMesh = createPhoto3DMesh({
    toast: (msg) => toast.show(msg),
    engine: savedPhoto3DEngine === ENGINE_SKELETON ? MESH_ENGINE_DEFAULT : savedPhoto3DEngine,
  });
  const meshViewer = createMeshViewer({ scene });

  /** 当前引擎：skeleton（MediaPipe 骨架）| capsule | hmr2（网格 → GLB） */
  function currentEngine() {
    const v = photo3dEngineSel?.value;
    return v === ENGINE_SKELETON || MESH_ENGINES.includes(v) ? v : savedPhoto3DEngine;
  }
  const isMeshEngine = () => MESH_ENGINES.includes(currentEngine());

  /** 引擎下拉 ↔ 持久化 + 网格档高亮（蓝色 = 走 GLB/关节，与骨架通路的琥珀「照片方向」区分开） */
  function syncPhoto3DEngine({ persist = true } = {}) {
    const engine = currentEngine();
    savedPhoto3DEngine = engine;
    if (engine !== ENGINE_SKELETON) photo3dMesh.setEngine(engine);
    if (photo3dEngineSel) {
      photo3dEngineSel.value = engine;
      photo3dEngineSel.classList.toggle('is-mesh', engine !== ENGINE_SKELETON);
      photo3dEngineSel.title = engine === ENGINE_SKELETON
        ? '照片 → 3D 通路：MediaPipe 估 BODY_25 关节，直接摆当前骨架（快，三维精度有限）'
        : `照片 → 3D 通路：${MESH_ENGINE_LABELS[engine]} —— ${MESH_ENGINE_HINTS[engine]}`;
    }
    /* 「要几个人」只在网格/关节档出现（骨架档是单人通路） */
    syncMeshPersonsUI();
    if (persist) {
      try {
        localStorage.setItem(PHOTO3D_ENGINE_KEY, engine);
      } catch {
        /* 隐私模式下不持久化，不影响本次使用 */
      }
    }
    return engine;
  }

  /**
   * HMR2 类引擎不可用时自动回落到骨架档 —— 新机器没装 SMPL / 权重也能直接用，
   * 并在 toast 里说清为什么（绝不静默改用户选的东西）。
   * @returns {boolean} 是否发生了回落
   */
  function ensureEngineUsable() {
    const engine = currentEngine();
    if (engine === ENGINE_SKELETON) return false;
    const av = photo3dMesh.availability;
    const state = av?.local ? photo3dMesh.engineState(engine) : null;
    if (av?.local && state?.ok) return false;
    savedPhoto3DEngine = ENGINE_SKELETON;
    if (photo3dEngineSel) photo3dEngineSel.value = ENGINE_SKELETON;
    /* 回落不落进 localStorage：等用户装好 SMPL / 权重，下次打开就自动用回 HMR2 */
    syncPhoto3DEngine({ persist: false });
    syncPhoto3DUI();
    toast.show(`${MESH_ENGINE_LABELS[engine] ?? engine} 不可用：`
      + `${state?.hint ?? av?.hint ?? '网格服务未就绪'} → 已回落到「骨架·MediaPipe」`);
    return true;
  }

  /** 「清除参考网格」按钮的可用性（没有网格就禁用，避免点了没反应） */
  function syncMeshClearUI() {
    if (btnMeshClear) btnMeshClear.disabled = !meshViewer.object;
  }

  /**
   * 「要几个人」下拉 ↔ 持久化 + 只在网格档显示（骨架档是单人通路，摆这个开关只会误导）。
   * @returns {number} 生效的 persons
   */
  function syncMeshPersonsUI() {
    const persons = savedMeshPersons;
    if (meshPersonsSel) {
      meshPersonsSel.value = String(persons);
      meshPersonsSel.style.display = isMeshEngine() ? '' : 'none';
      meshPersonsSel.title = persons >= MESH_PERSONS_MAX
        ? '要重建几个人：出框（上限 4）后逐个推理。要全部人 = 双人照片也能全都重建'
        : `只取前 ${persons} 个最大的框：更快也更稳（假人框少），代价是多人照片会漏人`;
    }
    try {
      localStorage.setItem(PHOTO3D_PERSONS_KEY, String(persons));
    } catch {
      /* 隐私模式下不持久化，不影响本次导入 */
    }
    return persons;
  }

  /** 下拉框 ↔ photo3d.view 同步 + 非默认档高亮（琥珀色 = 左右手约定换了一套） */
  function syncPhoto3DView() {
    const view = photo3d.view;
    if (photo3dViewSel) {
      photo3dViewSel.value = view;
      photo3dViewSel.classList.toggle('is-mirrored', view !== PHOTO3D_VIEW);
      photo3dViewSel.title = `照片方向：${PHOTO3D_VIEW_HINTS[view]}`
        + `。普通照片选「正面照」，前置摄像头自拍 / 镜像图选「自拍·镜像」，背影照选「背面照」——选错就是左右手位置搞反`;
    }
    try {
      localStorage.setItem(PHOTO3D_VIEW_KEY, view);
    } catch {
      /* 隐私模式下 localStorage 不可写：只是不持久化，不影响本次估点 */
    }
    return view;
  }

  if (photo3dViewSel) {
    /* 只保留合法选项，再按保存值回填（HTML 里已写死三项，这里防脏值） */
    for (const opt of photo3dViewSel.options) {
      if (!PHOTO3D_VIEWS.includes(opt.value)) opt.remove();
    }
    syncPhoto3DView();
    photo3dViewSel.addEventListener('change', async () => {
      const view = photo3d.setView(photo3dViewSel.value);
      syncPhoto3DView();
      syncPhoto3DUI();
      /* 已经估过照片 → 直接拿同一张图重估：这就是「左右手反了」的一键修复
         （photo3d.last 里留着上次的 dataURL，不用用户重新选图） */
      if (photo3d.last?.dataUrl && c()) {
        toast.show(`照片方向：${PHOTO3D_VIEW_LABELS[view]} · 用同一张照片重估…`);
        await runPhoto3D(() => photo3d.reestimate({ view }));
        return;
      }
      toast.show(`照片方向：${PHOTO3D_VIEW_LABELS[view]} · 左右手按此约定（${PHOTO3D_VIEW_HINTS[view]}）`);
    });
  }

  /** 按钮可用性 = 探测结果。探测不通时标题里写清原因（构建产物 / 缺 Python / 缺 mediapipe 都算） */
  function syncPhoto3DUI() {
    if (!btnPhoto3D) return;
    /* 网格通路：可用性看所选引擎自己的探测条目（HMR2 缺 SMPL / 权重时给出「怎么补」） */
    if (isMeshEngine()) {
      const av = photo3dMesh.availability;
      const engine = currentEngine();
      if (!av) {
        btnPhoto3D.disabled = true;
        btnPhoto3D.title = '正在检测本机网格服务…';
        return;
      }
      const state = av.local ? photo3dMesh.engineState(engine) : null;
      const ok = !!av.local && !!state?.ok;
      btnPhoto3D.disabled = !ok;
      btnPhoto3D.title = ok
        ? (engine === 'hmr2-joints'
          ? `骨架·HMR2 关节：${MESH_ENGINE_HINTS[engine]}`
          : `${MESH_ENGINE_LABELS[engine]}：照片 → GLB → 半透明叠在场景里（${MESH_ENGINE_HINTS[engine]}）`)
        : (state?.hint ?? av.hint ?? PHOTO3D_MESH_OFFLINE_HINT);
      return;
    }
    const av = photo3d.availability;
    const viewLabel = PHOTO3D_VIEW_LABELS[photo3d.view];
    if (!av) {
      btnPhoto3D.disabled = true;
      btnPhoto3D.title = '正在检测本机估点服务…';
      return;
    }
    btnPhoto3D.disabled = !av.ok;
    btnPhoto3D.title = av.ok
      ? `${av.estimator} 估点（模型 ${photo3d.model} · 照片方向 ${viewLabel}）：BODY_25 三维关键点直接套到当前骨架，存入库时带参考图与来源元数据`
      : (av.hint ?? PHOTO3D_OFFLINE_HINT);
  }
  if (photo3dEngineSel) {
    /* 只保留合法选项（HTML 里写死三项，这里防脏 DOM） */
    for (const opt of photo3dEngineSel.options) {
      if (opt.value !== ENGINE_SKELETON && !MESH_ENGINES.includes(opt.value)) opt.remove();
    }
    syncPhoto3DEngine();
    photo3dEngineSel.addEventListener('change', () => {
      const engine = syncPhoto3DEngine();
      syncPhoto3DUI();
      /* 换到网格档才探网格服务：省得开页面就起 Python（HMR2 的探测要查一堆包） */
      if (engine !== ENGINE_SKELETON) photo3dMesh.probe().then(syncPhoto3DUI);
      toast.show(engine === ENGINE_SKELETON
        ? '照片 → 3D：骨架通路（MediaPipe → BODY_25 → 当前骨架）'
        : `${MESH_ENGINE_LABELS[engine]}：估完把 GLB 半透明叠在场景里，和灰白黏土对照`);
    });
  }
  syncPhoto3DUI();
  photo3d.probe().then(syncPhoto3DUI);
  if (meshPersonsSel) {
    /* 只保留合法档（HTML 写死三项，这里防脏 DOM），再按保存值回填 */
    for (const opt of meshPersonsSel.options) {
      if (normalizeMeshPersons(opt.value) !== Number(opt.value)) opt.remove();
    }
    syncMeshPersonsUI();
    meshPersonsSel.addEventListener('change', () => {
      savedMeshPersons = normalizeMeshPersons(meshPersonsSel.value);
      syncMeshPersonsUI();
      toast.show(savedMeshPersons >= MESH_PERSONS_MAX
        ? '照片 → 3D：要全部人（≤4），双人照片全都重建'
        : `照片 → 3D：只取前 ${savedMeshPersons} 个最大的框（多人照片会漏人，但更快更稳）`);
    });
  }
  /* 默认档是 HMR2 关节：启动就探一次网格服务；装不上时自动回落并说明原因 */
  if (currentEngine() !== ENGINE_SKELETON) {
    photo3dMesh.probe().then(() => {
      ensureEngineUsable();
      syncPhoto3DUI();
    });
  }
  syncMeshClearUI();

  /**
   * 估点结果 → 骨架 + 提示。选文件与「换照片方向重估」共用同一条路，
   * 否则重估出来的姿态会带着上一次的 view 进库（来源元数据必须与姿态一致）。
   * @param {object} out photo3d.estimate / reestimate 的成功返回
   * @returns {boolean} 是否套用成功
   */
  function applyPhoto3DResult(out) {
    const applied = applyOpenPosePayload({ version: 1, people: out.people });
    syncPhoto3DUI();
    if (!applied) {
      photo3d.clearLast(); // 没套上的姿态不该被当成「照片估出来的」存进库
      return false;
    }
    /* 签名必须在套用之后抓：保存时据此判定「来源元数据还对不对得上当前姿态」 */
    photo3d.markSignature(c()?.capturePose?.() ?? null);
    /* 左右手自检：把「举高的手」直接报出来，用户对照照片一眼就知道 view 选没选对
       （选错 = 左右手位置搞反，改下拉即可在同一张照片上重估，不用重新拍照） */
    const handed = out.handedness?.text;
    const view = out.view ?? photo3d.view;
    toast.show(
      `照片「${out.label}」估点完成 · ${out.meta.estimator ?? `模型 ${photo3d.model}`} · ${PHOTO3D_VIEW_LABELS[view]}`
      + (handed ? ` · ${handed}` : '')
      + (view === 'front' ? '（左右手反了就把照片方向切「自拍·镜像」重估）' : ''),
    );
    return true;
  }

  /** 一次只跑一张：估点走本机 Python（首次要下模型），重复提交会互相排队 */
  async function runPhoto3D(runner) {
    if (btnPhoto3D) btnPhoto3D.disabled = true;
    if (photo3dViewSel) photo3dViewSel.disabled = true;
    try {
      const out = await runner();
      if (!out.ok) {
        toast.show(`照片估点失败：${out.error}`);
        return false;
      }
      return applyPhoto3DResult(out);
    } finally {
      /* 与网格通路同规矩：成功也要恢复按钮，否则第二次导不进来 */
      if (photo3dViewSel) photo3dViewSel.disabled = false;
      syncPhoto3DUI();
    }
  }

  /**
   * 网格/关节通路：照片 → GLB（网格档）或 SMPL 24 关节（关节档）。
   * 与骨架通路互不影响：网格档只往场景里加参考网格，关节档才改骨骼。
   *
   * 注意 **finally 里必须恢复按钮**：早先只在失败分支调 syncPhoto3DUI，
   * 估点成功后按钮一直是灰的 —— 用户第二次就点不动了（实测反馈）。
   */
  async function runPhoto3DMesh(file) {
    if (btnPhoto3D) btnPhoto3D.disabled = true;
    if (photo3dEngineSel) photo3dEngineSel.disabled = true;
    try {
      const engine = currentEngine();
      /* 要几个人 = 工具栏下拉（默认要全部人，服务端上限 4）：检出几个人就补几个素体。
         旧做法是「按场上素体数量要人」—— 1 个素体时后端只跑 1 个 bbox，
         于是双人照片永远只有一个人被重建（实测反馈：「怎么还是只有一个人」）。
         单人照片 EfficientDet 去重后只出 1 框，所以默认要全部人成本不变。 */
      const persons = savedMeshPersons;
      const out = await photo3dMesh.estimate(file, { engine, persons });

      if (!out.ok) {
        toast.show(`网格估点失败：${out.error}`);
        return false;
      }

      /* 「骨架·HMR2 关节」：不显示网格，直接用 SMPL 24 关节驱动场上的素体。
         多人时按**画面左右**分配给并排的素体（见 assignPeopleToTargets）——
         一个骨架只能套一个人，所以素体不够先自动补齐，超出上限补不动时才截断。 */
      if (out.engine === 'hmr2-joints') {
        const people = Array.isArray(out.meta?.people) && out.meta.people.length
          ? out.meta.people
          : (Array.isArray(out.joints24) ? [{ joints24: out.joints24 }] : []);
        if (!people.length) {
          toast.show('HMR2 没有回传关节（脚本版本旧？请重新估点）');
          return false;
        }
        /* 一个骨架只能套一个人 → 场上素体不够就自动补齐（导入 N 人照片就该有 N 个素体） */
        let addedRigs = 0;
        while (addedRigs < MAX_MESH_PERSONS && onAddMember
               && (getPoseTargets?.() ?? []).filter((t) => t?.hips).length < people.length) {
          await onAddMember();
          addedRigs += 1;
        }
        const targets = (getPoseTargets?.() ?? []).filter((t) => t?.hips);
        if (!targets.length) {
          toast.show('控制器未就绪：先加载素体再套用 HMR2 关节');
          return false;
        }
        const pairs = assignPeopleToTargets(people, targets);
        const results = [];
        for (const { personIndex, targetIndex } of pairs) {
          const rr = retargetSmpl24(targets[targetIndex].hips, people[personIndex].joints24, { ground: true });
          if (rr.ok) results.push(rr);
        }
        if (!results.length) {
          toast.show('HMR2 关节套用失败：所有素体都没能套上');
          return false;
        }
        /* 套完自查（限幅拉回 + 手插身体沿体表解穿），在抓签名之前做 —— 签名要记的是最终姿态 */

        const check = selfCheckRetarget(targets.find((t) => t.active));
        /* 套用后抓签名（只对当前角色有意义；保存时据此判定来源是否还对得上） */
        try {
          photo3d.markSignature(c()?.capturePose?.() ?? null);
        } catch {
          /* capturePose 失败不影响姿态本身 */
        }
        const meta = out.meta ?? {};
        const infer = meshTimingNote(meta);
        const skipped = people.length - results.length;
        const perBone = Math.round(results.reduce((s, r) => s + r.applied, 0) / results.length);
        const peopleNote = results.length > 1 ? `${results.length} 人（按画面左右分配）` : '1 人';
        const rigNote = addedRigs > 0 ? ` · 已自动补齐 ${addedRigs} 个素体` : '';
        const checkNote = check
          ? (check.notes.length ? ` · 自查：${check.notes.join(' · ')}` : ' · 自查：解剖可行域内、无自身穿模')
          : '';
        toast.show(`HMR2 关节已套用 · ${peopleNote}${rigNote} · 每人 ${perBone} 根骨骼`
          + ` · 朝向 ${results[0].yawDeg}° · 接地 ${results[0].groundShift.toFixed(2)}m${infer}`
          + checkNote
          + meshMetaNote(meta, { noun: '姿态' })
          + (skipped > 0 ? `（还有 ${skipped} 人没有空余素体，未套用）` : ''));
        /* 补进来的素体会自动进入姿势模式，导入结束要收掉（和手动添加的默认态一致） */
        if (addedRigs > 0) setPoseMode(false);
        return true;
      }

      const shown = await meshViewer.show(out.glb, {
        /* 对齐到当前角色脚下：SMPL / 胶囊的原点都在骨盆，位置一律由包围盒算 */
        target: getAnchor?.() ?? null,
        label: out.label,
        engine: out.engine,
      });
      const meta = out.meta ?? {};
      const people = Number(meta.persons) > 1 ? `${meta.persons} 人 · ` : '';
      const size = `${people}${(out.bytes / 1024).toFixed(0)}KB / ${shown.verts} 顶点`;
      const infer = meshTimingNote(meta);
      toast.show(`参考网格已叠加 · ${MESH_ENGINE_LABELS[out.engine]} · ${size}${infer}`
        + meshMetaNote(meta, { noun: '网格' })
        + '（蓝色半透明 = 照片重建的网格，放在角色右侧并排对比）');
      return true;
    } catch (err) {
      toast.show(`网格显示失败：${err.message}`);
      return false;
    } finally {
      /* 无论成功 / 失败 / 抛异常，按钮都要回到可用状态（否则第二次导不进来） */
      if (photo3dEngineSel) photo3dEngineSel.disabled = false;
      syncPhoto3DUI();
      syncMeshClearUI();
    }
  }

  if (btnPhoto3D && fileInputPhoto) {
    btnPhoto3D.addEventListener('click', () => {
      /* 网格通路：可用性看所选引擎（缺 SMPL / 权重时把「怎么补」原样报出来） */
      if (isMeshEngine()) {
        const av = photo3dMesh.availability;
        if (!av) {
          toast.show('正在检测本机网格服务，稍后再试');
          return;
        }
        const state = av.local ? photo3dMesh.engineState(currentEngine()) : null;
        if (!av.local || !state?.ok) {
          toast.show(state?.hint ?? av.hint ?? PHOTO3D_MESH_OFFLINE_HINT);
          return;
        }
        fileInputPhoto.click();
        return;
      }
      const av = photo3d.availability;
      if (!av) {
        toast.show('正在检测本机估点服务，稍后再试');
        return;
      }
      if (!av.ok) {
        toast.show(av.hint ?? PHOTO3D_OFFLINE_HINT);
        return;
      }
      fileInputPhoto.click();
    });

    fileInputPhoto.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      fileInputPhoto.value = ''; // 允许重复选同一张
      if (!file) return;
      if (isMeshEngine()) {
        await runPhoto3DMesh(file);
        return;
      }
      if (!c()) {
        toast.show('控制器未就绪');
        return;
      }
      await runPhoto3D(() => photo3d.estimate(file));
    });
  }

  if (btnMeshClear) {
    btnMeshClear.addEventListener('click', () => {
      const had = meshViewer.clear();
      syncMeshClearUI();
      toast.show(had ? '已清除参考网格' : '当前没有参考网格');
    });
  }

  /**
   * 当前姿态的来源元数据：最近一次照片估点 → photo3d（估点参数 + 参考图路径），其它 → manual。
   * @param {string|null} id 入库后的姿态 id（决定参考图的库内路径；纯导出场景给原文件名）
   */
  function poseSourceMeta(id = null) {
    return photo3d.sourceMeta({ id, isCurrent: photo3d.isCurrent() }) ?? { type: 'manual' };
  }

  btnExportOP.addEventListener('click', () => {
    const cc = c();
    if (!cc) {
      toast.show('控制器未就绪');
      return;
    }
    try {
      const json = cc.exportOpenPose();
      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'pose_openpose.json';
      a.click();
      URL.revokeObjectURL(url);
      toast.show('已导出 OpenPose 姿态');
    } catch (err) {
      toast.show('OpenPose 导出失败：' + err.message);
    }
  });

  // ── 场景文件：整场存盘 / 读盘（全部素体 + 全部物体 + 机位）──
  /** 打开结果 → toast：人数 / 裁补素体 / 清掉的旧道具 / 物体数 / 警告条数，一项都不能少说 */
  function reportSceneImport(res) {
    if (!res) return toast.show('场景打开未接线');
    if (res.stage === 'validate') return toast.show(`场景文件不可用：${(res.errors || []).join('；')}`);
    const parts = [
      `已打开 ${res.rigsApplied}/${res.rigsTotal} 副骨架`,
      `${res.propsApplied}/${res.propsTotal} 个物体`,
    ];
    /* 参考图只在文件里有的时候报：0/0 出现在 toast 里是噪音 */
    if (res.imagesTotal) parts.push(`${res.imagesApplied}/${res.imagesTotal} 张参考图`);
    if (res.addedRigs) parts.push(`补了 ${res.addedRigs} 个素体`);
    if (res.removedRigs) parts.push(`裁掉 ${res.removedRigs} 个素体`);
    if (res.removedProps) parts.push(`清掉 ${res.removedProps} 个旧道具`);
    if (res.missingRigs) parts.push(`${res.missingRigs} 副骨架没铺上`);
    if (res.changed) parts.push('文件被手改过');
    if (res.warnings?.length) parts.push(`${res.warnings.length} 条警告`);
    if (!res.ok) parts.push(`${res.errors?.length ?? 0} 条错误`);
    toast.show(parts.join(' · '));
    if (res.warnings?.length) console.warn('[SceneFile]', res.warnings.join('\n'));
    if (res.errors?.length) console.error('[SceneFile]', res.errors.join('\n'));
  }

  const sceneFileName = (label) =>
    `${String(label || 'scene').replace(/[^\w\u4e00-\u9fa5-]/g, '_')}${SCENE_FILE_EXT}`;

  btnSceneSave.addEventListener('click', () => {
    if (!onExportSceneFile) return toast.show('场景导出未接线');
    const label = window.prompt('场景名称（写进元数据）', '未命名场景');
    if (label === null) return;
    const categories = (window.prompt('分类，逗号分隔（例：双人,格斗）', '') || '')
      .split(/[,，]/)
      .map((s) => s.trim())
      .filter(Boolean);
    let file;
    try {
      file = onExportSceneFile({ meta: { label, categories, source: poseSourceMeta() } });
    } catch (err) {
      return toast.show('场景导出失败：' + err.message);
    }
    const name = sceneFileName(label);
    const url = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: 'application/json' }));
    downloadDataUrl(url, name);
    URL.revokeObjectURL(url);
    const sum = summarizeSceneFile(file);
    toast.show(`已导出场景文件：${name}（${sum.people} 副骨架 + ${sum.props} 个物体 + 机位）`);
  });

  btnSceneLoad.addEventListener('click', () => fileInputScene.click());

  fileInputScene.addEventListener('change', async (e) => {
    const f = e.target.files?.[0];
    if (!f) return;
    fileInputScene.value = ''; // 允许重复导入同一文件
    try {
      const file = JSON.parse(await f.text());
      reportSceneImport(onApplySceneFile ? await onApplySceneFile(file) : null);
    } catch (err) {
      toast.show('场景文件读取失败：' + err.message);
    }
  });

  // ── 物体面板（内置道具 + 本地 GLB 注册表；挂到骨骼上跟着姿势走）──
  const propPanel = propHost && getPropRuntime
    ? createPropPanel({
        root: propHost,
        props: getPropRuntime(),
        getHips: () => (getHips ? getHips() : null),
        toast: (msg) => toast.show(msg),
        onGizmoMode: (mode) => onPropGizmoMode?.(mode),
        /* 道具握进手里之后，手指要跟着合上：手势表在 handPoses，落骨走控制器（同一套轴与符号）
           —— 面板只报「哪只手、什么握姿」，角度口径不在这层重写 */
        onGripPose: (pose, opts = {}) => applyGripPose(pose, opts),
      })
    : null;

  if (btnProps) {
    btnProps.addEventListener('click', () => {
      if (!propPanel) return toast.show('物体面板不可用（道具运行时未接线）');
      const open = propHost.classList.toggle('open');
      btnProps.textContent = open ? '收起物体' : '物体';
      if (open) propPanel.refresh();
    });
  }

  /** 物体面板刷新（切换素体 / 切换活动角色 / GLB 注册表到货后调用）
      导入道具面板的「道具 N 项」状态行走同一条路：主逻辑里凡调用 syncPropUI 的时机
      （注册表重拉 / 切角色 / 拖拽落定）正好也是道具数变化的时机，不必在 main.js 里散点调用。 */
  function syncPropUI() {
    propPanel?.refresh?.();
    propImportPanel?.refresh?.();
  }

  // ── 导入道具（网页导入：判定全在服务端那份 lib，产物与登记只在本机）──
  /* 与 CLI 的 npm run prop:import 同源：面板只发文件 + 选项，解码烘焙与运行时闸门都在
     scripts/lib/propImport.mjs。探测不通（静态构建 / 未起 dev 服务）→ 面板自己禁用。 */
  const propImport = propImportHost
    ? createPropImport({
        toast: (msg) => toast.show(msg),
        /* 落盘成功 = 注册表重拉（绕开缓存）+ 物体下拉一起跟上（少一步「刷新页面才能选」） */
        onRegistered: async () => {
          const props = getPropRuntime ? getPropRuntime() : null;
          if (props?.loadRegistry) await props.loadRegistry({ cacheBust: true });
          syncPropUI();
        },
      })
    : null;
  const propImportPanel = propImport
    ? mountPropImportPanel({
        root: propImportHost,
        btn: btnPropImport,
        imp: propImport,
        toast: (msg) => toast.show(msg),
        propCount: () => (getPropRuntime ? (getPropRuntime().options?.() ?? []).length : 0),
      })
    : null;

  if (btnPropImport && propImportPanel) {
    btnPropImport.addEventListener('click', () => {
      const open = propImportHost.classList.toggle('open');
      btnPropImport.textContent = open ? '收起导入道具' : '导入道具';
      if (open) propImportPanel.refresh();
    });
  }

  /** 导入道具面板刷新（导入成功 / 注册表变化后调用；状态行的「道具 N 项」靠它） */
  function syncPropImportUI() {
    propImportPanel?.refresh?.();
  }

  // ── 参考图面板（Image Planes，场景文件的 image 主体 UI）──
  const refPlanePanel =
    refPlaneHost && getRefPlanes
      ? createRefPlanePanel({
          root: refPlaneHost,
          planes: getRefPlanes(),
          toast: (msg) => toast.show(msg),
          getAnchor: () => (getAnchor ? getAnchor() : null),
        })
      : null;

  if (btnRefPlanes) {
    btnRefPlanes.addEventListener('click', () => {
      if (!refPlanePanel) return toast.show('参考图面板不可用（参考图层未接线）');
      const open = refPlaneHost.classList.toggle('open');
      btnRefPlanes.textContent = open ? '收起参考图' : '参考图';
      if (open) refPlanePanel.refresh();
    });
  }

  /** 参考图面板刷新（套用场景文件 / 3D 里点选平面后调用） */
  function syncRefPlaneUI() {
    refPlanePanel?.refresh?.();
  }

  // ── 场地资产（全景产物 → 闸门 → 点云装填，见 core/locationStage.js + core/panoramaKit.js）──
  /* 面板自带按钮接线（开/收 + 刷新），这里只负责「有没有接线」：
     状态层由 main.js 建（它要拿标定记录写场景文件），UI 只读它的 info() */
  const locationImport = getLocationImport ? getLocationImport() : null;
  const locationPanel =
    locationHost && locationImport
      ? mountLocationPanel({
          root: locationHost,
          btn: btnLocation,
          loc: locationImport,
          toast: (msg) => toast.show(msg),
        })
      : null;

  if (btnLocation && !locationPanel) {
    btnLocation.addEventListener('click', () => toast.show('场地资产未接线（场地装填层没建起来）'));
  }

  /** 场地面板刷新（套用场景文件后调用：标定记录登记完要把面板读数对上） */
  function syncLocationUI() {
    locationPanel?.refresh?.();
  }

  // ── 全景框选 → 机位（全景标定 P0-2：几何全在 core/panoMath.js，面板只出数字与写机位）──
  /* 底图三来源接的都是现成层：本地文件（面板自带文件框）/ 场地资产产物的 image.jpg / HDRI 背景显示轨像素。
     写机位直接动 three 相机 + orbit 目标 —— 场景文件导出的就是这份现机位（main.js 的 getView）。 */
  const panoCropPanel = panoCropHost
    ? createPanoCropPanel({
        root: panoCropHost,
        btn: btnPanoCrop,
        getCamera: () => camera,
        getOrbit: () => orbit,
        getHdriBg: () => (getHdriBg ? getHdriBg() : null),
        getLocationImport: () => (getLocationImport ? getLocationImport() : null),
        onViewportPick: (on) => {
          if (!onViewportPick) throw new Error('视口框选未接线（main.js 没传 onViewportPick）');
          return onViewportPick(on);
        },
        toast: (msg) => toast.show(msg),
      })
    : null;

  /** 全景框选面板刷新（场地标定变化后同步朝向；套用场景文件后重读现机位） */
  function syncPanoCropUI() {
    panoCropPanel?.syncFromCalibration?.();
    panoCropPanel?.refresh?.();
  }

  if (btnPanoCrop && !panoCropPanel) {
    btnPanoCrop.addEventListener('click', () => toast.show('全景框选面板不可用（页面里没有 #panoCropPanel 容器）'));
  }


  // ── 照片 → 素体（网页导入：本机产物 + localStorage 登记簿，内置条目权威）──
  const bodyImport = bodyHost
    ? createBodyImport({
        toast: (msg) => toast.show(msg),
        reserved: bodyReserved,
        /* 登记成功 = 运行时注册表 + 素体下拉一起跟上（少一步「刷新页面才能选」） */
        onRegistered: (cfg) => {
          onBodyRegistered?.(cfg);
          refreshModelSelect();
        },
      })
    : null;
  const bodyPanel = bodyImport
    ? mountBodyImportPanel({
        root: bodyHost,
        btn: btnBody,
        imp: bodyImport,
        toast: (msg) => toast.show(msg),
        reserved: bodyReserved,
        listKeys: () => (listBodyKeys ? listBodyKeys() : []),
      })
    : null;

  /** 素体面板刷新（导入 / 删除登记 / 注册表变化后调用） */
  function syncBodyUI() {
    bodyPanel?.refresh?.();
  }

  // ── 身材形变（P1：滑杆 → 绑定姿态网格形变 + 实时 cm 读数；参数与读数都跟着活动实例走）──
  const bodyShapePanel = bodyShapeHost
    ? mountBodyShapePanel({
        root: bodyShapeHost,
        btn: btnBodyShape,
        getRuntime: () => (getMorphRuntime ? getMorphRuntime() : null),
        onApply: (morph) =>
          onApplyMorph
            ? onApplyMorph(morph)
            : { ok: false, error: '形变未接线（onApplyMorph 缺）', metrics: null, notes: [] },
        toast: (msg) => toast.show(msg),
      })
    : null;

  /** 身材面板刷新（切角色 / 切素体 / 形变落定后调用） */
  function syncBodyShapeUI() {
    bodyShapePanel?.refresh?.();
  }

  /* ── 手部手势（指骨 + 掌向：手势表在 src/pose/handPoses.js，落骨在 controller.applyHandPose）── */
  const handPanel = handHost
    ? mountHandPanel({
        root: handHost,
        btn: btnHand,
        getController: () => c(),
        toast: (msg) => toast.show(msg),
      })
    : null;

  /** 手势面板刷新（切角色 / 切素体 / 外部套完手势后调用：滑杆要跟上骨头实际角度） */
  function syncHandUI() {
    handPanel?.refresh?.();
  }

  /* ── 右上角同一格的面板互斥（物体 / 身材 / 导入道具）──
     它们都停在右边缘同一格（right: 16px，宽 304~320）：同时打开就是叠在一起互相挡。
     参考图（右 348）与导入素体（右 664）有各自的格子、不会压到它们，所以**不参与**互斥 ——
     「参考图 + 身材」这类组合照旧可以并排看。
     用 MutationObserver 盯 .open，而不是去改各处的 toggle 逻辑：面板自己也会程序化打开
     （导入素体 / 导入道具成功后自动展开），只有盯 class 才不漏。 */
  const SHAPE_SLOT_PANELS = [
    { host: propHost, btn: btnProps, closedLabel: '物体' },
    { host: bodyShapeHost, btn: btnBodyShape, closedLabel: '身材' },
    { host: handHost, btn: btnHand, closedLabel: '手部' },
    { host: propImportHost, btn: btnPropImport, closedLabel: '导入道具' },
    { host: locationHost, btn: btnLocation, closedLabel: '场地资产' },
    { host: panoCropHost, btn: btnPanoCrop, closedLabel: '全景框选' },
  ].filter((p) => p.host);


  if (SHAPE_SLOT_PANELS.length > 1) {
    const observer = new MutationObserver((records) => {
      for (const rec of records) {
        const host = rec.target;
        if (!host.classList.contains('open')) continue;
        for (const other of SHAPE_SLOT_PANELS) {
          if (other.host === host || !other.host.classList.contains('open')) continue;
          other.host.classList.remove('open');
          if (other.btn) other.btn.textContent = other.closedLabel;
        }
      }
    });
    for (const p of SHAPE_SLOT_PANELS) {
      observer.observe(p.host, { attributes: true, attributeFilter: ['class'] });
    }
  }



  const library = libPanel
    ? createLibraryPanel({
        root: libPanel,
        toast: (msg) => toast.show(msg),
        /* 打开：面板不出声（reportApply:false），由这里按格式出详细 toast。
           库里只有场景文件 → 一律走打开整场（覆盖当前场景：素体裁齐 + 道具先清后加）。 */
        reportApply: false,
        onApply: async (file) => {
          if (!onApplySceneFile) {
            toast.show('打开场景未接线（页面版本过旧）');
            return null;
          }
          const res = await reportSceneImport(await onApplySceneFile(file));
          /* 挑姿势是一串连续动作：开完一张要马上接着看下一张对比。面板不关（用户原话「打开之后
             会关闭，很不方便」）—— 这里显式钉住 open，任何重挂 / 重绘路径都别想把它关掉 */
          libPanel?.classList.add('open');
          btnLib.textContent = '收起姿势库';
          return res;
        },
        /* 存入库：1 个文件 = 1 张卡片 = 1 张照片（含人物 / 物体 / 机位）。
           元数据由面板传入（名称 / 分类 / 标签 / 备注）—— 不传的话库里场景卡会全部叫「未命名场景」。 */
        currentSceneFile: (metaIn = {}) => {
          if (!onExportSceneFile) return null;
          try {
            return onExportSceneFile({
              meta: {
                label: metaIn.label || '未命名场景',
                categories: Array.isArray(metaIn.categories)
                  ? metaIn.categories
                  : String(metaIn.categories ?? '')
                      .split(/[,，]/)
                      .map((s) => s.trim())
                      .filter(Boolean),
                tags: Array.isArray(metaIn.tags) ? metaIn.tags : [],
                notes: metaIn.notes ?? '',
                source: poseSourceMeta(metaIn.id),
              },
            });
          } catch {
            return null;
          }
        },
        currentPreviews: () => (onExportPoseImages ? onExportPoseImages({ view: 'front34', size: 256 }) : null),
        /* 存入库时的来源元数据 + 附带文件：照片估点的姿态写 photo3d，并把参考图落进 pose-lib/inbox/photos/ */
        currentSource: (id) => poseSourceMeta(id),
        currentFiles: (id) => photo3d.photoFiles(id),
      })
    : null;

  // ── 动画播放器面板 ──
  const animPanelHost = document.getElementById('animPanel');
  const animation = animPanelHost
    ? createAnimationPanel({
        root: animPanelHost,
        toast: (msg) => toast.show(msg),
        getCharacter: () => getCharacter?.(),
        onSwitchCharacter: onSwitchCharacter,
        /* 素体下拉与主控件同源（注册表口径），标准基座排在前 */
        getOptions: () => charList(),
        onImportToTimeline: (animData) => {
          if (typeof window !== 'undefined' && window.__poseDebug?.importAnimationToTimeline) {
            window.__poseDebug.importAnimationToTimeline(animData);
          }
        },
      })
    : null;

  // ── 视频上传动画面板 ──
  const btnVideo = $('btnVideo');
  const videoPanelHost = document.getElementById('videoPanel');
  const video = videoPanelHost
    ? createVideoPanel({
        root: videoPanelHost,
        toast: (msg) => toast.show(msg),
        getCharacter: () => getCharacter(),
        onImportToTimeline: (animData) => {
          if (typeof window !== 'undefined' && window.__poseDebug?.importAnimationToTimeline) {
            return window.__poseDebug.importAnimationToTimeline(animData);
          }
          toast.show('时间轴导入接口未就绪');
          return { ok: false, error: '接口未就绪' };
        },
        getOptions: () => charList(),
      })
    : null;

  if (btnVideo && video) {
    btnVideo.addEventListener('click', () => {
      if (videoPanelHost.style.display === 'none' || videoPanelHost.style.display === '') {
        videoPanelHost.style.display = 'block';
        video.show();
      } else {
        videoPanelHost.style.display = 'none';
      }
    });
  }

  if (btnAnim) {
    btnAnim.addEventListener('click', () => {
      if (!animPanelHost) {
        toast.show('动画面板不可用');
        return;
      }
      const open = animPanelHost.classList.toggle('open');
      btnAnim.textContent = open ? '收起动画' : '动画';
      if (open) animation?.refresh?.();
    });
  }

  if (btnLib) {
    btnLib.addEventListener('click', () => {
      if (!libPanel) {
        toast.show('姿势库面板不可用（构建产物中不挂载 pose-lib）');
        return;
      }
      const open = libPanel.classList.toggle('open');
      btnLib.textContent = open ? '收起姿势库' : '姿势库';
      if (open) library?.refresh?.();
    });
  }


  // ── 黑色轮廓开关（inverted hull 轮廓壳）──
  // 默认关（main.js 的 outlineVisible 同步：新装载角色沿用该状态）；有回调时全场一起开关
  let outlineOn = false;
  btnOutline.textContent = `轮廓：${outlineOn ? '开' : '关'}`;
  btnOutline.addEventListener('click', () => {
    outlineOn = !outlineOn;
    if (onOutlineChange) {
      onOutlineChange(outlineOn);
    } else {
      const outlines = getCharacter?.()?.outlines ?? [];
      if (!outlines.length) {
        outlineOn = !outlineOn;
        toast.show('程序化骨架无轮廓壳');
        return;
      }
      outlines.forEach((o) => (o.visible = outlineOn));
    }
    btnOutline.textContent = `轮廓：${outlineOn ? '开' : '关'}`;
    toast.show(outlineOn ? '显示黑色轮廓' : '隐藏黑色轮廓');
  });

  // ── 渲染外观切换（摄影棚 / 暗色）──
  btnLook.addEventListener('click', () => onSwitchLook?.());

  // ── 素人显隐（全景模式「只看全景」：人物整体隐去，物体 / 参考图 / 动画数据不动）──
  const btnSubjects = $('btnSubjects');
  let subjectsOn = true;
  /** 按钮文案 = main 的真值（载入全景会自动关人物，按钮不许自己记一套状态） */
  function syncSubjectsUI(on = null) {
    subjectsOn = on === null ? (getSubjectsVisible ? !!getSubjectsVisible() : subjectsOn) : !!on;
    if (btnSubjects) btnSubjects.textContent = `人物${subjectsOn ? '显' : '隐'}`;
  }
  btnSubjects?.addEventListener('click', () => {
    subjectsOn = !subjectsOn;
    onSubjectsVisible?.(subjectsOn);
    btnSubjects.textContent = `人物${subjectsOn ? '显' : '隐'}`;
    toast.show(
      subjectsOn
        ? '素人已恢复显示'
        : '素人已隐藏：只看背景与物体；要摆姿势先点回「人物显」',
    );
  });
  syncSubjectsUI();

  // ── 动画时间轴面板收起 / 展开（index.html 默认 display:none，用时点开）──
  const btnTimeline = $('btnTimeline');
  const timelinePanelHost = $('timelinePanel');
  btnTimeline?.addEventListener('click', () => {
    const willOpen = timelinePanelHost?.style.display === 'none';
    /* 开 = 清掉 inline（回 CSS 的 display:flex —— 塞 block 会砸掉面板内部栅格布局） */
    if (timelinePanelHost) timelinePanelHost.style.display = willOpen ? '' : 'none';
    btnTimeline.textContent = willOpen ? '收起时间轴' : '时间轴';
  });

  // ── HDRI 全景背景（.exr / .hdr 环境贴图当素人的周围环境，见 core/hdriBackground.js）──
  const btnHdri = $('btnHdri');
  const btnBgMode = $('btnBgMode');
  const fileInputHdri = $('fileInputHdri');
  const hdriFovSel = $('hdriFovSel');

  /* 全景视角下拉：档位清单取 core 常量（HDRI_VIEW_FOVS），UI 不复制第二份密度账。
     选的是「全景档偏好」：只在背景=全景时作用在相机 fov 上，切回纯色由 hdriBackground 装回进档前那档 */
  if (hdriFovSel) {
    hdriFovSel.innerHTML = '';
    for (const deg of HDRI_VIEW_FOVS) {
      const opt = document.createElement('option');
      opt.value = String(deg);
      opt.textContent = `全景视角 ${deg}°`;
      if (deg === HDRI_VIEW_FOV_DEFAULT) opt.selected = true;
      hdriFovSel.appendChild(opt);
    }
    hdriFovSel.addEventListener('change', () => {
      const hdri = getHdriBg?.();
      if (!hdri) return toast.show('HDRI 背景未接线');
      const deg = hdri.setViewFov(Number(hdriFovSel.value));
      if (deg == null) return toast.show('视角未接线（相机不可用）');
      toast.show(
        hdri.mode === 'hdri'
          ? `全景视角 ${deg}°：屏幕每度像素 = 窗口高 ÷ 视角，源图每度只有 11.4 个纹素 → 90° 起是缩小采样，背景真锐（素人会显小）`
          : `已记下全景视角偏好 ${deg}°：切到「背景：全景」时生效`,
      );
    });
  }

  /** 按钮文案与运行层同步：没载入贴图时「背景：全景/纯色」开关与视角下拉都不出现 */
  function refreshHdriUI() {
    const hdri = getHdriBg ? getHdriBg() : null;
    if (btnBgMode) {
      btnBgMode.style.display = hdri?.loaded ? '' : 'none';
      if (hdri?.loaded) btnBgMode.textContent = hdri.mode === 'hdri' ? '背景：全景' : '背景：纯色';
    }
    if (hdriFovSel) {
      hdriFovSel.style.display = hdri?.loaded ? '' : 'none';
      if (hdri?.loaded) hdriFovSel.value = String(hdri.viewFov ?? HDRI_VIEW_FOV_DEFAULT);
    }
  }

  btnHdri?.addEventListener('click', () => {
    if (!getHdriBg?.()) return toast.show('HDRI 背景未接线');
    fileInputHdri?.click();
  });

  fileInputHdri?.addEventListener('change', async () => {
    const f = fileInputHdri.files?.[0];
    fileInputHdri.value = ''; // 允许同一个文件连选两次
    if (!f) return;
    const hdri = getHdriBg?.();
    if (!hdri) return toast.show('HDRI 背景未接线');
    toast.show(`正在解码「${f.name}」…`);
    try {
      const r = await hdri.loadFromFile(f);
      const d = r.display;
      toast.show(
        `已载入全景背景「${r.label}」（${r.width}×${r.height}，照明原图显存约 ${(r.width * r.height * 6) / 1048576 | 0}MB）：` +
          (d
            ? `背景走显示轨（自动曝光 ${d.exposure.toFixed(2)}× + Poly Haven 官方 Tonemapped 曲线，${d.ms}ms）；`
            : '背景退回原图直出（显示轨构建失败）；') +
          `人物已默认关掉（素体是灰模、与照片级背景不搭；要带人拍点「人物显」）；` +
          `雾/网格已隐去，地面变成透明影子承接板（只显脚下软影，全景透视）；` +
          `拖绿箭头往下可把素人落到全景地板；背景要真锐把「全景视角」拉到 90° 以上，「背景：全景/纯色」一键切回（切回纯色人物自动开回来）`,
      );
    } catch (err) {
      toast.show(`HDRI 载入失败：${err.message}`);
    }
    refreshHdriUI();
  });

  btnBgMode?.addEventListener('click', () => {
    const hdri = getHdriBg?.();
    if (!hdri?.loaded) return toast.show('先载入一张 .exr / .hdr 全景图');
    const mode = hdri.toggle();
    refreshHdriUI();
    toast.show(
      mode === 'hdri'
        ? `全景背景「${hdri.label}」（地面=透明影子承接板 / 网格隐去 / 人物已默认关，要带人拍点「人物显」；往下拖绿箭头落到全景地板）`
        : '已切回纯色背景（外观色）：雾 / 实心地面 / 网格恢复 / 人物自动开回来，走位地板回棚地；HDRI 贴图留着，再点切回',
    );
  });

  refreshHdriUI();

  // ── 姿态参考图导出：骨架 / 剪影 / 深度 / 法线 / 线稿 / 着色（同一台导出相机，互相对齐）──
  const btnPoseImg = $('btnPoseImg');
  const exportViewSel = $('exportViewSel');
  const exportFmtSel = $('exportFmtSel');
  const exportSizeSel = $('exportSizeSel');
  /** 「全部」的展开顺序：直接取导出模块的清单，UI 不复制第二份格式表 */
  const ALL_FORMAT_KEYS = EXPORT_FORMATS.map((f) => f.key);

  btnPoseImg.addEventListener('click', () => {
    if (!onExportPoseImages) {
      toast.show('导出未接线');
      return;
    }
    const view = exportViewSel?.value || 'front';
    const size = Number(exportSizeSel?.value) || 512;
    const fmt = exportFmtSel?.value || 'all';
    const keys = fmt === 'all' ? ALL_FORMAT_KEYS : [fmt];
    let imgs = null;
    try {
      imgs = onExportPoseImages({ view, size });
    } catch (err) {
      toast.show('参考图导出失败：' + err.message);
      return;
    }
    if (!imgs) {
      toast.show('控制器未就绪');
      return;
    }
    const who = getCharacter?.()?.cfg?.key || 'pose';
    const done = [];
    const missed = [];
    for (const key of keys) {
      const f = exportFormatOf(key);
      const url = imgs[f.key];
      /* 单个格式缺图不中断整批：逐张下载，缺的那张在 toast 里点名 */
      if (!url) { missed.push(f.label); continue; }
      downloadDataUrl(url, `pose_${who}_${view}_${f.suffix}.png`);
      done.push(f.label);
    }
    toast.show(
      done.length
        ? `已导出 ${done.length} 张（${size}px）：${done.join(' / ')}${missed.length ? ` · 缺：${missed.join(' / ')}` : ''}`
        : '所选格式未导出成功',
    );
  });

  // ── 截图：隐藏所有编辑器辅助物后输出（「下载截图」按钮与 Neo Studio 宿主桥共用这一条）──
  function snapshotCanvas() {
    const cc = c();
    if (!cc) return null;
    // 快照前隐藏编辑器辅助物（关节球 / gizmo），保证输出只有素体本身
    /* three r169+：controls 不再是场景节点，显隐要作用在 helper 上 */
    const tcVis = cc.tcHelper.visible;
    cc.tcHelper.visible = false;
    const handleVis = cc.handleSpheres.map((s) => s.visible);
    cc.setHandlesVisible(false);
    /* 参考图平面是「描图板」不进成品：截图期间整层隐藏（截图完恢复原显隐） */
    const planesApi = getRefPlanes ? getRefPlanes() : null;
    const refVis = planesApi ? planesApi.group.visible : true;
    if (planesApi) planesApi.group.visible = false;
    renderer.render(scene, camera);
    const url = renderer.domElement.toDataURL('image/png');
    // 恢复
    cc.tcHelper.visible = tcVis;
    cc.handleSpheres.forEach((s, i) => (s.visible = handleVis[i]));
    if (planesApi) planesApi.group.visible = refVis;
    return url;
  }

  btnSnapshot.addEventListener('click', () => {
    const url = snapshotCanvas();
    if (!url) return;
    const a = document.createElement('a');
    a.href = url;
    a.download = 'posing-demo.png';
    a.click();
    toast.show('截图已下载');
  });

  // ── 工具栏收起（T / 左下角开关）─────────────────────────────────────────────
  /* 左侧竖栏是 fixed 盖在画布上的：控件一列排下来在矮窗口一路拖到底，而姿势要的恰恰是画布。
     收起只留常用区 #tbPrimary（素体 / 姿势 / 吸附 / 轮廓 / 外观 / 人物 / 预设）—— 高度现量，
     栏窄时常用区里换行装几行随宽度变，写死数字会把常用区切一半。
     状态落 localStorage，重开页面还在。 */
  function firstRowHeight() {
    const primary = toolbar.querySelector('.tb-primary');
    if (primary) return Math.round(primary.getBoundingClientRect().height) + CHROME_PAD;
    /* 回落旧横条口径：第一行 = 与第一个控件同一 offsetTop 的那批孩子 */
    const kids = [...toolbar.children];
    const top = kids[0].offsetTop;
    const bottom = Math.max(...kids.filter((k) => k.offsetTop === top)
      .map((k) => k.offsetTop + k.offsetHeight));
    return bottom - top + 12; // 加上 #toolbar 上下内边距各 6px
  }

  function setChromeCollapsed(collapsed) {
    if (collapsed) toolbar.style.setProperty('--chrome-row', `${firstRowHeight()}px`);
    toolbar.dataset.collapsed = collapsed ? '1' : '0';
    btnChrome.textContent = collapsed ? '面板：收起' : '面板：展开';
    try {
      localStorage.setItem(CHROME_KEY, collapsed ? '1' : '0');
    } catch {
      /* 隐私模式下 localStorage 不可写：只是不持久化，收起照常生效 */
    }
    return collapsed;
  }

  function toggleChrome() {
    const collapsed = toolbar.dataset.collapsed !== '1';
    setChromeCollapsed(collapsed);
    toast.show(collapsed ? '工具栏已收起，只留常用区（T 展开）' : '工具栏已展开');
    return collapsed;
  }

  btnChrome.addEventListener('click', toggleChrome);
  setChromeCollapsed(localStorage.getItem(CHROME_KEY) === '1');

  // ── 快捷键 ──
  window.addEventListener('keydown', (e) => {
    const t = e.target;
    /* 焦点在文本框 / 数值框 / 下拉里时不劫持快捷键：那些控件里打字与复制粘贴都是常规行为
       （在「姿态名」里敲 k 会切到关键帧模式，在道具坐标里敲 x 会切 gizmo 档位） */
    if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.isContentEditable)) return;
    const cc = c();
    if (!cc) return;

    const k = e.key.toLowerCase();
    if ((e.ctrlKey || e.metaKey) && k === 'z') {
      e.preventDefault();
      const ok = e.shiftKey ? cc.redo() : cc.undo();
      toast.show(ok ? (e.shiftKey ? '已重做' : '已撤销') : e.shiftKey ? '没有可重做的操作' : '没有可撤销的操作');
      return;
    }
    /* 复制 / 粘贴选中项：只有真抄进复制板时才吃掉按键，否则浏览器的常规复制照旧 */
    if ((e.ctrlKey || e.metaKey) && k === 'c') {
      if (onCopySelection?.()) e.preventDefault();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && k === 'v') {
      if (!hasClipboard?.()) return;
      e.preventDefault();
      void onPasteSelection?.();
      return;
    }
    if (e.ctrlKey || e.metaKey || e.altKey) return;

    /* D / Delete：删画布上选中的东西（点中的物体优先，没有物体时删当前素体）。
       时间轴的 Delete 先跑，它删掉选中的姿势帧时会吃掉按键，这里就不再动物体。 */
    if (k === 'd' || k === 'delete') {
      if (!e.defaultPrevented && onDeleteSelection?.()) e.preventDefault();
      return;
    }

    if (k === 'k') setPoseMode(!cc.poseMode);
    if (k === 'n') {
      cc.toggleSnap();
      syncSnapUI();
      toast.show(cc.snapEnabled ? `旋转吸附 ${SNAP_DEG}°` : '关闭吸附');
    }
    if (k === 'f') {
      const bone = cc.focusSelected();
      toast.show(bone ? `已聚焦 ${bone.name.replace('mixamorig', '')}` : '先选中一个关节');
    }
    if (k === 'x') {
      const next = cc.toggleSpace();
      toast.show(`gizmo 坐标系：${next === 'local' ? '局部' : '世界'}`);
    }
    if (k === 't') toggleChrome();
    if (e.key === 'Escape' && cc.poseMode) setPoseMode(false);
  });

  // ── 每帧刷新读数浮层 ──
  function updateReadout() {
    const cc = c();
    const info = cc ? cc.getBoneReadout() : null;
    if (!info) {
      readout.style.display = 'none';
      return;
    }
    readout.textContent = info.text;
    readout.style.display = 'block';
    readout.style.left = `${info.x}px`;
    readout.style.top = `${info.y}px`;
  }

  syncModeUI();
  syncSnapUI();

  return {
    updateReadout,
    toast,
    snapshotCanvas,
    syncModeUI,
    syncSnapUI,
    /** 人物按钮文案刷新（main 的 setSubjectsVisible 经 syncModeUI 自动带；也可直连） */
    syncSubjectsUI,
    /** 物体面板刷新（切换素体 / 切换活动角色 / GLB 注册表到货后调用） */
    syncPropUI,
    /** 参考图面板刷新（套用场景文件 / 3D 点选平面后调用） */
    syncRefPlaneUI,
    setModelSelect,
    library,
    /** 物体面板实例（E2E 断言「道具下拉框有几项 / 当前选中项」用） */
    propPanel,
    /** 握姿落骨（物体面板与道具运行时的「换姿势后重握」共用；E2E 也直连这条） */
    applyGripPose,
    /** 导入道具：导入状态层（E2E 断言「探测降级 / 闸门失败原因 / 登记结果」用） */
    propImport,
    /** 导入道具：面板实例（E2E 断言「报告文本 / 授权行 / 按钮可用性」用） */
    propImportPanel,
    /** 导入道具面板刷新（导入成功 / 注册表变化后调用） */
    syncPropImportUI,
    /** 参考图面板实例（E2E 断言「上传后列表里有几张」用） */
    refPlanePanel,
    /** 场地资产：状态层（E2E / 调试断言「闸门结果 / 标定记录 / 深度体检」用） */
    locationImport,
    /** 场地资产：面板实例（E2E 断言「报告文本 / 按钮可用性」用） */
    locationPanel,
    /** 场地面板刷新（套用场景文件后调用） */
    syncLocationUI,

    /** 全景框选 → 机位：面板实例（E2E 断言「拖框读数 / 写机位 / 反查闭合」用） */
    panoCropPanel,
    /** 全景框选面板刷新（场地标定变化 / 套用场景文件后调用） */
    syncPanoCropUI,

    /** 素体面板刷新（网页导入新素体 / 删除登记后调用） */
    syncBodyUI,
    /** 素体下拉重建（注册表变化后调用） */
    refreshModelSelect,
    /** 照片 → 素体：导入状态层（E2E 断言「登记簿条目数 / 探测降级 / 闸门失败原因」用） */
    bodyImport,
    /** 照片 → 素体：面板实例（E2E 断言「面板列表与登记簿同源」用） */
    bodyPanel,
    /** 身材形变面板实例（E2E 断言「滑杆数 = 参数表条数 / 读数随形变变」用） */
    bodyShapePanel,
    /** 身材形变面板刷新（切角色 / 切素体后调用） */
    syncBodyShapeUI,

    /** 手部手势面板实例（E2E 断言「手势按钮数 / 滑杆数 / 落骨结果」用） */
    handPanel,
    /** 手部面板刷新（切角色 / 切素体 / 外部套完手势后调用） */
    syncHandUI,


    /* 参考网格：测试 / 调试要能直接读状态（e2e 断言「GLB 真的进了场景」） */
    meshViewer,
    photo3dMesh,
    /** 动画播放器面板 */
    animation,
    /** 视频上传动画面板 */
    video,
    /** 当前照片 → 3D 引擎：skeleton | capsule | hmr2 */
    get photoEngine() {
      return currentEngine();
    },
    /** 工具栏收起状态（收起 = 只留常用区 #tbPrimary），状态由 setChromeCollapsed 落进 localStorage */
    get chromeCollapsed() {
      return toolbar.dataset.collapsed === '1';
    },
    setChromeCollapsed,
  };
}
