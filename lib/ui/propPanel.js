/**
 * 物体面板（PropPanel）：场景文件 v2 里 `kind:'prop'` 主体的 UI 视图。
 *
 * 只负责「摆」：选道具 → 生成 → 改位置/朝向/缩放 → 挂到骨骼 → 删除。
 * 道具定义与贴地规则全在 src/core/propKit.js + src/core/props.js，
 * 面板不复制任何几何知识 —— 面板里能摆的物体，脚本读场景文件时也一定读得懂。
 *
 * 两条容易踩的坑，都写进 UI 文案而不是藏在代码注释里：
 *  · 挂到骨骼上的物体**跟着骨骼走**，位置由姿势决定，所以位置输入框要禁用（改也白改）；
 *  · 自由摆放的物体默认贴地，「离地高度」给了精确值就按精确值放（摆「站在椅子上」要用）。
 *
 * 面板展开时 3D 视口里也能直接点选 / 拖拽物体（src/core/propPick.js）：
 * 点一下就等于在「当前物体」下拉框里选中它，拖拽 = 改位置，面板输入框跟着同步。
 */
import { listPropOptions, propSpec, validatePropSubject } from '../core/propKit.js';

/** 朝向滑块范围（度） */
const DEG = 180;
const rad = (d) => (d * Math.PI) / 180;
const deg = (r) => (r * 180) / Math.PI;
const num = (v, fallback = 0) => (Number.isFinite(Number(v)) ? Number(v) : fallback);

/**
 * @param {object} p
 * @param {HTMLElement} p.root 面板容器（index.html 的 #propPanel）
 * @param {ReturnType<import('../core/props.js').createPropRuntime>} p.props 道具运行时
 * @param {()=>THREE.Object3D|null} [p.getHips] 当前活动骨架（挂点用）
 * @param {()=>Array<{x,z,w,d}>} [p.getCharacterFootprints] 场上素体的占地：「添加」要落在人旁边的空位上
 * @param {(msg:string)=>void} [p.toast]
 * @param {(mode:'translate'|'rotate'|'scale')=>void} [p.onGizmoMode] 面板上切了 3D 变换模式
 * @param {(p:{side,gesture,curl,spread})=>void} [p.onGripPose] 握进手里后落手部手势（挂点在宿主那边的控制器）
 */
