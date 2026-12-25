/**
 * 照片 → 3D 姿态客户端（MediaPipe 单目估点的浏览器侧，纯状态层，不碰 DOM）。
 *
 * 通路：选图 → dataURL → POST `/__pose3d/estimate`（vite dev/preview 中间件，见
 * vite.config.js 的 pose3dPlugin → scripts/lib/photo3d.mjs → scripts/mediapipe3d.py）
 * → 取回 BODY_25 的 pose_keypoints_3d → 交回调用方套进骨架（openpose.js 的 3D 通路 importFrom3D）。
 * DOM 接线（按钮 / 文件框 / 照片方向下拉 / toast）在 src/ui/controls.js。
 *
 * 四条硬约定：
 *  1. **只走 3D 通路、原样透传**：交给骨架的载荷只带 pose_keypoints_3d（100 个数）。
 *     不翻 Y、不取反 x、不重新归一化 —— mediapipe3d.py 已把 MediaPipe 世界点换算成本项目约定
 *     （+x 人物左侧 / +y 上 / +z 正面朝向，单位米，原点髋中心），importFrom3D 自带髋中心根锚定。
 *     任何二次换算都会把躯干/腿翻面（实测见 scripts/mediapipe3d.py 头部注释）。
 *  2. **应答体必须是 JSON 且带 service === 'pose3d'**：构建产物里 SPA 兜底服务器对任意路径都回
 *     200 的 index.html，只判状态码会把它当估点成功（同 src/ui/libraryPanel.js 的写端点判定）。
 *     探测不通 → 按钮禁用 + 说明原因，绝不发估点请求。
 *  3. **来源元数据随姿态入库**：`meta.source.type = 'photo3d'`，参考图写进 pose-lib/inbox/photos/
 *     （库静态挂载按 pose-lib/ 相对路径伺服 → 卡片缩略图可直接用它），估点参数（model / z-sign /
 *     view / estimator / 可见度）留在 meta.source 里。姿态套用完成后由调用方回写签名
 *     （markSignature + controller.capturePose()），保存时比对：对不上 → 来源里注明「已被继续编辑」。
 *  4. **照片方向必须跟着照片走**（view）：BlazePose 的左右标签按画面像素侧给，BODY_25 要解剖侧；
 *     它还会把前倾类姿态整体重建为「背对」，那时标签语义又反过来。所以**标签交换由 Python 侧
 *     逐张按肩髋几何决定**（meta.mirror / meta.side_anchor 记下来了），前端只挑 view：
 *        front（默认，人朝镜头）x 不取反；selfie（自拍/镜像照）与 back（背影照）x 取反。
 *     UI 下拉把 view 交给估点请求，估完再用 handednessOf() 报一句「举高的手 = 右手」自检。
 */

/** 端点前缀，必须与 scripts/lib/photo3d.mjs 的 PHOTO3D_API 同值 */
export const PHOTO3D_API = '/__pose3d';
/** 应答体标识，必须与 scripts/lib/photo3d.mjs 的 PHOTO3D_SERVICE 同值 */
export const PHOTO3D_SERVICE = 'pose3d';
/** 场景文件 rig 主体的来源标识（姿势库卡片据此显示来源） */
export const PHOTO3D_SOURCE_TYPE = 'photo3d';
/** 参考图入库目录（pose-lib/ 下的相对路径；poseKit.mjs 的 LIB_WRITE_DIRS 含 inbox） */
export const PHOTO3D_INBOX_DIR = 'inbox/photos';
/** 可选模型，与 scripts/mediapipe3d.py 的 MODELS 键一致 */
export const PHOTO3D_MODELS = ['lite', 'full', 'heavy'];
/** 照片方向 → 左右手约定（与 mediapipe3d.py 的 VIEWS / scripts/lib/photo3d.mjs 的 PHOTO3D_VIEWS 一致） */
export const PHOTO3D_VIEWS = ['front', 'selfie', 'back'];
/** 默认照片方向：人朝镜头的普通照片 */
export const PHOTO3D_VIEW = 'front';
/** 下拉框文案：选项顺序与 PHOTO3D_VIEWS 一致 */
export const PHOTO3D_VIEW_LABELS = {
  front: '正面照',
  selfie: '自拍·镜像',
  back: '背面照',
};
/** 照片方向的解释（按钮 title / toast 用，说明「选错就左右手反」） */
export const PHOTO3D_VIEW_HINTS = {
  front: '人物正面朝镜头（普通照片）：x 不取反，左右按肩髋位置逐张对齐',
  selfie: '前置摄像头自拍 / 被水平翻转过的镜像照：x 取反（左右同样逐张对齐）',
  back: '人物背对镜头：x 取反（几何上等同镜像照）',
};
/** BODY_25 的 3D 关键点个数：25 关节 ×（x, y, z, score）—— 镜像 scripts/lib/photo3d.mjs 的同名常量 */
export const BODY25_3D_VALUES = 100;

