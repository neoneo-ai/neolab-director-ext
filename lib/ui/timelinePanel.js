/**
 * 动画时间轴面板 —— 纯 DOM 组件，不依赖 Three.js。
 *
 * 职责：
 *   · 展示当前角色可用的内置动画列表
 *   · 播放 / 暂停 / 循环 / 跳转进度 / 倍率（主播放头控制）
 *   · 关键帧分布条（只读）：密度直方图 + 关键帧点，一眼看清整段「哪一段在动」。
 *     点一下 = 定位播放头、按住拖 = 逐帧 scrub。逐骨骼轨道（clip.tracks）是数据与回放层，
 *     面板不提供逐骨编辑 —— 骨架在画布上摆（姿势模式点拖关节球），时间轴只管「记在哪一秒」
 *   · 记录姿势：把画布当前姿势记到播放头所在帧。自建动画写整体姿势关键帧（K 帧）；
 *     带逐骨轨道的动画（内置 GLB / 导入）写「覆盖帧」—— K 帧会被轨道逐帧盖回，
 *     所以这类「底片」只能靠覆盖帧改姿势（分流在 main.js 的 recordCanvasPose）
 *   · 帧导航：⏮/⏭ 跳到上/下一帧（K 帧 + 底片关键帧的混合列表，端点外回绕）；
 *     下拉选中姿势帧后可 ✕/Del 删除、改曲线（K 帧曲线 + 默认曲线兜底）
 *   · 时间显示：统一时间码 分:秒:帧（DEFAULT_FPS = 30），拖拽 / 逐帧都吸附到整帧
 *   · 多泳道管理：默认收起成一行「▸ 角色泳道」，>1 条泳道自动展开；
 *     泳道是把动画挂到角色身上的入口（添加 / 删除 / 拖起点），共享主播放头
 *
 * 接口：
 *   createTimelinePanel(container, {
 *     getPlayer: () => ClipPlayer | null,
 *     getClips: () => { id, name, duration }[],
 *     getBoneChannels: () => { bone: string, channels: string[] }[],  // 兼容保留（面板已不逐骨编辑）
 *     getLanes: () => Lane[],
 *     getLaneClips: () => { instId, instName, clips: {id,name,duration}[] }[],
 *     getGlobalTime: () => { time: number, isPlaying: boolean },
 *     onSelectClip: (clipId: string|null) => void,   // 传空值 = 解除动画接管（回到纯摆姿势）
 *     onImport: () => Promise<void>,
 *     onRecordKeyframe: (bone: string, channel: string, time: number) => void,
 *     onAddLane: (opts) => Lane | null,
 *     onRemoveLane: (laneId: string) => void,
 *     onUpdateLane: (laneId: string, updates: Partial<Lane>) => void,
 *     onSeekGlobal: (time: number) => void,
 *     onSetGlobalPlaying: (playing: boolean) => void,
 *     onSetGlobalLoop: (loop: boolean) => void,
 *     onSetGlobalSpeed: (speed: number) => void,
 *     onNewClip: () => { id, name } | null,
 *     onExportClip: (clipId: string | null) => boolean,
 *     onImportClip: (text: string) => { ok, count?, error? },
 *     onRemoveClip: (clipId: string) => boolean,
 *     getClipSpan: (clipId: string|null) => { id, minDuration, contentEnd, duration, tail } | null,
 *     onSetClipDuration: (clipId: string, seconds: number) => { ok, error? },
 *     onTrimClipFloor: (clipId: string) => { ok, trimmed?, error? },
 *     toast: ReturnType<typeof createToast>,
 *   }) => { element, selectClip(clipId), bind(player), tick(), dispose() }
 *
 * 由 main.js 的 render 循环每帧调用 tick() 同步进度条。
 */

import { createToast } from './toast.js';
import { DEFAULT_FPS, DEFAULT_ANIM_DURATION, quantizeToFrame, poseKeyAt } from '../timeline/clip.js';
import { quatDelta } from '../timeline/quaternion.js';
import {
  DEFAULT_EASING_KEY,
  easingPresets,
  formatEasing,
  normalizeEasing,
  PRESET_KEYS,
} from '../timeline/easing.js';

/**
 * 曲线指纹（分布条重建签名用）：同曲线 → 同指纹；改曲线 → 签名变、分布条重绘。
 * 自定义曲线取四控制点的加权和（足够区分人眼可辨的曲线差异，且不需要哈希库）。
 */
function hashEasing(easing) {
  const e = normalizeEasing(easing);
  if (!e) return 0;
  if (e.key === 'custom') return Math.round(e.curve[0] * 1e6 + e.curve[1] * 1e4 + e.curve[2] * 1e2 + e.curve[3] * 1e1);
  const i = PRESET_KEYS.indexOf(e.key);
  return (i + 1) * 7919;
}