export function createPropPanel({ root, props, getHips = () => null, getCharacterFootprints = () => [], toast = () => {}, onGizmoMode = null, onGripPose = null }) {
  /* 提示统一走 say：接线方（ui/controls.js）传的是 (msg)=>void 函数，这里同时兼容传 toast 对象的写法 */
  const say = (msg) => (typeof toast?.show === 'function' ? toast.show(msg) : toast(msg));
  root.innerHTML = `
    <div class="prop-head">
      <span class="prop-title">物体</span>
      <select id="propSel" title="内置道具（程序化几何，离线可用）+ 本地 GLB 道具（public/models/props/index.json 登记）"></select>
      <button id="btnPropAdd" title="在场上生成这个道具：落在人旁边的空位上，贴地，不压人也不叠在已有道具上">添加</button>
    </div>
    <div class="prop-row">
      <select id="propListSel" title="当前场上的物体（选中后可改变换 / 删除）"></select>
      <button id="btnPropDel" title="删除选中物体">删除</button>
      <button id="btnPropClear" title="删除全部物体">清空</button>
    </div>
    <div class="prop-row prop-modes">
      <button id="btnPropModeMove" class="seg active" data-gizmo-mode="translate" title="移动 gizmo：拖 X / Y / Z 轴（等价于直接拖物体；挂点物体请先「取下」）">移动</button>
      <button id="btnPropModeRot" class="seg" data-gizmo-mode="rotate" title="旋转 gizmo：三个环分别绕 X / Y / Z 转 —— 绕 Y = 朝向（等价于 Alt + 拖物体），X / Z 就是俯仰与横滚（把弓斜过来靠它）">旋转</button>
      <button id="btnPropModeScale" class="seg" data-gizmo-mode="scale" title="缩放 gizmo：等比缩放（等价于 Ctrl+Shift + 拖物体）">缩放</button>
    </div>
    <div class="prop-grid">
      <label>X<input id="propX" type="number" step="0.05" value="0" /></label>
      <label>Z<input id="propZ" type="number" step="0.05" value="0" /></label>
      <label>离地<input id="propY" type="number" step="0.05" value="0" /></label>
      <label>转X°<input id="propRotX" type="number" step="5" min="-180" max="180" value="0" title="绕物体自身 X 轴（俯仰）：把弓 / 剑斜过来靠它" /></label>
      <label>转Y°<input id="propRot" type="number" step="5" min="-180" max="180" value="0" title="绕物体自身 Y 轴（朝向 / 偏航）" /></label>
      <label>转Z°<input id="propRotZ" type="number" step="5" min="-180" max="180" value="0" title="绕物体自身 Z 轴（横滚）：绕自身长轴的倾斜" /></label>
      <label>缩放<input id="propScale" type="number" step="0.1" min="0.1" max="6" value="1" /></label>
    </div>
    <div class="prop-row">
      <select id="propBoneSel" title="把选中物体挂到某根骨骼上：物体从此跟着这个人的姿势一起动"></select>
      <button id="btnPropAttach" title="把选中物体挂到上面选中的骨骼（保持当前位置）">挂到骨骼</button>
      <button id="btnPropDetach" title="把选中物体从骨骼上取下来（回到自由摆放）">取下</button>
    </div>
    <div class="prop-meta" id="propMeta"></div>
  `;

  const $ = (id) => root.querySelector('#' + id);
  const propSel = $('propSel');
  const listSel = $('propListSel');
  const boneSel = $('propBoneSel');
  const meta = $('propMeta');
  const inputs = {
    x: $('propX'),
    z: $('propZ'),
    y: $('propY'),
    rotX: $('propRotX'),
    rot: $('propRot'), // 保留 id：文档 / 老测试按「朝向」找它，语义 = 绕自身 Y
    rotZ: $('propRotZ'),
    scale: $('propScale'),
  };

  /* ── 3D 变换模式（gizmo 三档）：面板是唯一入口，main.js 收到回调用它切 gizmo ── */
  const GIZMO_MODES = ['translate', 'rotate', 'scale'];
  const modeBtns = [...root.querySelectorAll('[data-gizmo-mode]')];
  let gizmoMode = 'translate';
  function setGizmoMode(next) {
    if (!GIZMO_MODES.includes(next)) return gizmoMode;
    gizmoMode = next;
    for (const b of modeBtns) b.classList.toggle('active', b.dataset.gizmoMode === next);
    if (typeof onGizmoMode === 'function') onGizmoMode(next);
    return gizmoMode;
  }
  for (const b of modeBtns) b.addEventListener('click', () => setGizmoMode(b.dataset.gizmoMode));

  let selected = null;
  /** syncInputs 最后写进「离地」框的字符串：用来判断用户到底动没动这个框
      （框里是 toFixed(2) 的显示值，拿它和精确位置比会永远判成「改过」） */
  let lastSyncedY = null;

  /** 下拉框重建（GLB 注册表是异步拉到的，拉到后要再刷一次） */
  function refreshPropSel() {
    const prev = propSel.value;
    propSel.innerHTML = '';
    for (const o of props.options()) {
      const opt = document.createElement('option');
      opt.value = o.propKey;
      opt.textContent = o.source === 'glb' ? `${o.label}（GLB）` : o.label;
      propSel.appendChild(opt);
    }
    if (propSel.querySelector(`option[value="${prev}"]`)) propSel.value = prev;
  }

  function refreshListSel() {
    const prev = listSel.value;
    listSel.innerHTML = '';
    for (const s of props.list()) {
      const opt = document.createElement('option');
      opt.value = s.id;
      opt.textContent = `${s.label}${s.attached ? `（挂在 ${s.bone}）` : ''}`;
      listSel.appendChild(opt);
    }
    if (listSel.querySelector(`option[value="${prev}"]`)) listSel.value = prev;
    else selected = props.list()[0]?.id ?? null;
    if (!listSel.value && selected) listSel.value = selected;
    syncInputs();
  }

  /** 骨骼下拉：跟着「当前活动的人」变（切换素体 / 切换活动角色后要重刷） */
  function refreshBoneSel() {
    const prev = boneSel.value;
    boneSel.innerHTML = '';
    for (const name of props.boneListOf(getHips())) {
      const opt = document.createElement('option');
      opt.value = name;
      opt.textContent = name;
      boneSel.appendChild(opt);
    }
    if (boneSel.querySelector(`option[value="${prev}"]`)) boneSel.value = prev;
  }

  /** 把场上物体的变换写进输入框（挂在骨骼上的位置由姿势决定 → 禁用位置输入） */
  function syncInputs() {
    const s = props.list().find((x) => x.id === selected) ?? null;
    const free = s && !s.attached;
    for (const el of Object.values(inputs)) el.disabled = !s;
    for (const el of [inputs.x, inputs.z, inputs.y]) el.disabled = !free;
    if (!s) {
      meta.textContent = props.count ? '' : '场上还没有物体：选一个道具点「添加」（3D 里点一下物体也能选中）';
      return;
    }
    inputs.x.value = s.position[0].toFixed(2);
    inputs.z.value = s.position[2].toFixed(2);
    inputs.y.value = s.position[1].toFixed(2);
    lastSyncedY = inputs.y.value;
    /* 三个角度都是**物体自身**的 Euler（自由物体 == 世界；挂点物体 == 相对骨骼） */
    const rot = s.rotation ?? [0, s.rotationY ?? 0, 0];
    inputs.rotX.value = Math.round(deg(rot[0]));
    inputs.rot.value = Math.round(deg(rot[1]));
    inputs.rotZ.value = Math.round(deg(rot[2]));
    inputs.scale.value = s.scale.toFixed(2);
    meta.textContent = s.attached
      ? `${s.label}：挂在 ${s.bone} 上，位置随姿势变化（位置输入已禁用；三个角度是相对骨骼的）· 3D 里拖它 = 从骨骼上取下；Alt 拖 = 原地转，Ctrl 拖 = 原地缩放，双击 = 换档`
      : `${s.label}：自由摆放（离地高度 0 = 贴地）· 3D：拖 = 移动，Shift = 上下，Alt = 转朝向，Ctrl = 缩放，双击物体 = 换档；倾斜用 转X / 转Z 或旋转 gizmo`;
  }

  /** 输入 → 写回物体（输入框改变即生效，无需「应用」按钮） */
  function applyInputs() {
    if (!selected) return;
    const s = props.list().find((x) => x.id === selected);
    if (!s) return;
    const scale = Math.min(6, Math.max(0.1, num(inputs.scale.value, 1)));
    /* 「改完要不要放回地面」看**物体此刻是不是踩着地**，不看「离地输入 == 0」：
       贴地物体的原点 y 是 GROUND_Y（-0.01）而不是 0，按数值判会永远判成离地，
       于是转个倾斜角就沉进地板（实测 -0.13m）。
       但只要用户**动了离地框**（比如填 0.6 把它抬起来），就按他填的来，不许贴回去 */
    const yInput = num(inputs.y.value, 0);
    const heightEdited = lastSyncedY === null ? true : inputs.y.value !== lastSyncedY;
    const keepGrounded = !s.attached && props.isGrounded?.(selected) === true;
    const res = props.setTransform(selected, {
      position: s.attached ? null : [num(inputs.x.value, 0), yInput, num(inputs.z.value, 0)],
      /* 三轴都写：挂点物体的角度是相对骨骼的（局部），自由物体就是世界角 */
      rotation: [
        rad(num(inputs.rotX.value, 0)),
        rad(num(inputs.rot.value, 0)),
        rad(num(inputs.rotZ.value, 0)),
      ],
      scale,
      /* 挂在骨骼上的物体不贴地（贴地会把它从手里拽回地面）；
         离地框填 0 = 明确要求贴地（老手感），没动过框就沿用「原来踩着地就继续踩着」 */
      ground: !s.attached && (Math.abs(yInput) < 1e-9 || (!heightEdited && keepGrounded)),
    });
    if (!res.ok) say(res.error);
    syncInputs();
  }

  const selectId = (id) => {
    selected = id;
    listSel.value = id;
    syncInputs();
  };

  $('btnPropAdd').addEventListener('click', async () => {
    const propKey = propSel.value;
    if (!propKey) return say('先选一个道具');
    const spec = propSpec(propKey, props.registry);
    if (!spec) return say(`道具定义不存在：${propKey}`);
    const hips = getHips();
    /* 不传真 scale：让 addProp 用道具出厂缩放（弓 0.5 = 弓梢间 0.6m，其它道具 1）。
       这里以前写死 scale: 1，把「弓出厂 0.5」静默吃掉 —— 1.2m 的半圆摆在腰边，
       怎么握都扫到身体。
       落点也不写死 [0,0,1.2]：以前两件道具都落在同一格，第二件直接叠在第一件与人身上。 */
    const res = await props.addProp({
      propKey,
      ground: true,
      hips,
      place: 'free',
      avoid: getCharacterFootprints(),
    });
    if (!res.ok) return say(`添加失败：${res.error}`);
    (res.warnings ?? []).forEach((w) => say(w));
    refreshListSel();
    selectId(res.id);
    const seat = spec.seatY ? ` · 坐面高 ${(spec.seatY * res.transform.scale).toFixed(2)}m` : '';
    say(`已添加${res.label}（缩放 ${res.transform.scale.toFixed(2)}）${seat}`);
  });

  $('btnPropDel').addEventListener('click', () => {
    if (!selected) return say('先选中一个物体');
    props.removeProp(selected);
    selected = null;
    refreshListSel();
    say('已删除物体');
  });

  $('btnPropClear').addEventListener('click', () => {
    if (!props.count) return say('场上没有物体');
    props.clearAll();
    selected = null;
    refreshListSel();
    say('已清空全部物体');
  });

  $('btnPropAttach').addEventListener('click', () => {
    if (!selected) return say('先选中一个物体');
    const bone = boneSel.value;
    if (!bone) return say('先选一根骨骼（场上没有骨架时挂不了）');
    const hips = getHips();
    /* 手骨 + 长柄道具走握姿那条路：拳头中心定握点、柄穿过手掌、净空检查把柄推离身体；
       其它挂点（腰 / 头 / 背）照旧 defaultAttachLocal，不硬塞握姿 */
    const res = props.attachGrip
      ? props.attachGrip({ id: selected, hips, bone })
      : props.attachToBone({ id: selected, hips, bone, ...props.defaultAttachLocal(bone) });
    if (!res.ok) return say(res.error);
    if (res.grip && res.side) onGripPose?.({ side: res.side, gesture: res.grip.gesture, curl: res.grip.curl, spread: res.grip.spread });
    /* 双手持械：另一只手也搭在柄上时同样要合上手指（不然杆是从摊开的手掌里穿过去的） */
    if (res.secondGrip) onGripPose?.(res.secondGrip);
    /* 弓的拉弓手也要出声：钩弦手势落在另一只手上，手指钩住弦、拇指放松（不是握拳） */
    if (res.drawPose) onGripPose?.(res.drawPose);
    (res.warnings ?? []).forEach((w) => say(w));
    refreshListSel();
    say(res.grip && res.side
      ? (res.drawPose
        ? `已握进 ${res.bone}：弓面照「握弓手 ↔ 拉弓手」这条线摆，${res.drawPose.side === 'Left' ? '左' : '右'}手钩住弦`
        : `已握进 ${res.bone}：柄穿过拳头、指头围住它`)
      : `已挂到 ${res.bone}：这个人换姿势，物体会跟着动`);
  });

  $('btnPropDetach').addEventListener('click', () => {
    if (!selected) return say('先选中一个物体');
    const res = props.detach(selected);
    if (!res.ok) return say(res.error);
    props.setTransform(selected, { position: [0, 0, 1.2], ground: true });
    refreshListSel();
    say('已取下，改为自由摆放');
  });

  listSel.addEventListener('change', () => selectId(listSel.value));
  for (const el of Object.values(inputs)) {
    el.addEventListener('change', applyInputs);
    el.addEventListener('input', () => {});
  }
  /* 输入框里直接敲数字时按 Enter 立即生效（数字框的 change 要等失焦） */
  for (const el of Object.values(inputs)) el.addEventListener('keydown', (e) => { if (e.key === 'Enter') applyInputs(); });

  refreshPropSel();
  refreshListSel();
  refreshBoneSel();

  return {
    /** 切换素体 / 切换活动角色 / GLB 注册表到货后调用 */
    refresh() {
      refreshPropSel();
      refreshListSel();
      refreshBoneSel();
    },
    select: selectId,
    /** 面板三档：移动 / 旋转 / 缩放（改它同时会把回调发给 main.js 的 gizmo） */
    setGizmoMode,
    get gizmoMode() {
      return gizmoMode;
    },
    get selected() {
      return selected;
    },
    get list() {
      return props.list();
    },
  };
}

/** 面板外的「存场景 / 读场景」也要判文件内容，故把校验函数一并导出 */
export { validatePropSubject, listPropOptions };

