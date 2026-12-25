/**
 * 手部手势面板（与身材形变面板同一套 UI 骨架结构）。
 *
 * 面板只管「控件 ↔ 手势参数」，换算与落骨都在 src/pose/handPoses.js +
 * poseController.applyHandPose —— 轴与符号口径只有这一份，别在 UI 里再写一次角度。
 *
 * 三件控件干三件事：
 *  · 一键手势：发 key，表里的屈 / 展 / 掌向一次落骨；
 *  · 逐指滑杆：屈与展收按 0..1 分给该指的各节骨 —— 四指落 local Z / local Y，
 *    拇指落 local X / local Y（拇指的轴向与四指不同，见 handPoses.HAND_AXES.Thumb）；
 *  · 掌向滑杆 + 掌向按钮：腕骨 local X（翻掌 tilt）与 local Z（左右 tilt roll）。
 * 缺指骨架（程序化素体没有手指骨）：滑杆禁用并把「为什么不可用」说出来。
 */
import {
  HAND_FINGERS,
  PALM_FACES,
  PALM_TILT_RANGE,
  PALM_ROLL_RANGE,
  gestureBoneEulers,
  handAxesFor,
  handBoneEulers,
  listGestures,
} from '../pose/handPoses.js';

const FINGER_LABELS = { Thumb: '拇指', Index: '食指', Middle: '中指', Ring: '无名指', Pinky: '小指' };
/** 滑杆 title 的轴向说法：拇指与四指不同轴（口径只在 handPoses.HAND_AXES 里，UI 不再写死） */
const axisHint = (finger) => {
  const a = handAxesFor(finger);
  return `屈 = local ${a.curl.axis}（0..1 分给各节），展 = local ${a.spread.axis}（只落在指根）`;
};
const pct = (v) => `${Math.round((Number(v) || 0) * 100)}%`;
const degText = (v) => `${Math.round(Number(v) || 0)}°`;

/** 手势表给值的人话描述（按钮 title：不点按钮也能看清每指给多少） */
const describeCurl = (curl) =>
  typeof curl === 'number'
    ? pct(curl)
    : HAND_FINGERS.map((f) => `${FINGER_LABELS[f] ?? f} ${pct(curl?.[f] ?? 0)}`).join(' / ');
const describeSpread = (spread) =>
  spread == null || typeof spread === 'number'
    ? pct(spread ?? 0)
    : HAND_FINGERS.map((f) => `${FINGER_LABELS[f] ?? f} ${pct(spread?.[f] ?? 0)}`).join(' / ');

/**
 * 挂载面板（宿主 `<aside id="handPanel">` 由 index.html 提供）。
 * @param {object} o { root, btn, getController: () => PoseController|null, toast }
 * @returns {object|null} panel：{ refresh(), applyGesture(key), setParams(params), reset(), state(), side }
 */