export function createTimelinePanel(container, opts = {}) {
  const {
    getPlayer = () => null,
    getClips = () => [],
    getBoneChannels = () => [],
    getSelectedBone = () => null,
    getLanes = () => [],
    getLaneClips = () => [],
    getGlobalTime = () => ({ time: 0, isPlaying: false }),
    onSelectClip = () => {},
    onImport = () => Promise.resolve(),
    onRecordKeyframe = () => {},
    onAddLane = () => null,
    onRemoveLane = () => {},
    onUpdateLane = () => {},
    onSeekGlobal = () => {},
    onSetGlobalPlaying = () => {},
    onSetGlobalLoop = () => {},
    onSetGlobalSpeed = () => {},
    onNewClip = () => null,
    onExportClip = () => false,
    onImportClip = () => ({ ok: false, error: '未接线' }),
    onRemoveClip = () => false,
    onRecordPose = () => false,
    onRecordPoseKey = () => false,
    onRemovePoseKey = () => false,
    onSetPoseKeyEasing = () => false,
    getTimelineEase = () => DEFAULT_EASING_KEY,
    onSetTimelineEase = () => {},
    onToggleAutoKey = () => true,
    getAutoKey = () => true,
    getPresetList = () => [],
    onPresetKeyframe = () => false,
    getClipSpan = () => null,
    onSetClipDuration = () => ({ ok: false, error: '底板接口未接线' }),
    onTrimClipFloor = () => ({ ok: false, error: '底板接口未接线' }),
    toast,
  } = opts;

  /* 容器允许传 DOM 元素，或传 ID 字符串 */
  const host = typeof container === 'string' ? document.getElementById(container) : container;
  if (!host) throw new Error('timelinePanel: 找不到容器元素');

  const panel = document.createElement('div');
  panel.id = 'timelinePanelUI';
  panel.className = 'timeline-panel';
  panel.innerHTML = `
    <div class="tl-body">
      <div class="tl-row tl-row-clip">
        <select id="tlClipSel" title="选择内置动画（选一条 = 动画接管这副骨架；选「无动画」= 解除接管）"></select>
        <button id="tlBtnImport" class="tl-btn">刷新动画</button>
        <span id="tlAnimStatus" class="tl-anim-status" title="动画与姿势的接管关系"></span>
      </div>
      <div class="tl-row tl-row-clip-ops">
        <button id="tlBtnNewClip" class="tl-btn primary" title="新建一条空白自定义动画（自带 5 秒底板：拖刻度尺到想要的时间，再逐帧记录关键帧）">＋ 新建动画</button>
        <button id="tlBtnExportClip" class="tl-btn" title="导出当前动画为 .clip.json 文件">导出</button>
        <button id="tlBtnImportClip" class="tl-btn" title="从 .clip.json / 时间轴文档导入动画">导入</button>
        <button id="tlBtnDelClip" class="tl-btn" title="删除当前动画（内置的可删可刷新恢复）">删除</button>
        <input type="file" id="tlClipFile" accept=".json,application/json" hidden />
      </div>

      <!-- 主播放控制：所有泳道共享同一条时间轴（拖动 = 先暂停再定位） -->
      <div class="tl-row tl-row-play">
        <button id="tlBtnGlobalPlay" class="tl-btn primary">▶ 播放</button>
        <button id="tlBtnGlobalLoop" class="tl-btn">↻ 循环：关</button>
        <input type="range" id="tlSeekGlobal" min="0" max="100" step="0.0333333333" value="0" />
        <span id="tlTimeGlobal" class="tl-time" title="时间码 分:秒:帧（30fps）">0:00:00 / 0:00:00</span>
        <select id="tlSpeedGlobal" title="播放倍率">
          <option value="0.25">0.25×</option>
          <option value="0.5">0.5×</option>
          <option value="1" selected>1×</option>
          <option value="1.5">1.5×</option>
          <option value="2">2×</option>
        </select>
      </div>

      <!-- 帧导航：⏮/⏭ 在「K 帧 + 底片关键帧」混合列表里跳转（只读导航）＋选中姿势帧的曲线 -->
      <div class="tl-row tl-row-kfnav">
        <button id="tlBtnKfPrev" class="tl-btn" title="跳到上一帧（K 帧 + 底片关键帧混合列表；Alt+←；到不了就回绕到最后一帧）">⏮ 上帧</button>
        <button id="tlBtnKfNext" class="tl-btn" title="跳到下一帧（Alt+→；到不了就回绕到第一帧）">下帧 ⏭</button>
        <select id="tlKfEaseSel" class="tl-ease-sel" title="选中姿势帧的进入曲线：该帧 → 下一帧怎么过渡（没指定时跟随「默认曲线」）" disabled></select>
        <span id="tlKfSelLabel" class="tl-kf-sel">未选中姿势帧</span>
      </div>

      <!-- 默认曲线 + 整体姿势关键帧（K 帧）：曲线兜底与「一次记整副骨架」 -->
      <div class="tl-row tl-row-ease">
        <label class="tl-ease-pick" title="默认曲线（曲线兜底）：新记录的关键帧没显式指定曲线时跟随它；导出文件里也会带上">
          默认曲线<select id="tlEaseSel" class="tl-ease-sel"></select>
        </label>
        <button id="tlBtnPoseKey" class="tl-btn" title="把整副骨架此刻的局部变换记成一个整体姿势关键帧（K 帧）。它与逐骨骼轨道共用播放头：轨道覆盖 K 帧，没有轨道的骨骼跟着 K 帧走（＝在动画上单独摆一只手）">◉ 姿势帧（全身）</button>
        <select id="tlPoseKeySel" class="tl-ease-sel" title="整体姿势关键帧：选一个就跳过去（暂停）。与逐骨骼关键帧互不覆盖" disabled></select>
        <button id="tlBtnPoseKeyDel" class="tl-btn" title="删除当前选中的整体姿势关键帧">✕ 删姿势帧</button>
        <span id="tlPoseKeyLabel" class="tl-kf-sel"></span>
      </div>

      <!-- 底板时长：新建动画自带 5 秒底板，刻度尺一上来就能拖到任意整帧 -->
      <div class="tl-row tl-row-floor">
        <label class="tl-ease-pick" title="底板时长 = 这条动画可编辑 / 可播放区间的下限（决定时间轴能拖多远）。记录关键帧只会把它顶长，缩它要点右边「裁到内容」">
          底板(秒)<input type="number" id="tlClipFloor" class="tl-floor-input" min="0" step="0.033333" placeholder="5" />
        </label>
        <button id="tlBtnFloorTrim" class="tl-btn" title="把底板裁到内容末尾：尾段没有关键帧、姿势保持不动的静默段消掉（循环播放时循环也随之变短）">✂ 裁到内容</button>
        <span id="tlFloorLabel" class="tl-floor-label"></span>
      </div>

      <!-- 泳道区：默认收起成一行摘要（骨架在画布上摆，泳道只管「挂哪条动画、从哪秒开始」） -->
      <div class="tl-section">
        <div class="tl-row tl-row-collapse">
          <button id="tlBtnToggleLanes" class="tl-btn tl-btn-tracks" title="展开逐条泳道（角色 / 动画 / 起点 / 删除）。多条泳道（多角色）时自动展开">▸ 角色泳道</button>
          <span id="tlLanesSummary" class="tl-lane-summary"></span>
        </div>
        <div class="tl-row tl-row-lane-add">
          <select id="tlLaneInstSel" title="选择角色"></select>
          <select id="tlLaneClipSel" title="选择动画"></select>
          <input type="number" id="tlLaneStart" placeholder="开始(秒)" step="0.01" />
          <input type="number" id="tlLaneSpeed" placeholder="倍率" step="0.01" value="1" />
          <select id="tlLaneLoop" title="循环">
            <option value="1">循环：开</option>
            <option value="0">循环：关</option>
          </select>
          <button id="tlBtnAddLane" class="tl-btn primary">+ 添加泳道</button>
        </div>
        <!-- 共享刻度时间轴：刻度尺 / 分布条 / 泳道行 用同一套尺度（同起点、同总长） -->
        <div class="tl-timeline">
          <div class="tl-row tl-ruler" id="tlRuler" title="点击 / 按住左右拖 = 定位播放头（自动暂停）">
            <div class="tl-gutter" id="tlRulerLabel">时间</div>
            <div class="tl-cols tl-ruler-cols" id="tlRulerCols">
              <div class="tl-ruler-hover"><span class="tl-ruler-hover-tag"></span></div>
              <div class="tl-ruler-handle" title="按住左右拖 = 逐帧定位播放头"></div>
              <div class="tl-playhead-mark"></div>
              <div class="tl-end-handle" title="按住左右拖 = 改底板时长（整帧吸附）。底板决定时间轴能拖多远"></div>
            </div>
            <span class="tl-ops-spacer"></span>
          </div>
          <div class="tl-row tl-row-dist" title="关键帧分布（只读）：点击 / 按住左右拖 = 定位播放头">
            <div class="tl-gutter" id="tlDistLabel">分布</div>
            <div class="tl-cols tl-dist" id="tlDist"></div>
            <span class="tl-ops-spacer"></span>
          </div>
          <div class="tl-lanes" id="tlLanes"></div>
        </div>
        <div class="tl-hint">
          ◇ 分布条＝只读导航：点一下定位 / 按住左右拖＝逐帧 scrub · 紫＝旋转 蓝＝位移 金＝姿势帧（K）<br />
          ◇ ←/→＝逐帧步进（Shift＝10 帧）· Alt+←/→＝上/下一帧 · Space＝播放/暂停<br />
          ◇ 刻度尺＝点一下定位 / 按住左右拖＝逐帧 scrub（自动暂停）· 点泳道与分布条空白同理<br />
          ◇ 刻度尺右端把手＝拖底板时长（决定能拖多远）· 新建动画自带 5 秒底板 · 尾段静默点「✂ 裁到内容」<br />
          ◇ 摆骨架在画布上（按 K 进姿势模式点拖关节球）；时间轴只管「记在哪一秒」
        </div>
      </div>

      <div class="tl-row tl-record-row">
        <button id="tlBtnRecordPose" class="tl-btn primary" title="把画布当前的整副骨架姿势记到播放头所在那一帧（先拖刻度尺 / 进度条定位到目标帧）。自建动画写整体姿势关键帧（K 帧）；带逐骨轨道的动画（内置 GLB / 导入）写覆盖帧——K 帧在这类动画上会被轨道逐帧盖回。">⏺ 记录姿势（全身）</button>
        <button id="tlBtnAutoKey" class="tl-btn" title="开启后：姿势模式里拖完姿势松手，自动全身记录到当前帧">⚡ AutoKey：开</button>
      </div>
      <div class="tl-row tl-preset-row">
        <select id="tlPresetSel" title="姿势预设"></select>
        <label class="tl-step">步长<input type="number" id="tlPresetStep" value="0.5" min="0.05" step="0.05" title="记录后播放头前进的秒数" /></label>
        <button id="tlBtnPresetKf" class="tl-btn primary" title="套用姿势 → 记录到当前帧 → 播放头前进。连点几个姿势就是一条动画">🎬 套姿势并记录</button>
      </div>
    </div>
  `;
  host.appendChild(panel);

  const $clipSel = panel.querySelector('#tlClipSel');
  const $animStatus = panel.querySelector('#tlAnimStatus');
  const $btnImport = panel.querySelector('#tlBtnImport');
  const $btnGlobalPlay = panel.querySelector('#tlBtnGlobalPlay');
  const $btnGlobalLoop = panel.querySelector('#tlBtnGlobalLoop');
  const $seekGlobal = panel.querySelector('#tlSeekGlobal');
  const $timeGlobal = panel.querySelector('#tlTimeGlobal');
  const $speedGlobal = panel.querySelector('#tlSpeedGlobal');
  const $laneInstSel = panel.querySelector('#tlLaneInstSel');
  const $laneClipSel = panel.querySelector('#tlLaneClipSel');
  const $laneStart = panel.querySelector('#tlLaneStart');
  const $laneSpeed = panel.querySelector('#tlLaneSpeed');
  const $laneLoop = panel.querySelector('#tlLaneLoop');
  const $btnAddLane = panel.querySelector('#tlBtnAddLane');
  const $lanes = panel.querySelector('#tlLanes');
  const $rowLaneAdd = panel.querySelector('.tl-row-lane-add');
  const $btnToggleLanes = panel.querySelector('#tlBtnToggleLanes');
  const $lanesSummary = panel.querySelector('#tlLanesSummary');
  const $dist = panel.querySelector('#tlDist');
  const $btnNewClip = panel.querySelector('#tlBtnNewClip');
  const $btnExportClip = panel.querySelector('#tlBtnExportClip');
  const $btnImportClip = panel.querySelector('#tlBtnImportClip');
  const $btnDelClip = panel.querySelector('#tlBtnDelClip');
  const $clipFile = panel.querySelector('#tlClipFile');
  const $btnRecordPose = panel.querySelector('#tlBtnRecordPose');
  const $btnAutoKey = panel.querySelector('#tlBtnAutoKey');
  const $presetSel = panel.querySelector('#tlPresetSel');
  const $presetStep = panel.querySelector('#tlPresetStep');
  const $btnPresetKf = panel.querySelector('#tlBtnPresetKf');
  const $ruler = panel.querySelector('#tlRuler');
  const $rulerCols = panel.querySelector('#tlRulerCols');
  const $clipFloor = panel.querySelector('#tlClipFloor');
  const $btnFloorTrim = panel.querySelector('#tlBtnFloorTrim');
  const $floorLabel = panel.querySelector('#tlFloorLabel');
  const $endHandle = panel.querySelector('#tlRuler .tl-end-handle');
  const $rulerHover = panel.querySelector('#tlRuler .tl-ruler-hover');
  const $rulerHoverTag = panel.querySelector('#tlRuler .tl-ruler-hover-tag');
  const $rulerHandle = panel.querySelector('#tlRuler .tl-ruler-handle');
  const $btnKfPrev = panel.querySelector('#tlBtnKfPrev');
  const $btnKfNext = panel.querySelector('#tlBtnKfNext');
  const $kfSelLabel = panel.querySelector('#tlKfSelLabel');
  const $kfEaseSel = panel.querySelector('#tlKfEaseSel');
  const $easeSel = panel.querySelector('#tlEaseSel');
  const $btnPoseKey = panel.querySelector('#tlBtnPoseKey');
  const $poseKeySel = panel.querySelector('#tlPoseKeySel');
  const $btnPoseKeyDel = panel.querySelector('#tlBtnPoseKeyDel');
  const $poseKeyLabel = panel.querySelector('#tlPoseKeyLabel');

  let player = null;
  let raf = null;
  let updating = false; /* 进度条拖拽时，不被 tick 覆盖 */

  /* ── 拖拽状态 ── */
  let draggingLaneId = null;   // 正在拖 start 的泳道
  let dragStartX = 0;
  let dragLaneStart = 0;

  /* ── 姿势帧选中态：下拉里选中的 clip.poseKeys 下标（删除与曲线的落点）── */

  /* ── 泳道区展开态（默认收起）──
     一条内置 GLB 动画 = 67 骨 × 位移/旋转 = 134 行逐骨轨道，铺开读图成本极高，
     而逐骨编辑已下线（骨架在画布上摆），时间轴只留「关键帧分布条」做只读导航。
     泳道行同理：单条泳道收起成一行摘要就够读，>1 条（多角色）才有铺开的意义 → 强制展开。
     展开态跟随 localStorage（键名沿用 controls.js 的 poseDemo.* 约定）：
     没存过 = 收起，新会话永远从最简视图开始。 */
  const VIEW_KEY = 'poseDemo.timelineView';
  const loadViewPrefs = () => {
    try {
      const raw = localStorage.getItem(VIEW_KEY);
      const v = raw ? JSON.parse(raw) : null;
      return v && typeof v === 'object' ? v : null;
    } catch { return null; } /* 隐私模式 / 脏数据：退回默认视图，不影响本次使用 */
  };
  const prefs = loadViewPrefs();
  let lanesOpen = prefs?.lanesOpen === true;
  const saveViewPrefs = () => {
    try {
      localStorage.setItem(VIEW_KEY, JSON.stringify({ lanesOpen }));
    } catch { /* 存不了就不持久化，视图本身照常工作 */ }
  };
  let distSig = '';           /* 分布条重建签名：尺度 / 数据 / 泳道区间没变就不重建 DOM */
  let distSelSig = '';        /* 姿势帧选中签名：换选中帧时重建金点高亮 */
  let distEmptyShown = '';    /* 空态文案只切一次，避免每帧重写 */

  /* 泳道色板 */
  const LANE_COLORS = ['#4caf50', '#2196f3', '#9c27b0', '#ff9800', '#f44336', '#795548', '#607d8b', '#e91e63'];

  /** instId（字符串）→ 角色分组 */
  function groupsById(instId) {
    for (const g of getLaneClips()) {
      if (String(g.instId) === String(instId)) return g;
    }
    return null;
  }

  /** 文档总时长 = max(各泳道占用到的末尾) */
  function computeDocDur() {
    const clipsById = new Map();
    for (const g of getLaneClips()) {
      for (const c of g.clips) clipsById.set(c.id, c);
    }
    let max = 0;
    for (const lane of getLanes()) {
      const clip = clipsById.get(lane.clipId);
      if (!clip) continue;
      const d = (clip.duration ?? 0) / Math.abs(lane.speed || 1);
      max = Math.max(max, (lane.start || 0) + d);
    }
    return max;
  }

  /* 泳道「添加行」的角色 / clip 下拉（带签名缓存：内容没变就不重建 DOM，
     否则每帧重建会把用户正在操作的下拉打断） */
  let lanePickerSig = '';
  function refreshLanePickers(force = false) {
    const groups = getLaneClips();
    const sig = groups.map((g) => `${g.instId}:${g.clips.map((c) => c.id).join(',')}`).join('|');
    if (sig === lanePickerSig && !force) return;
    lanePickerSig = sig;

    const curInst = $laneInstSel.value;
    $laneInstSel.innerHTML = '';
    for (const g of groups) {
      const o = document.createElement('option');
      o.value = String(g.instId);
      o.textContent = g.instName;
      $laneInstSel.appendChild(o);
    }
    if (groups.some((g) => String(g.instId) === curInst)) $laneInstSel.value = curInst;
    else if (groups.length > 0) $laneInstSel.value = String(groups[0].instId);

    const inst = groups.find((g) => String(g.instId) === $laneInstSel.value);
    const curClip = $laneClipSel.value;
    $laneClipSel.innerHTML = '';
    for (const c of inst?.clips ?? []) {
      const o = document.createElement('option');
      o.value = c.id;
      o.textContent = `${c.name || c.id} (${(c.duration ?? 0).toFixed(2)}s)`;
      $laneClipSel.appendChild(o);
    }
    if (inst?.clips.some((c) => c.id === curClip)) $laneClipSel.value = curClip;
    else if (inst?.clips?.length > 0) $laneClipSel.value = inst.clips[0].id;
  }

  $laneInstSel.addEventListener('change', () => refreshLanePickers(true));

  /* ── 渲染可选动画列表（空选项 = 解除动画接管） ── */
  let clipsSig = '';
  function refreshClips() {
    const clips = getClips();
    const cur = player?.clip?.id;
    const sig = `${clips.map((c) => c.id).join(',')}|${cur ?? ''}`;
    if (sig === clipsSig) return; /* 内容没变不重建，避免打断用户操作 */
    clipsSig = sig;
    $clipSel.innerHTML = '<option value="">无动画（摆姿势安全）</option>';
    for (const c of clips) {
      const opt = document.createElement('option');
      opt.value = c.id;
      opt.textContent = c.name;
      if (c.id === cur) opt.selected = true;
      $clipSel.appendChild(opt);
    }
  }

  /** 状态行：把「谁在写这副骨架」讲清楚（无动画 / 接管中 / 已静音） */
  function refreshAnimStatus(p) {
    if (!$animStatus) return;
    const clip = p?.clip ?? null;
    const lane = clip ? getLanes().find((l) => l.clipId === clip.id) : null;
    const muted = !!lane?.muted;
    $animStatus.textContent = !clip
      ? '动画：无 · 摆姿势安全'
      : muted
        ? `动画：${clip.name} · 已静音（不写骨骼）`
        : `动画：${clip.name} · 接管骨骼`;
    $animStatus.classList.toggle('is-bound', !!clip && !muted);
    $animStatus.classList.toggle('is-muted', !!clip && muted);
    $animStatus.classList.toggle('is-free', !clip);
    $animStatus.title = !clip
      ? '没有动画在写这副骨架：摆好的姿态、照片估点、预设都会留着。\n要动画就在左边选一条（选一条 = 动画接管骨骼）。'
      : muted
        ? `泳道「${lane?.name ?? ''}」已静音：动画不再写骨骼，摆好的姿态不会被覆盖。\n要动画就点泳道行的「🔊 在播」取消静音。`
        : '这条动画每帧写整副骨架：导入的姿态 / 摆好的姿势会在下一帧被它盖掉。\n临时不让它抢：按 K 进姿势模式。彻底不抢：点该角色泳道的「🔇 已静音」或删除泳道。';
  }

  /* 姿势预设下拉（列表固定，构建一次） */
  let presetsBuilt = false;
  function refreshPresetSel() {
    if (presetsBuilt) return;
    const list = getPresetList();
    if (!list.length) return;
    presetsBuilt = true;
    $presetSel.innerHTML = '';
    let group = null;
    for (const p of list) {
      if (p.group !== group) {
        group = p.group;
        const og = document.createElement('optgroup');
        og.label = group;
        $presetSel.appendChild(og);
      }
      const o = document.createElement('option');
      o.value = p.key;
      o.textContent = p.label;
      $presetSel.lastChild.appendChild(o);
    }
  }

  /* 姿势模式与面板的联动只剩「画布选骨骼 → 高亮」那一侧：
     逐骨骼记录 UI 已下线（骨架在画布上摆，记帧走全身记录），这里不再同步骨骼下拉。 */

  /* ── 统一尺度 · 时间码 · 刻度尺（P0） ── */
  const FRAME = 1 / DEFAULT_FPS;

  /** 秒 → 时间码「分:秒:帧」（30fps），和总长读数一起构成读图基准 */
  function timecode(t) {
    const frames = Math.max(0, Math.round((Number(t) || 0) * DEFAULT_FPS));
    const s = Math.floor(frames / DEFAULT_FPS);
    const f = frames % DEFAULT_FPS;
    return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}:${String(f).padStart(2, '0')}`;
  }

  /**
   * 可视总时长：泳道总长与「当前 clip 换算到全局轴的末尾」取大。
   * 刻度尺 / 泳道行 / 轨道行 / 播放头全部用它 → 三条行刻度天然对齐。
   *
   * clip.duration 含**底板**（minDuration：新建动画默认 5 秒），
   * 底板就是「刻度尺能拖多远」—— 空动画不再只剩 1 帧的可视跨度。
   */
  function viewDuration() {
    const clipDur = getPlayer()?.clip?.duration ?? 0;
    const docDur = computeDocDur();
    /* 没有动画接管时也要留一条空档刻度（= 新建动画的底板长度）：
       刻度尺不该缩成 1 帧，播放头拖得动、新建动画的 5 秒底板也对得上 */
    const emptyFloor = docDur > 0 || clipDur > 0 ? 0 : DEFAULT_ANIM_DURATION;
    return Math.max(docDur, clipDur, emptyFloor, FRAME);
  }

  /** 时间（秒）→ 时间轴列内的百分比位置（所有行共用同一个映射） */
  function pctOf(time, viewDur) {
    return viewDur > 0 ? (time / viewDur) * 100 : 0;
  }

  /** 主播放头（全局）时间 → 当前 clip 局部时间（globalTimeForClip 的逆映射） */
  function clipTimeForGlobal(globalT) {
    const p = getPlayer();
    const clipId = p?.clip?.id;
    const lane = getLanes().find((l) => l.clipId === clipId) || getLanes()[0];
    if (!lane) return Math.max(0, Number(globalT) || 0);
    const speed = Math.abs(lane.speed || 1);
    return Math.max(0, ((Number(globalT) || 0) - (lane.start || 0)) * speed + (lane.offset || 0));
  }

  /** 大刻度步长：让刻度尺最多出现 8 个带数字的大刻度 */
  function rulerStep(viewDur) {
    const steps = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];
    for (const s of steps) if (viewDur / s <= 8) return s;
    return 1800;
  }

  /* 刻度尺只在尺度变化时重建（syncUI 每帧都跑，不能每帧重建 DOM） */
  let rulerSig = '';
  function refreshRuler(viewDur) {
    const step = rulerStep(viewDur);
    const sig = `${step}|${viewDur.toFixed(3)}`;
    if (sig === rulerSig) return;
    rulerSig = sig;

    /* 只清刻度节点：播放头线 / 拖拽把手 / 悬停读数是常驻节点，不能跟着重建 */
    for (const n of Array.from($rulerCols.children)) {
      if (n.classList.contains('tl-tick') || n.classList.contains('tl-tick-label')) n.remove();
    }
    const sub = step / 5;
    const n = Math.floor(viewDur / sub + 1e-9);
    for (let i = 0; i <= n; i++) {
      const t = i * sub;
      const major = Math.abs(t / step - Math.round(t / step)) < 1e-6;
      const tick = document.createElement('div');
      tick.className = 'tl-tick' + (major ? ' major' : '');
      tick.style.left = `${pctOf(t, viewDur)}%`;
      $rulerCols.appendChild(tick);
      if (major) {
        const lab = document.createElement('span');
        lab.className = 'tl-tick-label';
        lab.style.left = `${pctOf(t, viewDur)}%`;
        lab.textContent = step < 1 ? t.toFixed(1) : String(Math.round(t));
        $rulerCols.appendChild(lab);
      }
    }
    const end = document.createElement('span');
    end.className = 'tl-tick-label tl-tick-end';
    end.style.left = '100%';
    end.textContent = timecode(viewDur);
    $rulerCols.appendChild(end);
  }

  /* ── 刻度尺 = 主轴 scrub（P0） ──
     主进度条离画面远，刻度尺就在泳道/轨道正上方：点一下直接到那个时间，
     按住左右拖 = 逐帧 scrub（先暂停，画面停得住），和进度条共用同一条帧网格。 */

  /**
   * 屏幕 x → 定位播放头（吸附整帧）。基准取刻度尺时间列：
   * 刻度尺 / 泳道行 / 轨道行同一映射，点哪一行得到的都是同一个时间。
   */
  function scrubToClientX(clientX, { pause = true } = {}) {
    const rect = $rulerCols.getBoundingClientRect();
    if (!rect.width) return;
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    const t = quantizeToFrame(frac * viewDuration(), DEFAULT_FPS);
    if (pause) onSetGlobalPlaying(false);
    onSeekGlobal(t);
    /* 不在此处 syncUI：面板的 rAF tick 每帧都会同步，拖动时逐次重建整片轨道是浪费 */
  }

  let rulerScrubbing = false;

  /** 悬停预览：拖动前就能读出鼠标所在格的时间码（虚线 + 标签） */
  function setRulerHover(clientX, visible) {
    if (!$rulerHover) return;
    if (!visible) {
      $rulerHover.style.display = 'none';
      return;
    }
    const rect = $rulerCols.getBoundingClientRect();
    if (!rect.width) return;
    const frac = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    $rulerHover.style.display = 'block';
    $rulerHover.style.left = `${frac * 100}%`;
    if ($rulerHoverTag) {
      $rulerHoverTag.textContent = timecode(quantizeToFrame(frac * viewDuration(), DEFAULT_FPS));
    }
  }

  if ($ruler) {
    $ruler.addEventListener('pointerdown', (e) => {
      /* 左侧标签列 / 右侧操作列不算时间位置，点了不 seek */
      if (e.target.closest('.tl-gutter') || e.target.closest('.tl-ops-spacer')) return;
      e.preventDefault();
      rulerScrubbing = true;
      setRulerHover(e.clientX, true);
      scrubToClientX(e.clientX); /* 先暂停再定位 */
      const onMove = (ev) => {
        setRulerHover(ev.clientX, true);
        scrubToClientX(ev.clientX, { pause: false });
      };
      const onUp = (ev) => {
        rulerScrubbing = false;
        setRulerHover(ev?.clientX, false);
        document.removeEventListener('pointermove', onMove);
        document.removeEventListener('pointerup', onUp);
        document.removeEventListener('pointercancel', onUp);
      };
      document.addEventListener('pointermove', onMove);
      document.addEventListener('pointerup', onUp);
      document.addEventListener('pointercancel', onUp);
    });
    $ruler.addEventListener('pointermove', (e) => {
      if (!rulerScrubbing) setRulerHover(e.clientX, true);
    });
    $ruler.addEventListener('pointerleave', () => {
      if (!rulerScrubbing) setRulerHover(null, false);
    });
  }

  /** 当前 clip 所属泳道的颜色：轨道行底色沿用同色系，读图时一眼看出归属 */
  function laneColorOfClip(clipId) {
    const idx = getLanes().findIndex((l) => l.clipId === clipId);
    return idx >= 0 ? LANE_COLORS[idx % LANE_COLORS.length] : '#607d8b';
  }

  /** 关键帧增删改后必做：重算 clip 时长并重绑定（否则刻度尺/播放头按旧时长跑） */
  function rebindClip(p) {
    if (!p?.clip) return;
    p.clip.duration = clipDuration(p.clip);
    p.bind(p.clip);
  }

  /* ── 帧导航 / 姿势帧删除（逐骨关键帧只读：导航可跳，编辑入口已下线） ── */

  /**
   * 整段动画的「帧」列表（⏮/⏭ 导航用）：K 帧时间 + 底片逐骨关键帧时间，去重升序。
   * 底片（内置 GLB / 导入动画）逐帧烘焙，帧很密，导航列表天然覆盖整段。
   */
  function frameTimes(clip) {
    const set = new Set();
    for (const k of clip?.poseKeys ?? []) set.add(Math.round(k.time * 1000) / 1000);
    for (const tr of clip?.tracks ?? []) {
      for (const k of tr.keys ?? []) set.add(Math.round(k.time * 1000) / 1000);
    }
    return [...set].sort((a, b) => a - b);
  }

  /** 删除下拉里选中的整体姿势关键帧（K 帧）—— 逐骨帧不给删，只读 */
  function deleteSelectedPoseKey() {
    const p = getPlayer();
    if (!p?.clip) { toast?.show('未加载动画'); return false; }
    const idx = poseKeySelected();
    if (idx < 0) { toast?.show('先在「◉ 姿势帧（全身）」右边的下拉里选一个姿势帧'); return false; }
    const at = p.clip.poseKeys[idx]?.time ?? 0;
    onRemovePoseKey(idx);
    poseKeySig = ''; /* 下拉选项要重建，别被签名缓存挡住 */
    rebindClip(p);
    syncUI();
    toast?.show(`已删除姿势帧 #${idx} @ ${timecode(at)}`);
    return true;
  }

  /* ══════════════ 曲线（关键帧曲线 + 默认曲线兜底）与整体姿势关键帧（K 帧） ══════════════ */

  /**
   * 往 select 里填一遍预设曲线选项（面板生命周期内不变）。
   *
   * @param {HTMLSelectElement} sel 目标下拉
   * @param {boolean} followDefault true = 顶部加「跟随默认」（写 null，删掉该帧的 easing 字段）
   */
  function fillEaseOptions(sel, followDefault = false) {
    const parts = easingPresets().map((p) => `<option value="${p.key}">${p.label}</option>`);
    if (followDefault) parts.unshift('<option value="">跟随默认</option>');
    sel.innerHTML = parts.join('');
  }

  /**
   * 曲线下拉的落点：只写选中姿势帧（K 帧）的 easing（null = 跟随默认曲线）。
   * 逐骨骼关键帧是底片数据，面板不提供曲线写入入口。
   */
  function setPoseKeyEasing(easing) {
    const p = getPlayer();
    if (!p?.clip) return false;
    const idx = poseKeySelected();
    if (idx < 0) { toast?.show('先在下拉里选一个姿势帧，再选曲线'); return false; }
    onSetPoseKeyEasing(idx, easing ?? null);
    poseKeySig = '';
    syncUI();
    toast?.show(`姿势帧曲线：${easing ? formatEasing(easing) : '跟随默认'}`);
    return true;
  }

  /** K 帧下拉签名：只在内容变化时重建选项（避免用户正在选择时被重置） */
  let poseKeySig = '';

  /** 下拉当前选中的姿势帧下标；clip 变了 / 越界返回 -1 */
  function poseKeySelected() {
    const idx = Number($poseKeySel.value);
    const n = getPlayer()?.clip?.poseKeys?.length ?? 0;
    return Number.isInteger(idx) && idx >= 0 && idx < n ? idx : -1;
  }

  /** 同步「整体姿势关键帧」下拉与计数 */
  function refreshPoseKeys(clip) {
    const keys = clip?.poseKeys ?? [];
    const sig = `${clip?.id}|${keys.map((k) => `${k.time.toFixed(4)}@${formatEasing(k.easing)}`).join(',')}`;
    $poseKeySel.disabled = keys.length === 0;
    $btnPoseKeyDel.disabled = keys.length === 0;
    if (sig === poseKeySig) return;
    poseKeySig = sig;
    $poseKeySel.innerHTML = keys
      .map((k, i) => `<option value="${i}">#${i} @ ${timecode(k.time)} · ${formatEasing(k.easing)}</option>`)
      .join('');
    $poseKeyLabel.textContent = keys.length
      ? `${keys.length} 个姿势帧（K 帧层，逐骨骼轨道覆盖它）`
      : '姿势帧：把此刻整副骨架记进 K 帧层';
  }

  /** 跳到第 n 帧（K 帧 + 底片关键帧混合列表）；够不到时回绕 */
  function jumpKeyframe(dir) {
    const times = frameTimes(getPlayer()?.clip);
    if (!times.length) { toast?.show('当前动画还没有关键帧'); return false; }
    const cur = getGlobalTime().time;
    const eps = FRAME / 2;
    let hit = null;
    if (dir > 0) {
      const i = times.findIndex((t) => globalTimeForClip(t) > cur + eps);
      hit = i >= 0 ? times[i] : times[0];
    } else {
      for (let i = times.length - 1; i >= 0; i--) {
        if (globalTimeForClip(times[i]) < cur - eps) { hit = times[i]; break; }
      }
      /* 命中 0s 关键帧时 hit === 0（falsy）：必须用 null 判，否则「上一帧」永远绕到最后一帧 */
      if (hit === null) hit = times[times.length - 1];
    }
    onSetGlobalPlaying(false);
    onSeekGlobal(quantizeToFrame(globalTimeForClip(hit)));
    syncUI();
    return true;
  }

  /* ── 关键帧分布条（只读导航）：与刻度尺 / 泳道行共用同一条刻度（同起点、同总长） ── */

  const OVERVIEW_DOT_MAX = 700; /* 分布条最多画 700 个点：密集动画只画前 700 个分布 */
  const MM_BUCKETS = 120;       /* 密度直方图桶数 */

  /* ── 分布条重建签名：尺度 / 帧数据 / 曲线 / 泳道区间全入签名，没变就跳过重建（面板每帧 tick） ── */
  function distSignature(cur, viewDur) {
    let kfTotal = 0;
    let sum = 0;
    let ease = 0;
    for (const tr of cur.tracks ?? []) {
      for (const k of tr.keys ?? []) {
        kfTotal++;
        sum += Math.round(k.time * 1e6);
        ease += Math.abs(hashEasing(k.easing));
      }
    }
    for (const k of cur.poseKeys ?? []) {
      kfTotal++;
      sum += Math.round(k.time * 1e6);
      ease += Math.abs(hashEasing(k.easing));
    }
    const lane = getLanes().find((l) => l.clipId === cur.id);
    return [
      cur.id, viewDur.toFixed(3), (lane?.start || 0).toFixed(3), Math.abs(lane?.speed || 1),
      kfTotal, sum, ease,
    ].join('|');
  }

  /**
   * 刷新关键帧分布条（只读）：整段动画「哪一段在动」的一行读数。
   * 逐骨骼轨道（clip.tracks）在这里只展示不编辑 —— 编辑骨架在画布上。
   */
  function refreshDistribution() {
    const cur = getPlayer()?.clip;
    const viewDur = viewDuration();

    /* 空态：说明句写进条内（条自动长高），有数据时清干净恢复定高。
       文案只切一次 —— 面板每帧 tick，逐帧重写 innerHTML 会白烧 DOM */
    const showEmpty = (key, msg) => {
      distSig = '';
      if (distEmptyShown === key) return;
      distEmptyShown = key;
      $dist.classList.add('is-empty');
      $dist.innerHTML = `<div class="tl-empty">${msg}</div>`;
    };
    const clipKey = cur ? cur.id : 'noclip';

    if (!cur) { showEmpty('noclip', '未加载动画：在上方选一条动画，或点「＋ 新建动画」从零开始逐帧设计'); return; }
    const tracks = cur.tracks ?? [];
    const poseKeys = cur.poseKeys ?? [];
    if (!tracks.length && !poseKeys.length) {
      showEmpty(clipKey, `「${escapeHtml(cur.name || cur.id)}」还没有关键帧：按 K 进入姿势模式摆好姿势，点「⏺ 记录姿势（全身）」记下第一帧（底板范围内先拖刻度尺定位，就能记在任意整帧上）`);
      return;
    }
    if (distEmptyShown) {
      distEmptyShown = '';
      $dist.classList.remove('is-empty');
      $dist.innerHTML = '';
    }

    const sig = distSignature(cur, viewDur);
    /* 选中态也算进签名：下拉里换了一个姿势帧，金点的高亮必须跟上去 */
    const selSig = `${cur.id}|${poseKeySelected()}`;
    if (sig === distSig && selSig === distSelSig) return;
    distSig = sig;
    distSelSig = selSig;
    renderDist(cur, viewDur);
  }

  /**
   * 关键帧分布条 = 一行读数（只读，不可编辑）：
   *   · 密度直方图 = 把可视时长切成 120 桶，桶高 = 该段运动量
   *   · 细点 = 逐骨关键帧位置（紫 = 旋转，蓝 = 位移），最多前 700 个
   *   · 金点 = 整体姿势关键帧（K 帧）—— 画布记录的结果，一眼看出 K 帧层打在哪些秒
   *   · 点一下 = 定位播放头；按住左右拖 = 连续 scrub（与刻度尺同一映射）
   */
  function renderDist(cur, viewDur) {
    const lane = getLanes().find((l) => l.clipId === cur.id);
    const laneStart = lane?.start || 0;
    const laneDur = (cur.duration ?? 0) / Math.abs(lane?.speed || 1);
    const color = laneColorOfClip(cur.id);
    $dist.innerHTML = `
      <div class="tl-track-clip-bg" style="left:${pctOf(laneStart, viewDur)}%;width:${pctOf(laneDur, viewDur)}%;background:${color}"></div>
      <div class="tl-playhead-mark"></div>
    `;

    /* 密度直方图 = 「哪一段真的在动」：
       GLB 逐帧烘焙的动画每帧都有关键帧，按帧数画出来是一条平顶（毫无信息量）。
       所以桶高取**运动量**：相邻关键帧之间的四元数幅度（quatDelta = 1 - |dot|）/ 位移幅度之和，
       静止段自然矮下去。整段都没有运动（纯位移为 0）时退回关键帧数。 */
    const countBins = new Array(MM_BUCKETS).fill(0);
    const motionBins = new Array(MM_BUCKETS).fill(0);
    const binOf = (t) => Math.floor(Math.max(0, Math.min(0.9999, pctOf(globalTimeForClip(t), viewDur) / 100)) * MM_BUCKETS);
    for (const track of cur.tracks ?? []) {
      const keys = track.keys ?? [];
      const isQuat = track.channel === 'quaternion';
      for (let i = 0; i < keys.length; i++) {
        countBins[binOf(keys[i].time)]++;
        if (i === 0) continue;
        const a = keys[i - 1].value;
        const b = keys[i].value;
        let m = 0;
        if (isQuat) {
          m = quatDelta(a, b);
        } else {
          const dx = a[0] - b[0];
          const dy = a[1] - b[1];
          const dz = a[2] - b[2];
          m = Math.sqrt(dx * dx + dy * dy + dz * dz);
        }
        motionBins[binOf(keys[i].time)] += m;
      }
    }
    const hasMotion = motionBins.some((b) => b > 0);
    const bins = hasMotion ? motionBins : countBins;
    let peak = 0;
    for (const b of bins) if (b > peak) peak = b;
    if (peak <= 0) peak = 1;
    for (let i = 0; i < MM_BUCKETS; i++) {
      if (!bins[i]) continue; /* 静止段不画条：一眼看出「这段没动」 */
      const bar = document.createElement('div');
      bar.className = 'tl-mm-bar';
      bar.style.left = `${(i / MM_BUCKETS) * 100}%`;
      bar.style.width = `${(1 / MM_BUCKETS) * 100}%`;
      bar.style.height = `${Math.max(14, Math.round((bins[i] / peak) * 100))}%`;
      bar.title = `${timecode((i / MM_BUCKETS) * viewDur)} 起 · ${countBins[i]} 帧 · 运动 ${motionBins[i].toFixed(3)}`;
      $dist.appendChild(bar);
    }

    let n = 0;
    for (const track of cur.tracks ?? []) {
      const c = track.channel === 'quaternion' ? '#b388ff' : '#4dabf7';
      for (const k of track.keys ?? []) {
        if (n >= OVERVIEW_DOT_MAX) break;
        const dot = document.createElement('div');
        dot.className = 'tl-ov-dot';
        dot.style.left = `${pctOf(globalTimeForClip(k.time), viewDur)}%`;
        dot.style.backgroundColor = c;
        dot.title = `底片帧 ${track.bone}.${track.channel} @ ${timecode(k.time)}（只读：逐骨骼帧在画布姿势时写入）`;
        $dist.appendChild(dot);
        n++;
      }
    }

    /* K 帧单独画成金点：它是「画布上记出来的姿势」，与底片帧在视觉上必须分得开。
       下拉里选中的那一帧在条上高亮 —— 选中的就是金边的那一个，两边说的是同一件事。 */
    const poseKeys = cur.poseKeys ?? [];
    const selPose = poseKeySelected();
    poseKeys.forEach((k, idx) => {
      const dot = document.createElement('div');
      dot.className = 'tl-ov-dot is-pose'
        + (hashEasing(k.easing) ? ' is-ease' : '')
        + (idx === selPose ? ' is-selected' : '');
      dot.style.left = `${pctOf(globalTimeForClip(k.time), viewDur)}%`;
      dot.title = `姿势帧 @ ${timecode(k.time)}（${k.time.toFixed(3)}s）· 曲线 ${formatEasing(k.easing)}`;
      $dist.appendChild(dot);
    });
  }

  /* 逐骨骼行（renderBoneRow）已下线：逐骨轨道 = 数据 / 回放层，
     骨架编辑在画布上（姿势模式点拖关节球），时间轴只留上面的只读分布条。 */


  /** clip 局部时间 → 主播放头（全局）时间：按当前泳道的 start/offset/speed 反解 */
  function globalTimeForClip(localT) {
    const p = getPlayer();
    const clipId = p?.clip?.id;
    const lane = getLanes().find((l) => l.clipId === clipId) || getLanes()[0];
    if (!lane) return Math.max(0, localT);
    const speed = lane.speed || 1;
    return Math.max(0, (lane.start || 0) + (localT - (lane.offset || 0)) / speed);
  }

  /* ── 底板读数（底板 / 内容 / 尾段三段，每帧 tick 刷新） ──
     底板 = 能拖多远；内容 = 关键帧真正覆盖到的末尾；
     尾段（底板 - 内容）= 姿势保持不动的静默段，是底板换来的代价，必须让用户看见。 */
  let floorSig = '';
  function refreshFloor() {
    const span = getClipSpan(getPlayer()?.clip?.id ?? null);
    const floor = span?.minDuration ?? 0;
    const end = span?.contentEnd ?? 0;
    const tail = span?.tail ?? 0;
    const sig = span
      ? `${span.id}|${floor.toFixed(4)}|${end.toFixed(4)}`
      : 'none';
    if (sig === floorSig) return;
    floorSig = sig;
    if (document.activeElement !== $clipFloor) {
      $clipFloor.value = span && floor > 0 ? String(Number(floor.toFixed(4))) : '';
    }
    $clipFloor.disabled = !span;
    $btnFloorTrim.disabled = !span || tail <= 1 / DEFAULT_FPS;
    $floorLabel.textContent = span
      ? `底板 ${floor.toFixed(2)}s · 内容 ${end.toFixed(2)}s${tail > 1 / DEFAULT_FPS ? ` · 尾段 ${tail.toFixed(2)}s 保持最后姿势` : ' · 无尾段'}`
      : '底板在「＋ 新建动画」时建立（5 秒），当前播放的动画没有底板';
    $floorLabel.title = span
      ? `底板（可编辑区间下限）${floor.toFixed(3)}s ／ 内容末尾（最后一个关键帧）${end.toFixed(3)}s ／ 总长 ${viewDuration().toFixed(3)}s`
      : '';
  }

  /* ── 同步播放状态到 UI（render 循环每帧调用） ── */
  function syncUI() {
    const gt = getGlobalTime();
    const p = getPlayer();
    player = p;

    /* 统一尺度：刻度尺 / 泳道行 / 轨道行 / 播放头指示线全用同一个总长 */
    const viewDur = viewDuration();

    /* 主播放/暂停状态 */
    $btnGlobalPlay.textContent = gt.isPlaying ? '⏸ 暂停' : '▶ 播放';
    $btnGlobalLoop.textContent = gt.loop ? '↻ 循环：开' : '↻ 循环：关';

    /* 主进度条：按帧步进 + 时间码读数（避免浮点拖动的「0.31 秒」这种读不准） */
    if (!updating) {
      $seekGlobal.max = String(Math.max(viewDur, FRAME));
      $seekGlobal.value = String(quantizeToFrame(Math.min(gt.time, viewDur)));
    }
    $timeGlobal.textContent = `${timecode(gt.time)} / ${timecode(viewDur)}`;
    $timeGlobal.title = `当前 ${gt.time.toFixed(3)}s ／ 总长 ${viewDur.toFixed(3)}s（${DEFAULT_FPS}fps）`;
    $speedGlobal.value = String(gt.speed ?? 1);
    $btnAutoKey.textContent = getAutoKey() ? '⚡ AutoKey：开' : '⚡ AutoKey：关';
    $btnAutoKey.classList.toggle('primary', getAutoKey());
    refreshPresetSel();

    /* 姿势帧选中态：文案 + 删除 / 曲线落点（逐骨关键帧只读，不参与选中态） */
    refreshPoseKeys(p?.clip);
    const pkIdx = poseKeySelected();
    const pk = pkIdx >= 0 ? p?.clip?.poseKeys?.[pkIdx] : null;
    $btnPoseKeyDel.disabled = pkIdx < 0;
    if (pk) {
      $kfSelLabel.textContent = `已选中姿势帧 #${pkIdx} @ ${timecode(pk.time)}`;
      $kfSelLabel.classList.add('active');
    } else {
      $kfSelLabel.textContent = '未选中姿势帧';
      $kfSelLabel.classList.remove('active');
    }

    /* 曲线：默认曲线（兜底）＋选中姿势帧的曲线。
       下拉正被用户操作时不回写 value，否则每帧 tick 会把他正在选的项弹回去 */
    if (document.activeElement !== $easeSel) {
      $easeSel.value = normalizeEasing(getTimelineEase())?.key ?? DEFAULT_EASING_KEY;
    }
    $kfEaseSel.disabled = pkIdx < 0;
    if (document.activeElement !== $kfEaseSel) {
      $kfEaseSel.value = normalizeEasing(poseKeyAt(p?.clip, pkIdx))?.key ?? '';
    }

    /* 当前角色（用于选动画）＋关键帧分布条 */
    if (p) refreshClips();
    refreshAnimStatus(p);
    refreshDistribution();

    /* 刻度尺 + 泳道列表 */
    refreshFloor();
    refreshRuler(viewDur);
    refreshLanePickers();
    refreshLanes();

    /* 播放头指示线：刻度尺 + 分布条 + 泳道行，同一尺度 → 三线天然对齐 */
    const rel = Math.max(0, Math.min(1, viewDur > 0 ? gt.time / viewDur : 0));
    const marks = [
      ...$rulerCols.querySelectorAll('.tl-playhead-mark'),
      ...$dist.querySelectorAll('.tl-playhead-mark'),
      ...$lanes.querySelectorAll('.tl-playhead-mark'),
    ];
    for (const mark of marks) {
      mark.style.left = `${rel * 100}%`;
      mark.style.display = 'block';
    }
    /* 刻度尺上的拖拽把手跟着播放头走（= 可直接按住的抓取点） */
    if ($rulerHandle) $rulerHandle.style.left = `${rel * 100}%`;
  }

  /**
   * 泳道区收起 / 展开：收起态 = 一行摘要（条数 + 第一条的角色 / 动画 / 时长），
   * >1 条泳道（多角色）强制展开 —— 收起就看不见别人的起点了。
   * 刻度尺 / 分布条 / 底板行不受收起影响，永远可见（默认视图的骨架）。
   */
  function syncLanesUI() {
    const lanes = getLanes();
    const open = lanesOpen || lanes.length > 1;
    $btnToggleLanes.textContent = open ? '▾ 角色泳道' : '▸ 角色泳道';
    $btnToggleLanes.classList.toggle('primary', open);

    const clipsById = new Map();
    for (const g of getLaneClips()) {
      for (const c of g.clips) clipsById.set(c.id, c);
    }
    const first = lanes[0];
    const firstClip = first ? clipsById.get(first.clipId) : null;
    const fmt2 = (x) => Number(x ?? 0).toFixed(2);
    const start1 = first?.start ?? 0;
    const dur1 = firstClip?.duration ?? 0;
    const speed1 = Math.abs(first?.speed ?? 1);
    $lanesSummary.textContent = first
      ? `${lanes.length} 条泳道 · ${groupsById(first.instId)?.instName ?? first.instId}`
        + ` / ${firstClip?.name || firstClip?.id || '(无)'}`
        + (first.muted ? '（已静音 · 不写骨骼）' : '')
        + ` · 时长 ${fmt2(dur1)}s · ${fmt2(start1)}s→${fmt2(start1 + dur1)}s`
        + (Math.abs(speed1 - 1) > 0.01 ? ` · 速度 ${fmt2(speed1)}×` : '')
        + (lanes.length > 1 ? '（首条摘要）' : '')
      : '还没有泳道（＝没有动画在写骨架，摆姿势安全）：要动画就在上方选一条，或在下方选角色 + 动画点「+ 添加泳道」';

    $rowLaneAdd.classList.toggle('is-hidden', !open);
    $lanes.classList.toggle('is-hidden', !open);
  }

  /* 渲染泳道列表：标签列 + 与刻度尺同尺度的时间列 + 操作列（同起点同总长 → 读得准）
     行只在数据签名变化时重建：syncUI 每帧都会调这里，逐帧重建 DOM 会把
     「静音 / 删除」按钮在 mousedown 与 mouseup 之间换掉（点了没反应）。 */
  let laneRowsSig = '';
  function refreshLanes() {
    const lanes = getLanes();
    syncLanesUI();
    if (!lanesOpen && lanes.length <= 1) {
      /* 收起态：逐条泳道行不渲染（收起就是真收起，别留一堆隐形 DOM） */
      if ($lanes.childElementCount) $lanes.innerHTML = '';
      laneRowsSig = '';
      return;
    }

    if (!lanes.length) {
      if (laneRowsSig !== 'empty') {
        laneRowsSig = 'empty';
        $lanes.innerHTML = '';
        const empty = document.createElement('div');
        empty.className = 'tl-empty';
        empty.textContent = '还没有泳道：在上方选角色 + 动画，点「+ 添加泳道」。泳道是把动画挂到角色身上的入口';
        $lanes.appendChild(empty);
      }
      return;
    }

    const clipsById = new Map();
    for (const g of getLaneClips()) {
      for (const c of g.clips) clipsById.set(c.id, c);
    }
    const viewDur = viewDuration();

    const sig = `${viewDur.toFixed(3)}|${lanesOpen}|`
      + lanes.map((l) => `${l.id}:${l.clipId}:${l.start ?? 0}:${Math.abs(l.speed || 1)}:${!!l.muted}:${l.name}`).join(';');
    if (sig === laneRowsSig && $lanes.childElementCount) return; /* 尺度与数据没变：只挪播放头，不重建行 */
    laneRowsSig = sig;
    $lanes.innerHTML = '';

    lanes.forEach((lane, idx) => {
      const clip = clipsById.get(lane.clipId);
      const dur = clip ? (clip.duration ?? 0) / Math.abs(lane.speed || 1) : 0;
      const start = lane.start || 0;
      const end = start + dur;
      const color = LANE_COLORS[idx % LANE_COLORS.length];
      const inst = groupsById(lane.instId);

      const wrap = document.createElement('div');
      wrap.className = 'tl-lane-wrap';
      wrap.dataset.id = lane.id;
      wrap.classList.toggle('is-muted', !!lane.muted);

      /* 标签列（与刻度尺的「时间」标签列同宽 92px → 三条行刻度天然对齐）：
         第一行是「静音开关 + 泳道名」—— 静音 = 这条泳道不再每帧写骨骼，
         摆好的姿态 / 照片估点不会被这条动画抹掉（laneActiveAt 认 lane.muted） */
      const gutter = document.createElement('div');
      gutter.className = 'tl-gutter';

      const nameLine = document.createElement('span');
      nameLine.className = 'tl-lane-name';
      const btnMute = document.createElement('button');
      btnMute.className = 'tl-btn tl-btn-mute';
      btnMute.textContent = lane.muted ? '🔇 静音' : '🔊 在播';
      btnMute.title = lane.muted
        ? '该泳道已静音：动画不写骨骼，摆好的姿态不会被覆盖。点一下取消静音（动画接管骨骼）'
        : '该泳道每帧写整副骨架：摆好的姿态会在下一帧被动画覆盖。点一下静音（只姿势，动画留着不播）';
      btnMute.onclick = (e) => {
        e.stopPropagation();
        onUpdateLane(lane.id, { muted: !lane.muted });
        refreshLanes();
      };
      nameLine.appendChild(btnMute);
      const nameText = document.createElement('span');
      nameText.className = 'tl-lane-name-text';
      nameText.textContent = lane.name || '泳道';
      nameLine.appendChild(nameText);
      gutter.appendChild(nameLine);

      const clipLine = document.createElement('span');
      clipLine.className = 'tl-lane-clip';
      clipLine.textContent = `${inst?.instName ?? lane.instId} / ${clip?.name || clip?.id || '(无)'}`
        + (lane.muted ? ' · 已静音' : '');
      gutter.appendChild(clipLine);

      const rangeLine = document.createElement('span');
      rangeLine.className = 'tl-lane-range';
      rangeLine.innerHTML = `${timecode(start)} → ${timecode(end)}<i>${dur.toFixed(2)}s</i>`;
      gutter.appendChild(rangeLine);

      const barWrap = document.createElement('div');
      barWrap.className = 'tl-cols tl-keyframe-bar-wrap';
      const bar = document.createElement('div');
      bar.className = 'tl-keyframes-bar';
      bar.style.background = color;
      bar.style.left = `${pctOf(start, viewDur)}%`;
      bar.style.width = `${pctOf(dur, viewDur)}%`;
      bar.title = `${lane.name || '泳道'} — ${inst?.instName ?? ''} — ${clip?.name || clip?.id || '(无)'} — ${dur.toFixed(2)}s`;
      barWrap.appendChild(bar);

      const mark = document.createElement('div');
      mark.className = 'tl-playhead-mark';
      barWrap.appendChild(mark);

      const ops = document.createElement('div');
      ops.className = 'tl-lane-ops';

      const btnDel = document.createElement('button');
      btnDel.className = 'tl-btn';
      btnDel.textContent = '删除';
      btnDel.onclick = (e) => {
        e.stopPropagation();
        onRemoveLane(lane.id);
        refreshLanes();
      };
      ops.appendChild(btnDel);

      wrap.appendChild(gutter);
      wrap.appendChild(barWrap);
      wrap.appendChild(ops);

      /* 点泳道行空白处 = 定位播放头（与刻度尺同一映射：先暂停 + 吸附整帧） */
      wrap.onclick = (e) => {
        if (e.target === btnDel || e.target.closest('.tl-btn')) return;
        scrubToClientX(e.clientX);
      };

      /* 拖动色块 = 按帧改 start（与刻度尺同尺度，吸附到整帧） */
      barWrap.onmousedown = (e) => {
        if (e.target === btnDel || e.target.closest('.tl-btn')) return;
        e.preventDefault();
        onSetGlobalPlaying(false);
        draggingLaneId = lane.id;
        dragStartX = e.clientX;
        dragLaneStart = start;
        document.addEventListener('mousemove', onLaneDragMove);
        document.addEventListener('mouseup', onLaneDragUp);
      };

      $lanes.appendChild(wrap);
    });
  }

  /* 拖泳道色块：按帧吸附改 start（1/30s 一格，拖出来的动画时间码是整数帧） */
  function onLaneDragMove(e) {
    if (!draggingLaneId) return;
    const dx = e.clientX - dragStartX;
    const wrap = $lanes.querySelector(`.tl-lane-wrap[data-id="${draggingLaneId}"]`);
    if (!wrap) return;
    const barWrap = wrap.querySelector('.tl-keyframe-bar-wrap');
    const rect = barWrap.getBoundingClientRect();
    if (!rect.width) return;
    const secPerPx = viewDuration() / rect.width;
    onUpdateLane(draggingLaneId, { start: quantizeToFrame(dragLaneStart + dx * secPerPx) });
    refreshLanes();
  }

  function onLaneDragUp() {
    if (!draggingLaneId) return;
    draggingLaneId = null;
    document.removeEventListener('mousemove', onLaneDragMove);
    document.removeEventListener('mouseup', onLaneDragUp);
    syncUI();
  }

  /* 逐骨关键帧拖动（onKfDragMove / onKfDragUp）已下线：
     逐骨轨道是底片数据，时间轴上不搬帧（要改哪一秒的动作，就在哪一秒记姿势帧）。 */

  function tick() {
    syncUI();
    raf = requestAnimationFrame(tick);
  }

  /* ── 事件绑定 ── */
  $btnGlobalPlay.addEventListener('click', () => {
    const gt = getGlobalTime();
    onSetGlobalPlaying(!gt.isPlaying);
    syncUI();
  });

  $btnGlobalLoop.addEventListener('click', () => {
    const gt = getGlobalTime();
    onSetGlobalLoop(!gt.loop);
    syncUI();
  });

  /* 拖动主进度条 = 先暂停再定位（scrub 时画面停得住，读数不会被下一帧盖掉），并按帧吸附 */
  $seekGlobal.addEventListener('pointerdown', () => {
    updating = true;
    onSetGlobalPlaying(false);
  });
  $seekGlobal.addEventListener('input', (e) => {
    updating = true;
    onSetGlobalPlaying(false);
    onSeekGlobal(quantizeToFrame(Number(e.target.value)));
    syncUI();
  });
  $seekGlobal.addEventListener('change', () => {
    updating = false;
    syncUI();
  });
  $seekGlobal.addEventListener('pointerup', () => {
    updating = false;
    syncUI();
  });

  $speedGlobal.addEventListener('change', (e) => {
    onSetGlobalSpeed(Number(e.target.value) || 1);
    syncUI();
  });

  /* ── 底板时长：输入框 / 裁到内容 / 刻度尺右端把手 ──
     底板只抬不压：记录关键帧只会把它顶长，缩它只能走这三个入口。 */
  function floorClipId() {
    return getPlayer()?.clip?.id ?? null;
  }

  $clipFloor.addEventListener('change', (e) => {
    const clipId = floorClipId();
    if (!clipId) {
      toast?.show('先选一条动画：底板属于具体动画');
      refreshFloor();
      return;
    }
    const v = Number(e.target.value);
    if (!Number.isFinite(v) || v < 0) {
      toast?.show('底板要填非负秒数（0 = 取消底板，回到纯内容驱动）');
      refreshFloor();
      return;
    }
    const r = onSetClipDuration(clipId, v);
    if (r?.ok) toast?.show(`底板 ${r.minDuration.toFixed(2)}s · 内容 ${r.contentEnd.toFixed(2)}s`);
    refreshFloor();
    syncUI();
  });

  $btnFloorTrim.addEventListener('click', () => {
    const clipId = floorClipId();
    if (!clipId) return;
    const r = onTrimClipFloor(clipId);
    if (r?.ok) toast?.show(`底板裁到内容末尾：去掉 ${(r.trimmed ?? 0).toFixed(2)}s 静默尾段`);
    refreshFloor();
    syncUI();
  });

  /* 刻度尺右端把手 = 拖底板（整帧吸附）。
     每像素秒数在按下瞬间取一次：拖动中底板本身在变、刻度尺度跟着变，
     实时换算会形成正反馈（指针不动而底板自己越涨越欢），必须按位移换算。 */
  let floorDrag = null;
  function onFloorDragMove(e) {
    if (!floorDrag) return;
    if (e.cancelable) e.preventDefault();
    const clientX = e.touches ? e.touches[0].clientX : e.clientX;
    const next = quantizeToFrame(Math.max(0, floorDrag.floor + (clientX - floorDrag.x) * floorDrag.secPerPx));
    if (Math.abs(next - floorDrag.last) < 1e-9) return;
    floorDrag.last = next;
    onSetClipDuration(floorDrag.clipId, next);
    refreshFloor();
  }
  function onFloorDragUp() {
    if (!floorDrag) return;
    const at = floorDrag.last;
    floorDrag = null;
    document.removeEventListener('mousemove', onFloorDragMove);
    document.removeEventListener('mouseup', onFloorDragUp);
    document.removeEventListener('touchmove', onFloorDragMove);
    document.removeEventListener('touchend', onFloorDragUp);
    syncUI();
    toast?.show(`底板 ${at.toFixed(2)}s（整帧吸附）`);
  }
  $endHandle.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    /* 把手在刻度尺内部：不拦截的话按下把手会同时触发刻度尺 scrub（播放头被甩到末尾） */
    e.stopPropagation();
    const span = getClipSpan(floorClipId());
    if (!span) {
      toast?.show('先选一条动画：底板属于具体动画');
      return;
    }
    onSetGlobalPlaying(false);
    const rect = $rulerCols.getBoundingClientRect();
    if (!rect.width) return;
    floorDrag = {
      clipId: span.id,
      floor: span.minDuration,
      last: span.minDuration,
      x: e.clientX,
      secPerPx: viewDuration() / rect.width,
    };
    document.addEventListener('mousemove', onFloorDragMove);
    document.addEventListener('mouseup', onFloorDragUp);
    document.addEventListener('touchmove', onFloorDragMove, { passive: false });
    document.addEventListener('touchend', onFloorDragUp);
  });

  /* ── 分布条 = 只读 scrub（与刻度尺 / 进度条同一帧网格、同一映射） ──
     逐骨关键帧不给点选 / 拖动 / 删除的入口：底片帧是数据，改动作请在目标秒记姿势帧。
     所以这里只有两件事：点一下定位播放头、按住左右拖连续 scrub。 */
  $dist.addEventListener('mousedown', (e) => {
    e.preventDefault();
    onSetGlobalPlaying(false);
    scrubToClientX(e.clientX);
    const onMove = (ev) => scrubToClientX(ev.clientX, { pause: false });
    const onUp = () => {
      document.removeEventListener('mousemove', onMove);
      document.removeEventListener('mouseup', onUp);
    };
    document.addEventListener('mousemove', onMove);
    document.addEventListener('mouseup', onUp);
  });

  /* ── 泳道区收起 / 展开：收起态是默认视图（多角色时按钮由 syncLanesUI 强制展开） ── */
  $btnToggleLanes.addEventListener('click', () => {
    lanesOpen = !lanesOpen;
    saveViewPrefs();
    refreshLanes();
    syncUI();
  });

  syncLanesUI(); /* 初始态对齐：localStorage 里的展开偏好要立刻体现在按钮与行显隐上 */

  /* ── 帧导航（⏮/⏭ 在 K 帧 + 底片帧混合列表里跳） ── */
  $btnKfPrev.addEventListener('click', () => jumpKeyframe(-1));
  $btnKfNext.addEventListener('click', () => jumpKeyframe(1));

  /* ── 曲线选择：选中帧的曲线（可「跟随默认」）＋全局默认曲线（兜底） ── */
  fillEaseOptions($kfEaseSel, true);
  fillEaseOptions($easeSel, false);

  $kfEaseSel.addEventListener('change', (e) => setPoseKeyEasing(e.target.value || null));
  $easeSel.addEventListener('change', (e) => {
    const ease = normalizeEasing(e.target.value) ?? DEFAULT_EASING_KEY;
    onSetTimelineEase(ease);
    toast?.show(`默认曲线：${formatEasing(ease)}（新记录的关键帧跟随它，没指定曲线的旧帧也跟着走）`);
    syncUI();
  });

  /* ── 整体姿势关键帧（K 帧）：记整副骨架、跳转、删除、改曲线 ── */
  $btnPoseKey.addEventListener('click', () => {
    onRecordPoseKey();
    syncUI();
  });
  $poseKeySel.addEventListener('change', (e) => {
    const idx = Number(e.target.value);
    const key = getPlayer()?.clip?.poseKeys?.[idx];
    if (!key) return;
    onSetGlobalPlaying(false);
    onSeekGlobal(quantizeToFrame(globalTimeForClip(key.time)));
    syncUI();
  });
  $btnPoseKeyDel.addEventListener('click', () => deleteSelectedPoseKey());

  /**
   * 时间轴快捷键：
   *   ← / →            逐帧步进（Shift = 10 帧）
   *   Alt + ← / →      上一个 / 下一帧（K 帧 + 底片帧混合列表，越界回绕到首 / 尾）
   *   Delete / Backspace 删除下拉里选中的姿势帧（K 帧）
   *   Space            播放 / 暂停
   * 焦点在输入框 / 下拉 / 按钮上时不劫持按键；Ctrl+Z 让位给姿势撤销。
   */
  function onKeyDown(e) {
    const tag = (e.target?.tagName ?? '').toUpperCase();
    if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA' || tag === 'BUTTON') return;
    if (e.target?.isContentEditable) return;
    if ((e.ctrlKey || e.metaKey) && e.key?.toLowerCase() === 'z') return;

    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const dir = e.key === 'ArrowRight' ? 1 : -1;
      if (e.altKey) {
        jumpKeyframe(dir);
        return;
      }
      const frames = e.shiftKey ? 10 : 1;
      onSetGlobalPlaying(false);
      onSeekGlobal(quantizeToFrame(Math.max(0, getGlobalTime().time + (dir * frames) / DEFAULT_FPS)));
      syncUI();
      return;
    }
    if (e.key === 'Delete' || e.key === 'Backspace') {
      if (poseKeySelected() >= 0) {
        e.preventDefault();
        deleteSelectedPoseKey();
      }
      return;
    }
    if (e.code === 'Space' && !e.repeat) {
      e.preventDefault();
      onSetGlobalPlaying(!getGlobalTime().isPlaying);
      syncUI();
    }
  }
  window.addEventListener('keydown', onKeyDown);

  $clipSel.addEventListener('change', (e) => {
    const id = e.target.value;
    poseKeySig = ''; /* 换动画 = 姿势帧下拉重建（索引跨 clip 无意义） */
    onSelectClip(id || null); /* 空值 = 解除动画接管：该角色回到纯摆姿势 */
    syncUI();
  });

  $btnImport.addEventListener('click', async () => {
    try {
      await onImport();
      toast?.show('已刷新内置动画');
      syncUI();
    } catch (err) {
      toast?.show('刷新失败：' + err.message);
    }
  });

  /* 自定义动画：新建 / 导出 / 导入 / 删除 */
  $btnNewClip.addEventListener('click', () => {
    const clip = onNewClip();
    if (clip) syncUI();
  });

  $btnExportClip.addEventListener('click', () => {
    if (!onExportClip(null)) toast?.show('导出失败：未选择动画');
  });

  $btnImportClip.addEventListener('click', () => $clipFile.click());

  $clipFile.addEventListener('change', async () => {
    const f = $clipFile.files?.[0];
    if (!f) return;
    try {
      const text = await f.text();
      onImportClip(text);
    } catch (err) {
      toast?.show('读取文件失败：' + err.message);
    }
    $clipFile.value = '';
    syncUI();
  });

  $btnDelClip.addEventListener('click', () => {
    const p = getPlayer();
    if (!p?.clip) { toast?.show('没有可删除的动画'); return; }
    onRemoveClip(p.clip.id);
    syncUI();
  });

  /* 单骨骼记录按钮（onRecordKeyframe 入口）已下线：逐骨骼铺帧交给画布全身记录 */

  /* 全身记录：一次保存所有有变化的骨骼 */
  $btnRecordPose.addEventListener('click', () => {
    const p = getPlayer();
    if (!p) { toast?.show('未加载角色'); return; }
    if (!p.clip) { toast?.show('未加载动画'); return; }
    onRecordPose();
    syncUI();
  });

  $btnAutoKey.addEventListener('click', () => {
    onToggleAutoKey();
    syncUI();
  });

  /* 姿势库关键帧：套用 → 记录 → 播放头前进 */
  $btnPresetKf.addEventListener('click', () => {
    const key = $presetSel.value;
    if (!key) { toast?.show('请先选择姿势'); return; }
    if (!getPlayer()?.clip) { toast?.show('请先选择或新建一条动画'); return; }
    onPresetKeyframe(key, Number($presetStep.value) || 0.5);
    syncUI();
  });

  $btnAddLane.addEventListener('click', () => {
    const instId = $laneInstSel.value;
    const clipId = $laneClipSel.value;
    const start = Number($laneStart.value || 0);
    const speed = Number($laneSpeed.value || 1);
    const loop = $laneLoop.value === '1';
    if (!instId || !clipId) { toast?.show('请先选择角色和动画'); return; }
    const lane = onAddLane({ instId, clipId, start, speed, loop });
    if (lane) {
      toast?.show(`已添加泳道：${lane.name}`);
      refreshLanePickers();
      refreshLanes();
      syncUI();
    }
  });

  /* ── 公共 API ── */
  function selectClip(id) {
    $clipSel.value = id;
    syncUI();
  }

  function bind(p) {
    player = p;
    syncUI();
  }

  function dispose() {
    if (raf) cancelAnimationFrame(raf);
    window.removeEventListener('keydown', onKeyDown);
    document.removeEventListener('mousemove', onKfDragMove);
    document.removeEventListener('mouseup', onKfDragUp);
    document.removeEventListener('touchmove', onKfDragMove);
    document.removeEventListener('touchend', onKfDragUp);
    document.removeEventListener('mousemove', onLaneDragMove);
    document.removeEventListener('mouseup', onLaneDragUp);
    panel.remove();
  }

  raf = requestAnimationFrame(tick);

  return { element: panel, selectClip, bind, tick: syncUI, dispose };
}

function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[c]));
}