/** 照片方向归一化：认不出的值回 front（旧调用方 / localStorage 脏数据） */
export function normalizeView(view) {
  return PHOTO3D_VIEWS.includes(view) ? view : PHOTO3D_VIEW;
}

/** 左右手自检的判定阈值：腕/踝差小于 2cm 视为持平（近对称姿态不该报假警） */
const SIDE_EPS = 0.02;

/**
 * 从 BODY_25 的 3D 关键点读「举高的手 / 前伸的脚踝」—— 与 mediapipe3d.py 的 side_report 同规则。
 *
 * 用途：估点完成后立刻报一句人话，用户对照照片就知道 view 选没选对（反了就换下拉重估）。
 * 只吃解剖侧的 BODY_25 索引：4=RWrist 7=LWrist 11=RAnkle 14=LAnkle。
 * @param {number[]|Array<number[]>} kp3d 扁平 100 个数，或 [x,y,z,score] × 25
 * @returns {{ raised: 'right'|'left'|null, forwardFoot: 'right'|'left'|null,
 *            wristY: { right: number, left: number }, ankleZ: { right: number, left: number },
 *            text: string }}
 */
export function handednessOf(kp3d) {
  const at = (i) => {
    if (!Array.isArray(kp3d)) return null;
    const row = kp3d[i];
    if (Array.isArray(row)) return { x: Number(row[0]), y: Number(row[1]), z: Number(row[2]) };
    const b = i * 4;
    return { x: Number(kp3d[b]), y: Number(kp3d[b + 1]), z: Number(kp3d[b + 2]) };
  };
  const rw = at(4);
  const lw = at(7);
  const ra = at(11);
  const la = at(14);
  const ok = (p) => p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
  if (!ok(rw) || !ok(lw) || !ok(ra) || !ok(la)) {
    return { raised: null, forwardFoot: null, wristY: { right: NaN, left: NaN }, ankleZ: { right: NaN, left: NaN }, text: '' };
  }
  const raised = rw.y > lw.y + SIDE_EPS ? 'right' : lw.y > rw.y + SIDE_EPS ? 'left' : null;
  const forwardFoot = ra.z > la.z + SIDE_EPS ? 'right' : la.z > ra.z + SIDE_EPS ? 'left' : null;
  const hand = { right: '右手', left: '左手', null: '两手持平' }[raised];
  const foot = { right: '右脚', left: '左脚', null: '持平' }[forwardFoot];
  return {
    raised,
    forwardFoot,
    wristY: { right: rw.y, left: lw.y },
    ankleZ: { right: ra.z, left: la.z },
    /* 「举高的手」比「前伸的脚」好认 —— 用户对照照片第一眼就能判断 view 对不对 */
    text: `举高的手=${hand}（腕高 右${rw.y.toFixed(2)} / 左${lw.y.toFixed(2)}）· 前伸的脚=${foot}`,
  };
}

/** 单张图上限（dataURL 体积 ≈ 1.37× 原图；再大就该走 CLI 批量跑） */
const MAX_BYTES = 16 * 1024 * 1024;

/** 构建产物 / 无估点环境时的统一说明：必须告诉用户「什么还能用」，不能只说不可用 */
export const PHOTO3D_OFFLINE_HINT =
  '照片 → 3D 姿态需要本机 Python + MediaPipe 估点服务（只在 npm run dev / preview 挂载），构建产物里没有这个端点；预设与 OpenPose JSON 导入不受影响';

const MIME_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
};

const readFileAsDataURL = (file) =>
  new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error(`读取照片失败（${fr.error?.name ?? '未知原因'}）`));
    fr.readAsDataURL(file);
  });

/**
 * pose_keypoints_3d 结构校验（与 scripts/lib/photo3d.mjs 的 keypoint3dError 同规则）。
 * 中间件已校验过一次，这里再校验是防「端点被别的服务接管 / 产物格式漂移」时把半截数据喂给骨架
 * —— 长度少一位，BODY_25 的映射就整体错位。
 * @param {number[]|undefined} kp3d
 * @returns {string|null} 错误描述；null = 通过
 */
