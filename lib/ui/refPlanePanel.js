/**
 * 参考图面板（Image Planes 的 UI）：上传 / 选中 / 挪位 / 转角 / 透明度 /
 * 正对相机（billboard）/ 朝向相机（对齐照片视角）/ 参考网格 / 删除 / 整层显隐。
 *
 * 面板只做「读 subject → 填控件」「控件事件 → planes.update」这两件事，
 * 所有场景写入都走 core/refPlanes.js 的 API —— 面板里不留第二份变换逻辑。
 */
import { MAX_SCENE_IMAGES } from '../pose/sceneFile.js';

const DEG = 180 / Math.PI;
const RAD = Math.PI / 180;

const fmtDeg = (v) => (Number.isFinite(v) ? Math.round(v * DEG * 100) / 100 : 0);
const fmtNum = (v, d = 3) => (Number.isFinite(v) ? Number(v.toFixed(d)) : 0);

/** File → dataURL（参考图内嵌进场景，存库 / 存文件都带得走） */
function readAsDataURL(file) {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onload = () => resolve(String(fr.result));
    fr.onerror = () => reject(new Error(fr.error?.message ?? '读取失败'));
    fr.readAsDataURL(file);
  });
}

/** 下拉框重建（保留当前选中） */
function fillSelect(sel, items, selectedId) {
  const keep = selectedId ?? sel.value;
  sel.innerHTML = '';
  items.forEach((s) => {
    const opt = document.createElement('option');
    opt.value = s.id;
    opt.textContent = `${s.label}${s.billboard ? ' ·正对' : ''}${s.src?.mode === 'file' ? ' ·文件' : ''}`;
    sel.appendChild(opt);
  });
  sel.value = items.some((s) => s.id === keep) ? keep : (items[items.length - 1]?.id ?? '');
}

/**
 * @param {object} env { root, planes, toast, getAnchor }
 *   planes: core/refPlanes.js 的 createRefPlanes 返回值
 *   getAnchor: () => {x,y,z} | null —— 当前角色脚下位置（「放到正面」用）
 * @returns {{ refresh: () => void }}
 */
