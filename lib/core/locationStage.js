/**
 * 场地装填层（locationStage）：全景产物 → 视口里的彩色点云 + 包围盒线框。
 *
 * 分工（口径都在上游，本层只管「装进场景 / 摘出场景」）：
 *  · 几何与数字来自 panoramaKit.panoramaToSplat 的产物（闸门 / 标定 / bbox 都在那儿算完），
 *    本层**不再做任何换算** —— 轴换算与米制缩放在 Python 写盘时已完成（meta.axisTransform），
 *    JS 侧二次换算就是「地面朝天花板」的复发点。
 *  · 装填对象一律用固定名字，导出层按名字整批隐藏（见 src/export/poseImage.js 的 EDITOR_ONLY）：
 *      __poseSplat__    点云本体（THREE.Points）
 *      __poseSplatBox__ 包围盒线框（Box3Helper）
 *    「只可见于视口」= 视口里看得到，导出的 6 张参考图里一律不含（AI 输入要的是素人，不是房间）。
 *  · 贴地：点云整体下移 calibration 里的地面 y。地面由 fitGroundPlane 在**产物自己的坐标**里
 *    拟合出来，装进场景时必须让地面落在 y=0 —— 素人站立、走位地板、参考图平面全在 y=0 这条线上，
 *    不贴地就是「人浮在房间上方 / 埋进地板」。偏移只认 res.ground.y 这一处。
 *  · 颜色：PLY 里的 red/green/blue 是 uchar 的 **sRGB 编码值**（trimesh 直写），three 的顶点色
 *    属性按**线性**工作空间读 —— 不转换就是整幅偏亮（中灰 0.5 会亮成 0.73）。本层逐点 sRGB→线性。
 *  · 与 HDRI 背景球的关系：__poseHdriSky__ 是 BackSide + depthWrite:false 的「无限远」壳，
 *    点云是场景内真实几何，正常吃深度测试 → 点云挡在球前，不会出现「房间被天空包住」。
 *  · 内存：1.4M 点 = positions 16.8MB + colors 16.8MB（float32）。上限沿用 splatKit 的
 *    MAX_SPLAT_COUNT，超了直接拒收，不做「悄悄抽样装填」（少点与多点在视口里看着一样，
 *    但包围盒与地面统计就对不上 meta 了）。
 */
import * as THREE from 'three';
import { MAX_SPLAT_COUNT } from './splatKit.js';
import { validateCalibration } from './locationCalib.js';

/** 点云对象名（导出层按名字隐藏，e2e 与调试钩子按名字找） */
export const LOCATION_STAGE_NAME = '__poseSplat__';
/** 包围盒线框对象名 */
export const LOCATION_BOX_NAME = '__poseSplatBox__';
/** 默认点大小（米，sizeAttenuation 开）：1.5cm 在 3m 距离约 1.4px */
export const LOCATION_POINT_SIZE = 0.015;
export const LOCATION_POINT_SIZES = [0.005, 0.01, 0.015, 0.03, 0.06];
/** 线框颜色（暖黄，与选中圈 / 参考图平面区分） */
export const LOCATION_BOX_COLOR = 0xffd54a;

/** sRGB 编码值 → 线性（three 顶点色按线性工作空间读，逐点转换，不建 Color 对象） */
export function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

/**
 * 颜色数组 → three 顶点色（sRGB→线性）。无颜色给 null，让调用方走纯色档。
 * @param {Float32Array|null} rgb 归一 0..1 的 sRGB 编码值
 * @param {number} count 点数
 * @returns {Float32Array|null}
 */
export function toLinearColors(rgb, count) {
  if (!rgb || rgb.length < count * 3) return null;
  const out = new Float32Array(count * 3);
  for (let i = 0; i < count * 3; i++) out[i] = srgbToLinear(rgb[i]);
  return out;
}

/**
 * 装填前置检查（纯数据、不碰 three，node 侧可测）。
 * @param {object} res panoramaToSplat 的返回
 * @param {object} [opts] { maxPoints = MAX_SPLAT_COUNT }
 * @returns {object} { ok, error, hard, warn, count }
 */