export function mountHandPanel({ root, btn = null, getController = () => null, toast = () => {} }) {
  if (!root) return null;

  root.innerHTML = `
    <div class="hand-head">
      <span class="hand-title">手部手势（指骨 + 掌向）</span>
      <button id="handReset" title="手骨回到绑定姿态：只动手，身体姿态照旧不动">复位</button>
    </div>
    <div class="hand-side" id="handSide"></div>
    <div class="hand-gestures" id="handGestures"></div>
    <div class="hand-sliders" id="handSliders"></div>
    <pre class="hand-meta" id="handMeta"></pre>`;

  const $ = (id) => root.querySelector(`#${id}`);
  const sideEl = $('handSide');
  const gesturesEl = $('handGestures');
  const slidersEl = $('handSliders');
  const metaEl = $('handMeta');
  const resetBtn = $('handReset');

  /** 编辑侧：'Left' | 'Right' | 'both'（both = 两侧同值写，读数以左手为准） */
  let side = 'Left';
  /** 滑杆句柄：curl / spread 按指名各一支，palmTilt / palmRoll 各一支 */
  const sliders = { curl: {}, spread: {}, palmTilt: null, palmRoll: null };
  /** 一次拖动只记一个撤销点：连续拖动不该塞进 50 条 history */
  let undoOpened = false;


  /* ── 侧选（左手 / 右手 / 双手）── */
  for (const opt of [{ key: 'Left', label: '左手' }, { key: 'Right', label: '右手' }, { key: 'both', label: '双手' }]) {
    const b = document.createElement('button');
    b.textContent = opt.label;
    b.dataset.side = opt.key;
    b.title = opt.key === 'both' ? '滑杆与手势两侧一起写（读数以左手为准）' : '只改这一侧的手骨';
    b.addEventListener('click', () => {
      side = opt.key;
      paintSide();
      refresh();
    });
    sideEl.appendChild(b);
  }
  function paintSide() {
    for (const b of sideEl.children) b.classList.toggle('active', b.dataset.side === side);
  }
  paintSide();

  /* ── 一键手势：按 group 成组（手掌 / 握 / 指 / 掌向）── */
  const groups = [...new Set(listGestures().map((g) => g.group))];
  for (const group of groups) {
    const head = document.createElement('div');
    head.className = 'hand-group';
    head.textContent = group;
    gesturesEl.appendChild(head);
    for (const g of listGestures().filter((i) => i.group === group)) {
      const b = document.createElement('button');
      b.textContent = g.label;
      b.dataset.gesture = g.key;
      b.title = `${g.label}：屈 ${describeCurl(g.curl)}｜展 ${describeSpread(g.spread)}｜掌向 ${g.palm ? PALM_FACES[g.palm]?.label ?? g.palm : '不动'}`;
      b.addEventListener('click', () => applyGesture(g.key));
      gesturesEl.appendChild(b);
    }
  }

  /** 一支滑杆（kind + id）：值写进 DOM，拖动经 scheduleApply 落骨；fmt = 读数格式 */
  function makeRange(kind, id, min, max, step, fmt = pct) {
    const input = document.createElement('input');
    input.type = 'range';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(min);
    input.dataset.kind = kind;
    input.dataset.id = id;
    const out = document.createElement('span');
    out.className = 'hand-pct';
    out.textContent = fmt(Number(min));
    input.addEventListener('input', () => {
      out.textContent = fmt(Number(input.value));
      scheduleApply();
    });
    /* 松手 / 键盘改完 = 撤销点收口：下一次交互另开一条 history */
    input.addEventListener('change', () => {
      undoOpened = false;
    });
    return { input, out, fmt };
  }

  /* ── 逐指滑杆：屈（弯向掌心）+ 展收（离手心中线）── */
  const fingerHead = document.createElement('div');
  fingerHead.className = 'hand-group';
  fingerHead.textContent = '逐指（0 = 伸直，1 = 满屈）';
  slidersEl.appendChild(fingerHead);
  for (const finger of HAND_FINGERS) {
    const row = document.createElement('div');
    row.className = 'hand-row';
    const name = document.createElement('span');
    name.className = 'hand-name';
    name.textContent = FINGER_LABELS[finger] ?? finger;
    name.title = `${FINGER_LABELS[finger] ?? finger}：前一根滑杆 = 屈、后一根 = 展收 —— ${axisHint(finger)}`;
    const curl = makeRange('curl', finger, 0, 1, 0.02);
    const spread = makeRange('spread', finger, 0, 1, 0.02);
    row.append(name, curl.input, curl.out, spread.input, spread.out);
    slidersEl.appendChild(row);
    sliders.curl[finger] = curl;
    sliders.spread[finger] = spread;
  }

  /* ── 掌向：腕骨的翻掌 tilt（local X）/ roll（local Z）+ 六个掌向档 ── */
  const palmHead = document.createElement('div');
  palmHead.className = 'hand-group';
  palmHead.textContent = '掌向（腕骨翻掌）';
  slidersEl.appendChild(palmHead);
  sliders.palmTilt = makeRange('palmTilt', 'palmTilt', PALM_TILT_RANGE[0], PALM_TILT_RANGE[1], 5, degText);
  sliders.palmRoll = makeRange('palmRoll', 'palmRoll', PALM_ROLL_RANGE[0], PALM_ROLL_RANGE[1], 5, degText);
  const tiltRow = document.createElement('div');
  tiltRow.className = 'hand-row';
  const tiltName = document.createElement('span');
  tiltName.className = 'hand-name';
  tiltName.textContent = '翻掌 tilt';
  tiltName.title = '绕腕骨 local X：−90 = 掌心朝人物前方、+90 = 手背朝前、±180 = 掌心朝上';
  tiltRow.append(tiltName, sliders.palmTilt.input, sliders.palmTilt.out);
  slidersEl.appendChild(tiltRow);
  const rollRow = document.createElement('div');
  rollRow.className = 'hand-row';
  const rollName = document.createElement('span');
  rollName.className = 'hand-name';
  rollName.textContent = '翻掌 roll';
  rollName.title = '绕腕骨 local Z：+90 = 掌心朝外（离身）、−90 = 掌心朝内（朝身）';
  rollRow.append(rollName, sliders.palmRoll.input, sliders.palmRoll.out);
  slidersEl.appendChild(rollRow);

  /* ── 掌向六档（PALM_FACES 同一张表）── */
  const facesEl = document.createElement('div');
  facesEl.className = 'hand-faces';
  for (const [key, face] of Object.entries(PALM_FACES)) {
    const b = document.createElement('button');
    b.textContent = face.label;
    b.dataset.palm = key;
    b.title = `${face.label}：Hand 局部 [X,Y,Z] = [${face.euler.join(', ')}]°（在现有翻掌角上叠加滑杆值）`;
    b.addEventListener('click', () => applyShape({ palm: key }, '掌向'));
    facesEl.appendChild(b);
  }
  slidersEl.appendChild(facesEl);

  /** 滑杆当前值 → 手势参数（0 值不写：缺省该侧不该把别侧的手骨抹平） */
  function collect() {
    const out = { curl: {}, spread: {} };
    for (const finger of HAND_FINGERS) {
      out.curl[finger] = Number(sliders.curl[finger].input.value) || 0;
      out.spread[finger] = Number(sliders.spread[finger].input.value) || 0;
    }
    out.palmTilt = Number(sliders.palmTilt.input.value) || 0;
    out.palmRoll = Number(sliders.palmRoll.input.value) || 0;
    return out;
  }

  /** 一次落骨：参数 → 逐骨局部欧拉 → controller.applyHandPose（不回绑定、不接地、不解穿） */
  function applyShape(extra = {}, label = '手部手势') {
    const cc = getController();
    if (!cc) {
      toast('当前角色还没有装载好（装好后可摆手势）');
      return null;
    }
    const p = collect();
    const shape = handBoneEulers({
      side,
      curl: p.curl,
      spread: p.spread,
      palm: extra.palm ?? null,
      palmTilt: p.palmTilt,
      palmRoll: p.palmRoll,
    });
    /* 一串拖动只开一个撤销点：第一次落骨前先记下「拖动之前」的姿态，之后都归到这同一步 */
    if (!undoOpened) {
      cc.history?.pushUndo?.();
      undoOpened = true;
    }
    const res = cc.applyHandPose(shape, { history: false, label });
    if (res.missing.length) toast(`${label}：这副骨架缺 ${res.missing.length} 根手骨（只写了 ${res.applied.length} 根）`);
    else if (res.hits?.length) toast(`${label}：越界 ${res.hits.length} 根已拉回（最大 ${res.maxOverDeg}°）`);
    paintMeta(res);
    return res;
  }

  /** 一键手势：表里的屈 / 展 / 掌向一次落骨，并把滑杆同步到表值 */
  function applyGesture(key) {
    const shape = gestureBoneEulers(side, key);
    if (!shape) {
      toast(`没有这个手势：${key}`);
      return null;
    }
    const cc = getController();
    if (!cc) {
      toast('当前角色还没有装载好（装好后可摆手势）');
      return null;
    }
    const res = cc.applyHandPose(shape, { history: true, label: '手势' });
    if (res.missing.length) toast(`手势「${key}」：这副骨架缺 ${res.missing.length} 根手骨（只写了 ${res.applied.length} 根）`);
    else if (res.hits?.length) toast(`手势：越界 ${res.hits.length} 根已拉回（最大 ${res.maxOverDeg}°）`);
    refresh();
    return res;
  }

  /** E2E / 宿主命令：直接给参数并落骨（参数口径同 handBoneEulers） */
  function setParams(params = {}) {
    if (params.side) side = params.side;
    paintSide();
    const curl = params.curl ?? {};
    const spread = params.spread ?? {};
    for (const finger of HAND_FINGERS) {
      const c = typeof curl === 'number' ? curl : curl?.[finger];
      const s = typeof spread === 'number' ? spread : spread?.[finger];
      if (c !== undefined && c !== null) sliders.curl[finger].input.value = String(Number(c) || 0);
      if (s !== undefined && s !== null) sliders.spread[finger].input.value = String(Number(s) || 0);
    }
    if (params.palmTilt !== undefined && params.palmTilt !== null) sliders.palmTilt.input.value = String(Number(params.palmTilt) || 0);
    if (params.palmRoll !== undefined && params.palmRoll !== null) sliders.palmRoll.input.value = String(Number(params.palmRoll) || 0);
    syncOuts();
    return applyShape({ palm: params.palm ?? null }, '手部手势');
  }


  /** 滑杆逐帧最多落一次骨（拖一条滑杆不该把帧率吃掉） */
  let pending = null;
  function scheduleApply() {
    if (pending !== null) return;
    pending = requestAnimationFrame(() => {
      pending = null;
      applyShape();
    });
  }

  /** 滑杆值 → 读数文案（E2E 断言读数随参数变） */
  function syncOuts() {
    for (const finger of HAND_FINGERS) {
      sliders.curl[finger].out.textContent = sliders.curl[finger].fmt(Number(sliders.curl[finger].input.value));
      sliders.spread[finger].out.textContent = sliders.spread[finger].fmt(Number(sliders.spread[finger].input.value));
    }
    sliders.palmTilt.out.textContent = sliders.palmTilt.fmt(Number(sliders.palmTilt.input.value));
    sliders.palmRoll.out.textContent = sliders.palmRoll.fmt(Number(sliders.palmRoll.input.value));
  }

  /** 骨头的实际角度写回滑杆（套手势 / 切角色 / 外部改骨后：滑杆必须跟画面一致） */
  function setSliders(params) {
    for (const finger of HAND_FINGERS) {
      sliders.curl[finger].input.value = String(params?.curl?.[finger] ?? 0);
      sliders.spread[finger].input.value = String(params?.spread?.[finger] ?? 0);
    }
    sliders.palmTilt.input.value = String(params?.palmTilt ?? 0);
    sliders.palmRoll.input.value = String(params?.palmRoll ?? 0);
    syncOuts();
  }

  /** 底部摘要：落骨结果 + 两侧缺指情况 + 当前参数（一眼看清「写了哪些骨」） */
  function paintMeta(res = null) {
    const cc = getController();
    if (!cc) {
      metaEl.textContent = '当前角色还没有装载好（装好后可摆手势）';
      return;
    }
    const status = cc.handStatus?.() ?? {};
    const lines = [];
    const p = collect();
    lines.push(`侧：${side === 'both' ? '双手' : side === 'Left' ? '左手' : '右手'}`);
    lines.push(`屈 ${HAND_FINGERS.map((f) => `${FINGER_LABELS[f]} ${pct(p.curl[f])}`).join(' ')}`);
    lines.push(`展 ${HAND_FINGERS.map((f) => `${FINGER_LABELS[f]} ${pct(p.spread[f])}`).join(' ')}`);
    lines.push(`掌向 tilt ${degText(p.palmTilt)} roll ${degText(p.palmRoll)}`);
    for (const [sName, st] of Object.entries(status)) {
      if (!st.hand) lines.push(`${sName === 'Left' ? '左' : '右'}手：没有腕骨（整侧不可用）`);
      else if (st.missing) lines.push(`${sName === 'Left' ? '左' : '右'}手：缺 ${st.missing} 个指头（滑杆只能写存在的指骨）`);
    }
    if (res) lines.push(`写骨 ${res.applied.length} 根${res.missing.length ? ` · 缺 ${res.missing.length} 根` : ''}${res.hits?.length ? ` · 越界拉回 ${res.hits.length} 根` : ''}`);
    const pen = cc.lastPenetration;
    if (pen?.count) lines.push(`穿模 ${pen.count} 处，最深 ${pen.maxOverlapCm}cm（指尖与掌心算接触：手势不解穿，需要手动挪）`);
    metaEl.textContent = lines.join('\n');
  }

  /** 同步面板与活动角色（切角色 / 换素体 / 套完手势后调用） */
  function refresh() {
    const cc = getController();
    if (!cc) {
      setSliders({});
      for (const r of Object.values(sliders.curl)) r.input.disabled = true;
      for (const r of Object.values(sliders.spread)) r.input.disabled = true;
      sliders.palmTilt.input.disabled = true;
      sliders.palmRoll.input.disabled = true;
      resetBtn.disabled = true;
      for (const b of gesturesEl.children) if (b.tagName === 'BUTTON') b.disabled = true;
      for (const b of facesEl.children) b.disabled = true;
      metaEl.textContent = '当前角色还没有装载好（装好后可摆手势）';
      return;
    }
    const status = cc.handStatus?.() ?? {};
    const sides = side === 'both' ? ['Left', 'Right'] : [side];
    /** 腕骨在不在（掌向要它）：没有腕骨就整侧不可用 */
    const handUsable = sides.every((s) => status[s]?.hand);
    /** 每根指头：所选侧里任一侧有该指骨 → 这根滑杆可用（缺指的骨架不写它的账） */
    for (const finger of HAND_FINGERS) {
      const usable = sides.some((s) => (status[s]?.fingers?.[finger] ?? 0) > 0);
      for (const r of [sliders.curl[finger], sliders.spread[finger]]) {
        r.input.disabled = !usable;
        r.input.style.opacity = usable ? '' : '0.42';
        r.input.title = usable
          ? `${FINGER_LABELS[finger] ?? finger}：${axisHint(finger)}`
          : `${FINGER_LABELS[finger] ?? finger}：这副骨架没有指骨（程序化素体只有腕骨）`;
      }
    }
    sliders.palmTilt.input.disabled = !handUsable;
    sliders.palmRoll.input.disabled = !handUsable;
    resetBtn.disabled = !handUsable;
    for (const b of gesturesEl.children) if (b.tagName === 'BUTTON') b.disabled = !handUsable;
    for (const b of facesEl.children) b.disabled = !handUsable;
    setSliders(cc.handParams?.(side === 'both' ? 'Left' : side) ?? {});
    paintMeta(null);
  }

  resetBtn.addEventListener('click', () => {
    const cc = getController();
    if (!cc) return;
    cc.resetHandPose({ side });
    toast('手部已回到绑定姿态（身体姿态照旧不动）');
    refresh();
  });

  btn?.addEventListener('click', () => {
    const open = root.classList.toggle('open');
    btn.textContent = open ? '收起手势' : '手部';
    if (open) refresh();
  });

  refresh();

  return {
    refresh,
    applyGesture,
    setParams,
    reset: () => resetBtn.click(),
    state: () => ({ side, ...collect(), gestures: listGestures().map((g) => g.key) }),
    sliders,
    gestureButtons: gesturesEl,
  };
}
