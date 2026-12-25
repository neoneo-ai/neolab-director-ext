/**
 * Neo Studio 宿主桥 —— 页面被 Neo Studio 装进同源 iframe 时才存在的一条通路。
 *
 * Neo Studio 把本项目的构建产物伺服在 <数据根>/pose/dist/，挂在 /pose-dist/ 前缀下，
 * 页面跑在宿主页的一块 iframe 里（sandbox: allow-scripts allow-same-origin allow-downloads）。
 * 桥只认两件事：本页确实在 iframe 里（parent !== window），且消息来自那层父窗口。
 * 独立部署（npm run dev、GitHub Pages、静态站）时 parent === window，本模块一个监听器
 * 都不挂 —— 页面行为与桥无关，桥不许改变单机使用的任何行为。
 *
 * 消息名与 Neo Studio 侧同名三处（宿主 studio/web/pose/pose.js、后端 studio/pose.py 的
 * BRIDGE_MESSAGES、下面的 NEO_BRIDGE_MESSAGES），名单由 /neo_pose/status 下发：
 *   发出  pose:ready        页面装配完，带本页能力清单（含 hostUi 自报）；宿主收到立刻回一份 pose:theme
 *   收到  pose:theme        {caps, lang}：能力位由宿主下发，caps.hostUi = 宿主自建控件 → 本页收起 demo 工具栏
 *   收到  neo:import-image  {url, name}：素材库里选中的一张图（同源 /view）→ 贴成参考图平面
 *   收到  pose:open-scene   {scene}：宿主数据根里存着的场景文件（3dpose.scene/1）
 *   收到  pose:save-scene   请求序列化整场，从回复端口回 {name, scene}
 *   收到  pose:export-image 请求导出画布，从回复端口回 {data, name}
 *   收到  pose:call         {action, args}：宿主原生面板的一个动作，结果从回复端口回 {ok, data|error}
 *   发出  pose:state        画布状态快照（宿主面板镜像「姿势模式已开」这类状态，纯展示不驱动）
 * 请求类消息带 MessageChannel 回复端口：回复只落在这条端口上，宿主页上再挂一块 iframe
 * 也冒充不了回复。入站通知另外认两件事 —— 来源必须是父窗口、origin 必须与本页同源。
 *
 * 估点 / 网格 / pano / 素体导入不在这里禁用：它们各自的 /__pose3d/ping 探针在 Neo 服务上
 * 必然失败，面板本来就按「应答方不是估点服务」降级（见 ui/photo3d.js、ui/libraryPanel.js 的
 * 同一套约定）。caps 由桥收下并暴露，是给面板做二次确认的信号，不是新的开关来源。
 */

export const NEO_BRIDGE_MESSAGES = {
  ready: 'pose:ready',
  theme: 'pose:theme',
  importImage: 'neo:import-image',
  openScene: 'pose:open-scene',
  saveScene: 'pose:save-scene',
  exportImage: 'pose:export-image',
  call: 'pose:call',
  state: 'pose:state',
};

/**
 * 本页能力清单，随 pose:ready 交出去。宿主据此决定哪些控件可用：
 * 没有侧车的 Neo Studio 桌面版要把 photo3d / mesh / pano / body_import 关掉。
 * hostUi 是**页面自报**「本构建认识 caps.hostUi 与 pose:call」—— 老产物没有这个键，
 * 宿主面板据此回落成老版控件（装完插件没重跑同步脚本就是这种产物）。
 */
export const BRIDGE_CAPS = {
  openScene: true,
  saveScene: true,
  exportImage: true,
  photo3d: true,
  mesh: true,
  pano: true,
  body_import: true,
  hostUi: true,
};

/**
 * 起桥。
 * @param {object} o
 *   host  宿主环境（浏览器里传 window）：需要 parent / location.origin / addEventListener
 *   hooks { exportScene() => 场景对象, snapshot() => PNG data URL,
 *           addRefImage(subject) => {ok, error}, applyScene(file) => 套用结果, toast(msg),
 *           commands（createHostCommands 的返回值，pose:call 的动作分发）,
 *           onHostUi(on)（宿主自建控件 → 收起 demo 工具栏，见 ui/hostMode.js） }
 * @returns {null | { caps, reportState, stop }} 独立部署返回 null（什么都不发生）
 */