export function keypoint3dError(kp3d) {
  if (!Array.isArray(kp3d)) return '估点结果里没有 pose_keypoints_3d';
  if (kp3d.length !== BODY25_3D_VALUES) {
    return `pose_keypoints_3d 长度 ${kp3d.length}，期望 ${BODY25_3D_VALUES}（25 关节 × 4 值）`;
  }
  if (kp3d.some((v) => !Number.isFinite(v))) return 'pose_keypoints_3d 里存在非数值（NaN / Infinity）';
  return null;
}

/** 扩展名：优先 MIME（MediaPipe 靠后缀选解码器），回落文件名后缀，兜底 png */
function extOf(mime, name) {
  const byMime = MIME_EXT[String(mime || '').toLowerCase()];
  if (byMime) return byMime;
  const byName = String(name || '').match(/\.([a-z0-9]{2,4})$/i)?.[1]?.toLowerCase();
  return byName && Object.values(MIME_EXT).includes(byName) ? byName : 'png';
}

/**
 * 访问估点端点：状态码 + 应答体双重判定（见文件头约定 2）。
 * @param {string} path '/ping' | '/estimate'
 * @param {object|null} body null = GET
 * @returns {Promise<{ ok: boolean, data: object|null, unavailable: boolean, error: string|null }>}
 */
async function apiRequest(path, body) {
  let res;
  try {
    res = await fetch(PHOTO3D_API + path, body
      ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
      : { cache: 'no-store' });
  } catch (err) {
    return { ok: false, data: null, unavailable: true, error: `连不上估点服务：${err.message}` };
  }
  const data = await res
    .text()
    .then((t) => {
      try {
        return JSON.parse(t);
      } catch {
        return null;
      }
    })
    .catch(() => null);
  if (!data || data.service !== PHOTO3D_SERVICE) {
    return {
      ok: false,
      data: null,
      unavailable: true,
      error: res.ok ? '应答方不是估点服务（构建产物 / 静态服务器不带 /__pose3d 端点）' : `估点服务 HTTP ${res.status}`,
    };
  }
  if (!res.ok || data.ok === false) {
    return { ok: false, data, unavailable: false, error: data.error || `估点服务 HTTP ${res.status}` };
  }
  return { ok: true, data, unavailable: false, error: null };
}

/**
 * 建一个估点客户端。
 * @param {object} [o]
 * @param {(msg:string)=>void} [o.toast]      过程提示（不可用原因、估点耗时）
 * @param {()=>string|null} [o.getSignature]  当前姿态签名（controller.capturePose()）
 * @param {string} [o.model]                  默认模型（lite | full | heavy）
 * @param {string} [o.view]                   默认照片方向（front | selfie | back，见 PHOTO3D_VIEWS）
 */