export function createRefPlanePanel({ root, planes, toast, getAnchor }) {
  root.innerHTML = `
    <div class="ref-head">
      <span class="ref-title">参考图（描图板）</span>
      <span class="ref-meta" id="refCount">0 张</span>
    </div>
    <div class="ref-head">
      <select id="refSel" title="选择要编辑的参考图平面"></select>
      <input type="file" id="refFile" accept="image/*" hidden />
      <button id="refUpload" title="上传本地图片作为参考图平面（内嵌进场景，存姿势库时一起存）">上传</button>
      <button id="refFront" title="搬到角色正前方并朝向当前相机：描图起点">放到正面</button>
    </div>
    <div class="ref-grid">
      <label>X<input id="refX" type="number" step="0.1" /></label>
      <label>Y（高）<input id="refY" type="number" step="0.1" /></label>
      <label>Z<input id="refZ" type="number" step="0.1" /></label>
      <label>高度(米)<input id="refH" type="number" step="0.1" min="0.1" /></label>
      <label>宽/高<input id="refAspect" type="number" step="0.05" min="0.05" /></label>
      <label>不透明度<input id="refOpacity" type="number" step="0.05" min="0" max="1" /></label>
      <label>旋转X(度)<input id="refRX" type="number" step="1" /></label>
      <label>旋转Y(度)<input id="refRY" type="number" step="1" /></label>
      <label>旋转Z(度)<input id="refRZ" type="number" step="1" /></label>
    </div>
    <div class="ref-head">
      <label class="ref-check"><input type="checkbox" id="refBillboard" />正对相机</label>
      <label class="ref-check"><input type="checkbox" id="refGrid" />参考网格</label>
      <button id="refAim" title="让平面朝向当前相机（对齐照片视角，退出正对相机模式）">朝向相机</button>
      <button id="refDel" title="删除当前参考图平面">删除</button>
    </div>
    <div class="ref-head">
      <label class="ref-check"><input type="checkbox" id="refAllVisible" checked />显示全部</label>
      <span class="ref-meta" id="refMeta"></span>
    </div>`;

  const $ = (id) => root.querySelector(`#${id}`);
  const sel = $('refSel');
  const fileInput = $('refFile');
  const meta = $('refMeta');
  const countEl = $('refCount');
  const fields = {
    x: $('refX'),
    y: $('refY'),
    z: $('refZ'),
    h: $('refH'),
    aspect: $('refAspect'),
    opacity: $('refOpacity'),
    rx: $('refRX'),
    ry: $('refRY'),
    rz: $('refRZ'),
    billboard: $('refBillboard'),
    grid: $('refGrid'),
    allVisible: $('refAllVisible'),
  };

  /* 当前编辑对象：下拉框的值失效（平面被场景套用 / 脚本换过）时回落到运行时选中项，
     别让「面板还指着那张已不存在的图」变成静默失败 */
  const curId = () => (planes.get(sel.value) ? sel.value : planes.selectedId);

  /** 用 subject 回填控件（不触发事件，避免回填写回场景） */
  function fill(s) {
    if (!s) {
      Object.values(fields).forEach((el) => {
        if (!el) return;
        if (el.type === 'checkbox') el.checked = false;
        else el.value = '';
        if (el.tagName === 'INPUT' || el.tagName === 'SELECT') el.disabled = true;
      });
      fields.allVisible.disabled = false;
      fields.allVisible.checked = planes.allVisible;
      meta.textContent = '没有参考图';
      return;
    }
    Object.values(fields).forEach((el) => el && (el.disabled = el !== fields.allVisible));
    const [x, y, z] = s.transform.position;
    const [rx, ry, rz] = s.transform.rotation;
    fields.x.value = fmtNum(x);
    fields.y.value = fmtNum(y);
    fields.z.value = fmtNum(z);
    fields.h.value = fmtNum(s.transform.scale);
    fields.aspect.value = fmtNum(s.aspect, 2);
    fields.opacity.value = fmtNum(s.opacity, 2);
    fields.rx.value = fmtDeg(rx);
    fields.ry.value = fmtDeg(ry);
    fields.rz.value = fmtDeg(rz);
    fields.billboard.checked = !!s.billboard;
    fields.grid.checked = planes.gridVisible;
    fields.allVisible.checked = planes.allVisible;
    meta.textContent = `${s.src?.mode === 'data' ? '内嵌' : '文件'} · ${Math.round((s.src?.value?.length ?? 0) / 1024)}KB`;
  }

  function refresh() {
    const items = planes.list();
    fillSelect(sel, items, planes.selectedId);
    countEl.textContent = `${items.length} / ${MAX_SCENE_IMAGES} 张`;
    fill(items.find((s) => s.id === sel.value) ?? null);
  }

  const num = (v, fallback) => (Number.isFinite(Number(v)) && String(v).trim() !== '' ? Number(v) : fallback);

  /** 控件当前值 → 完整 transform（旋转控件是度数，落地是弧度） */
  function transformFromFields(s) {
    return {
      position: [
        num(fields.x.value, s.transform.position[0]),
        num(fields.y.value, s.transform.position[1]),
        num(fields.z.value, s.transform.position[2]),
      ],
      rotation: [
        num(fields.rx.value, s.transform.rotation[0] * DEG) * RAD,
        num(fields.ry.value, s.transform.rotation[1] * DEG) * RAD,
        num(fields.rz.value, s.transform.rotation[2] * DEG) * RAD,
      ],
      scale: Math.max(0.05, num(fields.h.value, s.transform.scale)),
    };
  }

  /** 控件 → 场景：交一项变化并回填（平面不存在就重建列表，不静默失败） */
  function submit(partial, { relist = true } = {}) {
    const id = curId();
    if (!id) {
      toast('先上传一张参考图');
      return false;
    }
    if (!planes.update(id, partial)) {
      refresh();
      return false;
    }
    if (relist) refresh();
    return true;
  }

  const curSubject = () => planes.get(curId()) ?? null;

  /** 数值控件：打字时实时预览（不重建列表），松手时定值 */
  const NUM_FIELDS = [
    ['x', () => ({ transform: transformFromFields(curSubject()) })],
    ['y', () => ({ transform: transformFromFields(curSubject()) })],
    ['z', () => ({ transform: transformFromFields(curSubject()) })],
    ['h', () => ({ transform: transformFromFields(curSubject()) })],
    ['rx', () => ({ transform: transformFromFields(curSubject()) })],
    ['ry', () => ({ transform: transformFromFields(curSubject()) })],
    ['rz', () => ({ transform: transformFromFields(curSubject()) })],
    ['aspect', () => ({ aspect: Math.max(0.05, num(fields.aspect.value, 1)) })],
    ['opacity', () => ({ opacity: Math.min(1, Math.max(0, num(fields.opacity.value, 1))) })],
  ];
  for (const [key, make] of NUM_FIELDS) {
    const el = fields[key];
    el.addEventListener('input', () => {
      if (!curSubject()) return;
      submit(make(), { relist: false });
    });
    el.addEventListener('change', () => submit(make()));
  }

  sel.addEventListener('change', () => {
    planes.select(sel.value);
    refresh();
  });

  $('refUpload').addEventListener('click', () => fileInput.click());

  fileInput.addEventListener('change', async () => {
    const f = fileInput.files?.[0];
    fileInput.value = ''; // 允许同一个文件连选两次
    if (!f) return;
    if (!f.type.startsWith('image/')) return toast(`「${f.name}」不是图片`);
    if (planes.count() >= MAX_SCENE_IMAGES) {
      return toast(`参考图上限 ${MAX_SCENE_IMAGES} 张，先删一张`);
    }
    if (f.size > planes.MAX_IMAGE_BYTES) {
      return toast(
        `「${f.name}」${(f.size / 1048576).toFixed(1)}MB 超过 ${(planes.MAX_IMAGE_BYTES / 1048576).toFixed(1)}MB，先压缩`,
      );
    }
    toast(`正在解码「${f.name}」…`);
    let dataUrl;
    try {
      dataUrl = await readAsDataURL(f);
    } catch (err) {
      return toast(`读取失败：${err.message}`);
    }
    const anchor = getAnchor?.() ?? { x: 0, y: 0, z: 0 };
    const r = await planes.add({
      label: f.name.replace(/\.[^.]+$/, '') || '参考图',
      src: { mode: 'data', value: dataUrl },
      /* 默认摆在角色正前方、半透明：一进来就能对着描 */
      transform: { position: [anchor.x, anchor.y + 1.1, anchor.z + 1.2], rotation: [0, 0, 0], scale: 2.2 },
      opacity: 0.65,
    });
    if (!r.ok) return toast(r.error);
    planes.setAimToCamera();
    refresh();
    toast(`已加上参考图「${f.name}」（内嵌 ${(dataUrl.length / 1024).toFixed(0)}KB）`);
  });

  $('refFront').addEventListener('click', () => {
    const s = curSubject();
    if (!s) return toast('先上传一张参考图');
    const anchor = getAnchor?.() ?? { x: 0, y: 0, z: 0 };
    submit({
      transform: {
        position: [anchor.x, anchor.y + s.transform.scale / 2, anchor.z + 1.2],
        rotation: s.transform.rotation,
        scale: s.transform.scale,
      },
    });
    planes.setAimToCamera();
    refresh();
    toast('参考图已搬到角色正前方并朝向相机');
  });

  fields.billboard.addEventListener('change', () => {
    if (fields.billboard.checked) planes.setAimToCamera(); // 进 billboard 先对齐一次现视角
    submit({ billboard: fields.billboard.checked });
  });

  fields.grid.addEventListener('change', () => {
    planes.setGridVisible(fields.grid.checked);
  });

  fields.allVisible.addEventListener('change', () => {
    planes.setVisibleAll(fields.allVisible.checked);
    toast(fields.allVisible.checked ? '显示参考图' : '已隐藏全部参考图（导出图本来就不含它）');
  });

  $('refAim').addEventListener('click', () => {
    if (!curSubject()) return toast('先上传一张参考图');
    planes.select(curId());
    const rot = planes.setAimToCamera();
    refresh();
    if (rot) toast(`已朝向相机：${rot.map((r) => fmtDeg(r) + '°').join(' / ')}`);
  });

  $('refDel').addEventListener('click', () => {
    const id = curId();
    if (!id) return toast('没有可删除的参考图');
    planes.remove(id);
    refresh();
    toast('已删除参考图（贴图已释放）');
  });

  refresh();
  return { refresh };
}

