/**
 * 身材形变面板（P1 的 UI 层）。
 *
 * 面板只做两件事：「滑杆 / 预设 → 形变参数」与「形变结果 → cm 读数」。
 *  形变本身：src/core/bodyMorphApply.js（main.js 给每个角色实例建一份运行时）
 *  存本机：src/core/bodyShapeStore.js（main.js 在 onApply 里按素体 key 存 / 删）
 *  参数表：src/core/bodyMorph.js 的 MORPH_PARAM_SPECS / MORPH_PRESETS —— UI 不自己写死滑杆，
 *  范围与标签只有这一份，UI 与烘焙 CLI 永远同一口径。
 *
 * 读数口径：每个滑杆旁边显示的是**量出来的** cm（measureMetrics 在形变后的顶点上量），
 *  不是「原值 × 乘子」—— 细腰滑杆按乘子算出来的数字与网格真实腰围差好几厘米（躯干扫描的
 *  最窄桶不在滑杆锚点上），显示量出来的数才不会「滑杆说 72、画面看着 78」。
 */
import {
  MORPH_PARAM_SPECS,
  MORPH_PRESETS,
  describeMorph,
  formatMetrics,
  metricsDiff,
  morphToString,
  normalizeMorph,
} from '../core/bodyMorph.js';

const f1 = (v) => (Number.isFinite(v) ? v.toFixed(1) : '—');

/**
 * 挂载面板（宿主 `<aside id="bodyShapePanel">` 由 index.html 提供）。
 * @param {object} o { root, btn, getRuntime: () => runtime|null（活动角色的形变运行时）,
 *                     onApply: (morph) => { ok, metrics, notes, error }, toast }
 * @returns {object|null} panel：{ refresh(), setMorph(morph), state(), sliders }
 */