export function checkStageInput(res, opts = {}) {
  const hard = [];
  const warn = [];
  if (!res || typeof res !== 'object') {
    return { ok: false, error: '装填需要 panoramaToSplat 的产物对象', hard: ['产物为空'], warn: [], count: 0 };
  }
  if (!res.ok) hard.push(`产物未过闸门：${res.error ?? (res.gate?.hard ?? []).join('；') ?? '未知原因'}`);
  const count = res.xyz ? Math.floor(res.xyz.length / 3) : 0;
  if (!(count > 0)) hard.push('点云为空（无顶点可装填）');
  const max = Number.isFinite(opts.maxPoints) ? opts.maxPoints : MAX_SPLAT_COUNT;
  if (count > max) hard.push(`顶点数 ${count} > 上限 ${max}`);
  if (res.ground && res.ground.ok === false) warn.push(`地面拟合失败（${res.ground.reason}）：按 0 偏移装填`);
  if (res.calibration) {
    const cg = validateCalibration(res.calibration);
    if (!cg.ok) hard.push(`标定记录不合法：${cg.hard.join('；')}`);
  } else {

    hard.push('产物缺 calibration（写不进场景文件的 location 主体）');
  }
  if (!res.rgb) warn.push('PLY 无颜色属性：装填走纯色档');
  return { ok: hard.length === 0, error: hard[0] ?? null, hard, warn, count };
}


/**
 * 点云 → three 几何 + 材质（贴地偏移在这一步落地）。
 * @param {Float32Array} xyz 项目轴坐标（Python 侧已换算 + 缩放）
 * @param {Float32Array|null} rgb 归一 sRGB 颜色
 * @param {object} [o] { groundY = 0 要下移的米数, pointSize, opacity }
 * @returns {object} { points, colorsUsed, groundShift }
 */
export function buildPointObject(xyz, rgb, o = {}) {
  const n = Math.floor(xyz.length / 3);
  const shift = Number.isFinite(o.groundY) ? o.groundY : 0;
  const pos = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    pos[i * 3] = xyz[i * 3];
    pos[i * 3 + 1] = xyz[i * 3 + 1] - shift;
    pos[i * 3 + 2] = xyz[i * 3 + 2];
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  const colors = toLinearColors(rgb, n);
  if (colors) geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeBoundingSphere();
  const opacity = Number.isFinite(o.opacity) ? Math.min(1, Math.max(0, o.opacity)) : 1;
  const mat = new THREE.PointsMaterial({
    size: Number.isFinite(o.pointSize) ? o.pointSize : LOCATION_POINT_SIZE,
    sizeAttenuation: true,
    vertexColors: !!colors,
    color: colors ? 0xffffff : 0x9aa3ad,
    transparent: opacity < 1,
    opacity,
    depthWrite: true,
  });
  const points = new THREE.Points(geo, mat);
  points.name = LOCATION_STAGE_NAME;
  /* 包围盒大、相机经常从点团内部看：逐帧视锥裁剪是「点云凭空消失」这类坑的第一来源 */
  points.frustumCulled = false;
  return { points, colorsUsed: !!colors, groundShift: shift };
}

/**
 * @param {object} env
 * @param {THREE.Scene} env.scene
 * @param {object} [env.toast] 提示层（可缺省）
 * @returns {object} 场地装填层 API（见文件末尾 return）
 */