export function createPhoto3D({ toast = () => {}, getSignature = () => null, model = 'full', view = PHOTO3D_VIEW } = {}) {
  /** null = 未探测；{ ok:false, local:false } = 没有端点（构建产物 / 静态部署） */
  let availability = null;
  /** 最近一次估点结果（套用到骨架的那一份） */
  let last = null;
  let currentModel = PHOTO3D_MODELS.includes(model) ? model : 'full';
  let currentView = normalizeView(view);

  /**
   * 探测估点环境（决定按钮可用性与提示文案）。
   * @param {object} [o] { fresh }  fresh = true 绕开服务端缓存重测（刚装好 mediapipe 时用）
   */
  async function probe({ fresh = false } = {}) {
    const out = await apiRequest(`/ping${fresh ? '?fresh=1' : ''}`, null);
    if (out.unavailable) {
      /* 连不上 / 应答体不带本服务的 service 标识：构建产物与静态部署都是这一路（约定 2） */
      availability = {
        ok: false,
        local: false,
        reason: out.error,
        hint: PHOTO3D_OFFLINE_HINT,
        estimator: null,
        model: currentModel,
      };
      return availability;
    }
    /* 应答体是本服务的 JSON，但环境不满足（缺 Python / 缺 mediapipe / 缺估点脚本） */
    const av = out.data?.availability ?? out.data ?? {};
    availability = {
      ok: av.ok === true,
      local: true,
      reason: av.ok === true ? null : (av.reason ?? out.error ?? '估点环境不可用（Python / mediapipe / 估点脚本）'),
      hint:
        av.ok === true
          ? null
          : `${av.reason ?? out.error ?? '估点环境不可用'}：在 npm run dev 里装好 Python 并 pip install mediapipe，再重开页面`,
      estimator: av.ok === true ? `MediaPipe ${av.version ?? '?'}` : null,
      model: av.model ?? currentModel,
      python: av.python ?? null,
    };
    return availability;
  }

  /**
   * 估点的公共实现：拿 dataURL 直接请求中间件，校验后写 last。
   * estimate()（选新图）与 reestimate()（换照片方向重估同一张）共用 —— 两条路必须产生
   * 完全一样的来源元数据，否则「重估后的姿态」会带着上一次的 view 说明进库。
   * @param {object} req { dataUrl, name, mime, bytes, model, view }
   */
  async function requestEstimate({ dataUrl, name, mime, bytes, model, view }) {
    toast(`照片估点中（${model} · ${PHOTO3D_VIEW_LABELS[view]}）… 首次运行会现下模型，可能要几十秒`);
    const out = await apiRequest('/estimate', { name, mime: mime || null, dataUrl, model, view });
    if (!out.ok) {
      if (out.unavailable) {
        availability = { ok: false, local: false, reason: out.error, hint: PHOTO3D_OFFLINE_HINT, estimator: null, model };
      }
      return { ok: false, unavailable: out.unavailable, error: out.error };
    }

    const data = out.data ?? {};
    const kp3d = data.people?.[0]?.pose_keypoints_3d;
    const kpErr = keypoint3dError(kp3d);
    if (kpErr) return { ok: false, error: `估点产物异常：${kpErr}` };

    last = {
      label: data.label || name,
      name,
      mime,
      bytes,
      ext: extOf(mime, name),
      model,
      /* 以应答里的 view 为准（服务端会回落到合法值），应答缺字段再用请求值 */
      view: normalizeView(data.meta?.view ?? view),
      dataUrl,
      doc: data,
      estimatedAt: new Date().toISOString(),
      /* 签名由调用方在「套用到骨架之后」回写 markSignature()：
         估点完成时姿态还没变，此刻抓签名必然与保存时的姿态不一致 */
      signature: null,
    };

    return {
      ok: true,
      /* 只交 3D 通路要用的字段：产物里的 pose_keypoints_2d 是 MediaPipe 的像素投影，不喂骨架 */
      people: [{ pose_keypoints_3d: kp3d }],
      label: last.label,
      meta: data.meta ?? {},
      notes: data.notes ?? '',
      view: last.view,
      /* 左右手自检：UI 直接把 handedness.text 报给用户，对照照片看 view 选得对不对 */
      handedness: handednessOf(kp3d),
    };
  }

  /**
   * 估一张照片。成功后 last 指向这份结果（保存姿态时据此写来源元数据）。
   * @param {File} file 用户选的图
   * @param {object} [opts] { model, view }
   *   view 不传就用客户端当前的照片方向；选了「自拍·镜像」却没传 = 左右手会反，所以这里必须带
   * @returns {Promise<{ ok: boolean, people?: object[], label?: string, meta?: object, notes?: string,
   *                     view?: string, handedness?: object, error?: string, unavailable?: boolean }>}
   */
  async function estimate(file, opts = {}) {
    if (!file) return { ok: false, error: '没有选中照片' };
    if (file.type && !file.type.startsWith('image/')) {
      return { ok: false, error: `不是图片文件：${file.type || file.name}` };
    }
    if (file.size > MAX_BYTES) {
      return { ok: false, error: `照片 ${(file.size / 1048576).toFixed(1)}MB 超过 ${(MAX_BYTES / 1048576).toFixed(0)}MB 上限，请先压缩` };
    }
    if (availability && !availability.ok) {
      return { ok: false, unavailable: true, error: availability.reason ?? PHOTO3D_OFFLINE_HINT };
    }
    const model = PHOTO3D_MODELS.includes(opts.model) ? opts.model : currentModel;
    const view = normalizeView(opts.view ?? currentView);

    let dataUrl;
    try {
      dataUrl = await readFileAsDataURL(file);
    } catch (err) {
      return { ok: false, error: err.message };
    }

    return requestEstimate({ dataUrl, name: file.name, mime: file.type || null, bytes: file.size, model, view });
  }

  /**
   * 换一套参数重估**同一张照片**（不用重新选图）—— 「左右手反了」时的标准操作：
   * 照片方向下拉从「正面照」切到「自拍·镜像」→ 自动重估 → 左右手换回来。
   * @param {object} [opts] { model, view }
   */
  async function reestimate(opts = {}) {
    if (!last?.dataUrl) return { ok: false, error: '还没有估过照片：先选一张照片' };
    if (availability && !availability.ok) {
      return { ok: false, unavailable: true, error: availability.reason ?? PHOTO3D_OFFLINE_HINT };
    }
    const model = PHOTO3D_MODELS.includes(opts.model) ? opts.model : currentModel;
    const view = normalizeView(opts.view ?? currentView);
    return requestEstimate({ dataUrl: last.dataUrl, name: last.name, mime: last.mime, bytes: last.bytes, model, view });
  }


  /**
   * 当前结果的来源元数据（写进场景文件的 meta.source）。
   * @param {object} [o] { id, isCurrent }
   *   id        = 入库后的姿态 id（决定参考图的库内路径；纯下载场景给原文件名）
   *   isCurrent = 姿态签名是否还匹配（用户在 UI 里继续编辑过 = false）
   * @returns {object|null} null = 没有估点结果（调用方按 manual 写）
   */
  function sourceMeta({ id = null, isCurrent = true } = {}) {
    if (!last) return null;
    const meta = last.doc?.meta ?? {};
    const view = normalizeView(last.view ?? meta.view);
    const notes = [
      last.doc?.notes || 'MediaPipe Pose WorldLandmarks → BODY_25',
      `模型 ${last.model}`,
      meta.estimator ? `估算器 ${meta.estimator}` : null,
      `z-sign ${meta.z_sign ?? -1} · 照片方向 ${PHOTO3D_VIEW_LABELS[view]}（${view}）`,
      /* 垫边兜底：>0 说明原图贴边漏检、靠复制边缘像素才检出 —— 复现时要带这个参数 */
      Number.isFinite(meta.pad) && meta.pad > 0 ? `贴边兜底垫边 ${Math.round(meta.pad * 100)}%` : null,
      Number.isFinite(meta.min_visibility) ? `最低可见度 ${meta.min_visibility}` : null,
      `照片「${last.name}」${last.bytes ? ` ${(last.bytes / 1024).toFixed(0)}KB` : ''}`,
      isCurrent ? null : '估点后姿态已被继续编辑',
    ]
      .filter(Boolean)
      .join(' · ');
    return {
      type: PHOTO3D_SOURCE_TYPE,
      url: null,
      image: id ? `${PHOTO3D_INBOX_DIR}/${id}.${last.ext}` : last.name,
      license: meta.license ?? 'MediaPipe Apache-2.0',
      notes,
      label: last.label,
      model: last.model,
      estimator: meta.estimator ?? null,
      zSign: meta.z_sign ?? null,
      /* 照片方向 + x 符号：同一次估点结果可复现（换 view 重估会得到另一套左右手） */
      view,
      xSign: Number.isFinite(meta.x_sign) ? meta.x_sign : null,
      mirror: meta.mirror ?? null,
      scale: meta.scale ?? null,
      /* 检出的垫边比例（0/undefined = 原图直接命中）；贴边图靠它才检出，复现得靠它 */
      pad: Number.isFinite(meta.pad) ? meta.pad : null,
      minVisibility: meta.min_visibility ?? null,
      photo: { name: last.name, mime: last.mime, bytes: last.bytes },
      estimatedAt: last.estimatedAt,
    };
  }

  /**
   * 参考图的入库文件描述（由库写端点落盘，见 libraryPanel.saveCurrent 的 files）。
   * @param {string} id 姿态 id
   * @returns {Array<{path:string, content:string, base64:boolean}>}
   */
  function photoFiles(id) {
    if (!last?.dataUrl || !id) return [];
    return [{ path: `${PHOTO3D_INBOX_DIR}/${id}.${last.ext}`, content: last.dataUrl, base64: true }];
  }

  /** 来源是否还对应当前姿态（签名比对：画布内撤销不经 UI，只能靠签名判定） */
  function isCurrent() {
    if (!last?.signature) return false;
    const sig = getSignature();
    return sig !== null && sig === last.signature;
  }

  return {
    probe,
    estimate,
    reestimate,
    sourceMeta,
    photoFiles,
    isCurrent,
    /**
     * 姿态套用到骨架之后回写签名（保存时据此判定来源还对不对得上当前姿态）。
     * 不回写 = 来源一律标注「估点后姿态已被继续编辑」，宁可自曝也不冒充。
     */
    markSignature: (sig) => {
      if (last) last.signature = sig ?? null;
    },
    clearLast: () => {
      last = null;
    },
    get availability() {
      return availability;
    },
    get last() {
      return last;
    },
    get model() {
      return currentModel;
    },
    setModel(m) {
      if (PHOTO3D_MODELS.includes(m)) currentModel = m;
      return currentModel;
    },
    /* 照片方向：UI 下拉每次变更都写回这里（下次估点自动带上），估错左右手时用户只需改它重估 */
    get view() {
      return currentView;
    },
    setView(v) {
      currentView = normalizeView(v);
      return currentView;
    },
  };
}