export function createNeoBridge({ host, hooks }) {
  const parent = host?.parent;
  if (!parent || parent === host) return null;
  const origin = host.location.origin;
  const listeners = [];
  let caps = {};

  const on = (fn) => {
    host.addEventListener('message', fn);
    listeners.push(fn);
  };

  /** 取 hook 的结果：同步抛出的异常也要落成 reject，不能让它在监听器里炸出去 */
  const run = (fn) => {
    try {
      return Promise.resolve(fn());
    } catch (err) {
      return Promise.reject(err);
    }
  };

  on((event) => {
    const msg = event.data;
    if (!msg || typeof msg !== 'object') return;
    if (event.source !== parent) return;
    if (event.origin !== origin) return;
    const port = event.ports && event.ports[0];

    switch (msg.type) {
      case NEO_BRIDGE_MESSAGES.theme:
        caps = msg.caps && typeof msg.caps === 'object' ? msg.caps : {};
        /* 宿主自建控件 → 本页只留画布（旧宿主不带 hostUi = 页面照旧出 demo 工具栏） */
        hooks.onHostUi?.(caps.hostUi === true);
        break;

      case NEO_BRIDGE_MESSAGES.importImage:
        importRefImage(msg.url, msg.name);
        break;

      case NEO_BRIDGE_MESSAGES.openScene:
        run(() => hooks.applyScene(msg.scene)).catch((err) =>
          hooks.toast(`载入场景失败：${err?.message ?? err}`));
        break;

      case NEO_BRIDGE_MESSAGES.saveScene:
        // 序列化失败就不回包：宿主侧 15 秒超时后报「姿势页未响应」，本机 toast 说出真原因。
        // 这里不能回一份 {error} —— 宿主会把收到的对象整份当场景写盘，等于落一坨垃圾文件。
        run(() => hooks.exportScene())
          .then((scene) => port?.postMessage({ name: scene?.meta?.label ?? 'pose', scene }))
          .catch((err) => hooks.toast(`序列化整场失败：${err?.message ?? err}`));
        break;

      case NEO_BRIDGE_MESSAGES.exportImage:
        // 导图失败回一份空 data：宿主拿去 POST 会被后端挡下（data 为空），比让它等 15 秒好。
        run(() => hooks.snapshot())
          .then((data) => port?.postMessage({ data: data ?? '', name: 'pose' }))
          .catch((err) => {
            port?.postMessage({ data: '', name: 'pose' });
            hooks.toast(`导出画布失败：${err?.message ?? err}`);
          });
        break;

      case NEO_BRIDGE_MESSAGES.call:
        /* 宿主原生面板的一个动作。结果只走宿主传来的那条回复端口 —— 面板要能分辨
           这条回复属于哪一次点击。动作层自己把失败收成 {ok:false, error}，
           这里兜的是动作层之外的意外（构建里没有命令层、宿主传来的 action 是垃圾）。 */
        if (!hooks.commands || typeof hooks.commands.dispatch !== 'function') {
          port?.postMessage({ ok: false, error: '本构建没有宿主命令通道' });
          break;
        }
        run(() => hooks.commands.dispatch(msg.action, msg.args ?? {}))
          .then((result) => port?.postMessage(result))
          .catch((err) => {
            port?.postMessage({ ok: false, error: String(err?.message ?? err) });
            hooks.toast(`宿主命令失败：${err?.message ?? err}`);
          });
        break;

      default:
        break;
    }
  });

  async function importRefImage(url, name) {
    if (typeof url !== 'string' || !url) throw new Error('宿主没给出图片 URL');
    const subject = {
      label: typeof name === 'string' && name ? name : '素材参考图',
      src: { mode: 'data', value: await toDataUrl(url) },
    };
    const r = await hooks.addRefImage(subject);
    if (r && r.ok === false) hooks.toast(`参考图贴上失败：${r.error ?? '未知原因'}`);
  }

  parent.postMessage({ type: NEO_BRIDGE_MESSAGES.ready, caps: { ...BRIDGE_CAPS } }, origin);

  /** 画布状态快照 → 宿主面板镜像。桥不存在（单机）时这条调用不发生。 */
  function reportState(state) {
    parent.postMessage({ type: NEO_BRIDGE_MESSAGES.state, state: state && typeof state === 'object' ? state : {} }, origin);
  }

  return {
    get caps() {
      return caps;
    },
    reportState,
    stop() {
      for (const fn of listeners) host.removeEventListener('message', fn);
      listeners.length = 0;
    },
  };
}

/** 同源图片 → data URL（参考图层要的格式）；分块转字符再 base64，一次 apply 会爆调用栈 */
async function toDataUrl(url) {
  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) throw new Error(`取图失败 HTTP ${res.status}`);
  const mime = res.headers.get('content-type') || 'image/png';
  const bytes = new Uint8Array(await res.arrayBuffer());
  const parts = [];
  for (let i = 0; i < bytes.length; i += 0x8000) {
    parts.push(String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000)));
  }
  return `data:${mime};base64,${btoa(parts.join(''))}`;
}