export function createLocationStage({ scene, toast = null }) {
  let points = null;
  let box = null;
  let record = null; // { label, calibration, gate, meta, stats, groundShift }
  let pointSize = LOCATION_POINT_SIZE;
  let boxShown = true;
  let shown = true;

  const say = (msg) => toast?.show?.(msg);

  /** 摘掉当前装填（几何 / 材质真释放，不交给 GC）：标定记录一并清 —— 面板的「清除」就是整份摘干净 */
  function clear() {
    if (points) {
      scene.remove(points);
      points.geometry.dispose();
      points.material.dispose();
      points = null;
    }
    if (box) {
      scene.remove(box);
      box.geometry?.dispose?.();
      box.material?.dispose?.();
      box = null;
    }
    record = null;
  }


  /**
   * 装填一份全景产物（panoramaToSplat 的返回）。
   * @param {object} res panoramaToSplat 产物
   * @param {object} [opts] { label, ground=true 贴地, pointSize, opacity }
   * @returns {object} { ok, error, count, stats, gate, warn }
   */
  function load(res, opts = {}) {
    const chk = checkStageInput(res, opts);
    if (!chk.ok) return { ok: false, error: chk.error, hard: chk.hard, count: 0 };
    clear();
    const groundY = opts.ground === false ? 0 : res.ground?.ok ? res.ground.y : 0;
    const built = buildPointObject(res.xyz, res.rgb, {
      groundY,
      pointSize: Number.isFinite(opts.pointSize) ? opts.pointSize : pointSize,
      opacity: opts.opacity,
    });
    pointSize = built.points.material.size;
    points = built.points;
    points.visible = shown;
    scene.add(points);

    const bb = res.bbox;
    if (bb && bb.n > 0) {
      const box3 = new THREE.Box3(new THREE.Vector3(...bb.min), new THREE.Vector3(...bb.max));
      box3.min.y -= built.groundShift;
      box3.max.y -= built.groundShift;
      box = new THREE.Box3Helper(box3, LOCATION_BOX_COLOR);
      box.name = LOCATION_BOX_NAME;
      box.visible = boxShown && shown;
      scene.add(box);
    }

    record = {
      label: opts.label ?? res.meta?.input ?? '场地',
      calibration: res.calibration,
      gate: res.gate,
      meta: res.meta,
      groundShift: built.groundShift,
      stats: {
        points: chk.count,
        kept: res.report?.kept ?? chk.count,
        dropped: res.report?.dropped ?? 0,
        sanitizeRatio: res.report?.sanitizeRatio ?? 0,
        hasRgb: built.colorsUsed,
        bbox: bb && bb.n > 0 ? { min: bb.min, max: bb.max, center: bb.center, extent: bb.extent, diagonal: bb.diagonal } : null,
        ground: res.ground?.ok
          ? { y: res.ground.y, shifted: built.groundShift, inlierRatio: res.ground.inlierRatio, residualRatio: res.ground.residualRatio }
          : null,
      },
    };
    const warn = [...(chk.warn ?? []), ...(res.gate?.warn ?? [])];
    say(
      `场地「${record.label}」装填 ${chk.count} 点${built.colorsUsed ? '（彩色）' : '（纯色）'}${built.groundShift ? ` · 贴地下移 ${built.groundShift.toFixed(3)}m` : ''}`,
    );
    return { ok: true, error: null, count: chk.count, stats: record.stats, gate: res.gate, warn };
  }


  /**
   * 认场景文件里的 location 主体：只登记标定记录，不装填点云。
   * 点云是**本地产物文件**（6–22MB），不进场景文件（与 HDRI 的「刷新即失」同一口径），
   * 读回场景后要点「场地资产」重选一次产物目录才回到视口 —— 这里如实提示，不静默丢。
   * @param {object} subject kind:'location' 主体
   * @returns {object} { ok, error, registered }
   */
  function adopt(subject) {
    if (!subject || subject.kind !== 'location') return { ok: false, error: '不是 location 主体', registered: false };
    const cg = validateCalibration(subject.calibration);
    if (!cg.ok) return { ok: false, error: `calibration 不合法：${cg.hard.join('；')}`, registered: false };
    clear();
    record = {
      label: subject.label ?? '场地',
      calibration: subject.calibration,
      gate: null,
      meta: null,
      stats: subject.stats ?? null,
      groundShift: 0,
      adopted: true,
    };
    say(`场地「${record.label}」标定记录已登记（点数 ${subject.stats?.points ?? 0}）：点云在本地产物文件里，进视口请点「场地资产」重选产物目录`);
    return { ok: true, error: null, registered: true };
  }

  /** 当前 location 主体（写进场景文件 subjects；没装填也没登记时给 null） */
  function subject() {
    if (!record) return null;
    const cal = record.calibration;
    const label = record.label ?? '场地';
    return {
      kind: 'location',
      id: `loc-${String(label).replace(/[^\w:.-]/g, '_')}`,
      label,
      calibration: cal,
      stats: record.stats ?? null,
      files: { meta: 'meta.json', points: 'points.ply', depth: 'depth.exr' },
      source: {
        type: 'manual',
        note: `MoGe ${record.meta?.model?.version ?? '?'} 全景产物（scale=${cal?.scale ?? 1}）`,
      },
    };
  }

  function setVisible(v) {
    shown = !!v;
    if (points) points.visible = shown;
    if (box) box.visible = shown && boxShown;
    return shown;
  }
  function setBoxVisible(v) {
    boxShown = !!v;
    if (box) box.visible = shown && boxShown;
    return boxShown;
  }
  function setPointSize(size) {
    const s = Number.isFinite(size) && size > 0 ? size : LOCATION_POINT_SIZE;
    pointSize = s;
    if (points) points.material.size = s;
    return s;
  }

  function info() {
    return {
      loaded: !!points,
      name: LOCATION_STAGE_NAME,
      boxName: LOCATION_BOX_NAME,
      visible: shown,
      boxVisible: boxShown,
      pointSize,
      points: points
        ? {
            isPoints: points.isPoints === true,
            vertexCount: points.geometry.getAttribute('position')?.count ?? 0,
            vertexColors: points.material.vertexColors === true,
            size: points.material.size,
            frustumCulled: points.frustumCulled === true,
            inScene: points.parent === scene,
            hasColorAttr: !!points.geometry.getAttribute('color'),
          }
        : null,
      box: box ? { inScene: box.parent === scene, visible: box.visible } : null,
      record,
    };
  }

  function dispose() {
    clear();
    record = null;
  }

  return {
    get active() {
      return !!points;
    },
    get calibration() {
      return record?.calibration ?? null;
    },
    get label() {
      return record?.label ?? '';
    },
    load,
    adopt,
    subject,
    clear,
    setVisible,
    setBoxVisible,
    setPointSize,
    info,
    dispose,
  };
}