export function mountBodyShapePanel({ root, btn = null, getRuntime = null, onApply = null, toast = () => {} }) {
  if (!root) return null;

  root.innerHTML = `
    <div class="shape-head">
      <span class="shape-title">身材形变（绑定姿态）</span>
      <button id="shapeReset" title="回到这具身体的绑定姿态原样，并清掉本机存的身材">重置</button>
    </div>
    <div class="shape-presets" id="shapePresets"></div>
    <div class="shape-sliders" id="shapeSliders"></div>
    <pre class="shape-meta" id="shapeMeta"></pre>`;

  const $ = (id) => root.querySelector(`#${id}`);
  const presetsEl = $('shapePresets');
  const slidersEl = $('shapeSliders');
  const metaEl = $('shapeMeta');
  const resetBtn = $('shapeReset');

  /** 参数 id → DOM 句柄 */
  const sliders = {};

  /* ── 滑杆：按 MORPH_PARAM_SPECS 的 group 分组（长度 / 围度）── */
  for (const group of [...new Set(MORPH_PARAM_SPECS.map((s) => s.group))]) {
    const head = document.createElement('div');
    head.className = 'shape-group';
    head.textContent = group;
    slidersEl.appendChild(head);

    for (const spec of MORPH_PARAM_SPECS.filter((s) => s.group === group)) {
      const row = document.createElement('div');
      row.className = 'shape-row';

      const name = document.createElement('span');
      name.className = 'shape-name';
      name.textContent = spec.label;
      name.title = `${spec.label}：乘子 ${spec.min}~${spec.max}（1 = 原样）`;

      const input = document.createElement('input');
      input.type = 'range';
      input.min = String(spec.min);
      input.max = String(spec.max);
      input.step = String(spec.step);
      input.value = '1';
      input.dataset.param = spec.id;

      const pct = document.createElement('span');
      pct.className = 'shape-pct';
      pct.textContent = '100%';

      const cm = document.createElement('span');
      cm.className = 'shape-cm';
      cm.textContent = '—';

      row.append(name, input, pct, cm);
      slidersEl.appendChild(row);
      sliders[spec.id] = { spec, input, pct, cm };

      input.addEventListener('input', scheduleApply);
    }
  }

  /* ── 预设：MORPH_PRESETS 一键套用（与 CLI --preset 同一张表）── */
  for (const [key, preset] of Object.entries(MORPH_PRESETS)) {
    const b = document.createElement('button');
    b.textContent = preset.label;
    b.dataset.preset = key;
    b.title = `${preset.label}：${morphToString(preset.params) || '（空参数 = 原样）'}`;
    b.addEventListener('click', () => setMorph(preset.params));
    presetsEl.appendChild(b);
  }

  resetBtn.addEventListener('click', () => setMorph({}));

  /* ── 读数 ─────────────────────────────────────────────────────────── */

  /** 把当前参数写进滑杆位置与百分比（不触发形变：避免「刷新 → 又提交一次」的回环） */
  function setSliders(morph) {
    for (const [id, r] of Object.entries(sliders)) {
      const v = Number(morph?.[id]);
      const value = Number.isFinite(v) ? Math.min(r.spec.max, Math.max(r.spec.min, v)) : 1;
      r.input.value = String(value);
      r.pct.textContent = `${Math.round(value * 100)}%`;
    }
  }

  /** 量出来的 cm 写进每一行 + 底部摘要（Δ 相对绑定姿态基线） */
  function paint(metrics, morph, stats = null) {
    const base = getRuntime?.()?.baseMetrics ?? null;
    const diff = base ? metricsDiff(base, metrics ?? {}) : {};
    for (const [id, r] of Object.entries(sliders)) {
      const now = metrics?.[r.spec.metric];
      const d = diff?.[r.spec.metric];
      r.cm.textContent = f1(now);
      r.cm.title = Number.isFinite(d) && Math.abs(d) >= 0.05
        ? `${r.spec.label}：${f1(now)}cm（较原样 ${d > 0 ? '+' : ''}${d.toFixed(1)}cm）`
        : `${r.spec.label}：${f1(now)}cm`;
    }
    const lines = [describeMorph(morph ?? {})];
    lines.push(formatMetrics(metrics ?? {}));
    const deltas = Object.entries(diff)
      .filter(([, v]) => Number.isFinite(v) && Math.abs(v) >= 0.05)
      .map(([k, v]) => `${k.replace(/Cm$/, '')} ${v > 0 ? '+' : ''}${v.toFixed(1)}`);
    if (deltas.length) lines.push(`Δ ${deltas.join(' · ')} cm`);
    if (stats?.clamped) lines.push(`注意：${stats.clamped} 个顶点被限幅（最大位移 ${f1(stats.maxDispM)}m）`);
    const str = morphToString(morph ?? {});
    if (str) lines.push(`参数 ${str}`);
    metaEl.textContent = lines.join('\n');
  }

  /** 滑杆当前值 → 参数表（等于 1 的不写：恒等就该是空参数，与持久化「恒等不存」同一口径） */
  function collect() {
    const morph = {};
    for (const [id, r] of Object.entries(sliders)) {
      const v = Number(r.input.value);
      if (Number.isFinite(v) && Math.abs(v - 1) > 1e-6) morph[id] = v;
    }
    return morph;
  }

  /** 提交一次形变（拖滑杆每帧最多一次：6890 顶点 + 重算法线 ≈ 几毫秒，逐事件提交会掉帧） */
  let pending = null;
  function scheduleApply() {
    if (pending !== null) return;
    pending = requestAnimationFrame(() => {
      pending = null;
      applyMorph(collect());
    });
  }

  function applyMorph(morphIn) {
    const { morph } = normalizeMorph(morphIn);
    const res = onApply ? onApply(morph) : null;
    if (res && res.ok === false) {
      toast(`身材形变失败：${res.error ?? '未知原因'}`);
      refresh();
      return res;
    }
    if (res?.notes?.length) toast(res.notes.join('；'));
    const rt = getRuntime?.();
    paint(res?.metrics ?? rt?.metrics ?? rt?.baseMetrics ?? null, res?.morph ?? morph, res?.stats ?? null);
    return res;
  }

  /** 预设 / E2E：直接设定参数并套用 */
  function setMorph(morphIn) {
    const { morph } = normalizeMorph(morphIn);
    setSliders(morph);
    return applyMorph(morph);
  }

  /** 同步面板与活动角色（切角色 / 换素体 / 外部改了参数后调用） */
  function refresh() {
    const rt = getRuntime ? getRuntime() : null;
    const usable = rt && rt.supported;
    for (const r of Object.values(sliders)) {
      r.input.disabled = !usable;
      r.input.style.opacity = usable ? '' : '0.42';
    }
    resetBtn.disabled = !usable;
    for (const b of presetsEl.children) b.disabled = !usable;
    if (!usable) {
      setSliders({});
      metaEl.textContent = rt?.reason ?? '当前角色还没有装载好（装好后可形变）';
      for (const r of Object.values(sliders)) r.cm.textContent = '—';
      return;
    }
    const st = rt.state();
    setSliders(st.morph);
    paint(st.metrics, st.morph);
  }

  btn?.addEventListener('click', () => {
    const open = root.classList.toggle('open');
    btn.textContent = open ? '收起身材' : '身材';
    if (open) refresh();
  });

  refresh();

  return { refresh, setMorph, apply: applyMorph, state: () => (getRuntime ? getRuntime()?.state?.() ?? null : null), sliders };
}

