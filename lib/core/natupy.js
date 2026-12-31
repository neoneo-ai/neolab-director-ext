/**
 * NatuPy（自然な乳揺れを、科学する / Natural Breast Motion Physics in Python）的 JS 移植。
 *
 * 原始实现：https://github.com/mino-minomushi/NatuPy（MIT，作者 るー）。
 * 这里逐函数对照 `src/natupy/model.py` / `drive.py` 移植：输入胸腔驱动（比力 / 角速度 /
 * 角加速度 + 摆臂），输出单侧乳房表面 19 个点的位移（米，胸腔坐标系 x=左 y=上 z=前）。
 * 系数数据在 lib/public/natupy/data.json.gz；为减小体积只打包了默认用的 400_none
 * （其余 35 组 9 档体积 × 4 内衣可从上游 NatuPy src/natupy/data 重新合并进去）。
 *
 * 仅限成年体型（原作者要求，构造时 adult 必须为 true）。
 */

import { assetUrl } from './appBase.js';

export const GRAVITY = 9.80665;
export const VOLUMES_ML = Object.freeze([100, 200, 300, 400, 534.21, 635.07, 743.54, 859.93, 984.55]);
export const MAX_VOLUME_ML = VOLUMES_ML[VOLUMES_ML.length - 1];
export const CONDITIONS = Object.freeze(['none', 'bra', 'sports', 'bikini']);
/** data.json.gz 里实际打包的组合（默认款；要别的手感需把对应系数重新打进包）。 */
export const PACKAGED_PRESETS = Object.freeze(['400_none']);
export const POINTS = Object.freeze([
  'T1', 'T2', 'U1', 'U2', 'U3', 'U4', 'U5', 'M1', 'M2', 'M3', 'M4', 'M5',
  'N1', 'N2', 'N3', 'N4', 'N5', 'B2', 'B3',
]);
export const AT_REST = Object.freeze([0, -GRAVITY, 0, 0, 0, 0, 0, 0, 0]);
export const SOFTNESS_RANGE = Object.freeze([1.0, 2.0]);
export const DAMPING_RANGE = Object.freeze([0.25, 1.0]);
export const ARM_SWING_DEG = 62.0;

const ALIASES = { 'なし': 'none', 'ブラ': 'bra', 'スポブラ': 'sports', 'ビキニ': 'bikini' };
const DOF = 5;
const MAX_STEP = 0.002;
const REFERENCE_ML = 743.54;

function dot(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function cross(a, b) {
  return [
    a[1] * b[2] - a[2] * b[1],
    a[2] * b[0] - a[0] * b[2],
    a[0] * b[1] - a[1] * b[0],
  ];
}

function saturate(x) {
  return x / Math.sqrt(1 + x * x);
}

function hinge(x, w) {
  return 0.5 * (x + Math.sqrt(x * x + w * w));
}

function hingeSlope(x, w) {
  return 0.5 * (1 + x / Math.sqrt(x * x + w * w));
}

function lag(y, u0, u1, dt, tau) {
  const q = dt / tau;
  const e = Math.exp(-q);
  const m = -Math.expm1(-q) / q;
  const out = new Array(y.length);
  for (let i = 0; i < y.length; i++) out[i] = e * y[i] + (m - e) * u0[i] + (1 - m) * u1[i];
  return out;
}

let _allDataPromise = null;

/** 全部 36 组系数（9 档体积 × 4 种内衣）打在一个 gzip 里，按需取其中一组。 */
async function loadAllData() {
  if (!_allDataPromise) {
    _allDataPromise = (async () => {
      const url = assetUrl('/natupy/data.json.gz');
      const res = await fetch(url);
      if (!res.ok) throw new Error(`NatuPy 系数读取失败：${url}（HTTP ${res.status}）`);
      const buf = await res.arrayBuffer();
      let text;
      if (typeof DecompressionStream === 'function') {
        const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream('gzip'));
        text = await new Response(stream).text();
      } else {
        throw new Error('当前浏览器不支持 DecompressionStream，无法解压 NatuPy 系数');
      }
      return JSON.parse(text);
    })();
  }
  try {
    return await _allDataPromise;
  } catch (err) {
    _allDataPromise = null;
    throw err;
  }
}

/** 读取一组系数（volume mL × condition）。返回 Promise<object>。 */
export async function loadSwayData(volumeMl, condition) {
  const cond = ALIASES[condition] ?? condition;
  const key = `${volumeMl}_${cond}`;
  const all = await loadAllData();
  const data = all[key];
  if (!data) {
    throw new Error(`NatuPy 系数未打包：${key}（当前 data.json.gz 只有 ${PACKAGED_PRESETS.join(' / ')}）`);
  }
  return data;
}

class Dynamics {
  constructor(c) {
    this.c = c;
    this.center = c.center;
    this.force = c.force;
    this.spin = c.spin;
    this.spinSquared = c.spin_squared;
    this.arm = c.arm;
    this.corner = c.corner;
    this.softness = 1;
    this.damping = 1;
    this.tune(1.0, 1.0);
    this.stopRadius = c.stop.radius;
    this.stopStiffness = c.stop.stiffness;
    this.z = new Array(DOF).fill(0);
    this.v = new Array(DOF).fill(0);
  }

  tune(softness, damping) {
    const c = this.c;
    const k = 1 / Math.sqrt(softness);
    this.stiffness = c.stiffness.map((row) => row.map((x) => x / softness));
    this.dampingM = c.damping.map((row) => row.map((x) => x * damping));
    this.straps = c.straps.map((s) => ({
      direction: s.direction.map((x) => x * k),
      slack: s.slack,
      damping: s.damping * damping,
      preload: hinge(-s.slack, this.corner),
    }));
  }

  step(dt, drive0, drive1, arm0, arm1) {
    const n = Math.max(1, Math.ceil(dt / MAX_STEP - 1e-9));
    for (let i = 0; i < n; i++) {
      const q = (i + 0.5) / n;
      const drive = new Array(9);
      for (let k = 0; k < 9; k++) drive[k] = drive0[k] + (drive1[k] - drive0[k]) * q;
      this._substep(dt / n, drive, arm0 + (arm1 - arm0) * q);
    }
  }

  _substep(h, drive, arm) {
    const z = this.z;
    const v = this.v;
    const f = drive.slice(0, 3);
    const w = drive.slice(3, 6);
    const a = drive.slice(6, 9);
    const r = [this.center[0], this.center[1], this.center[2]];
    const rv = [0, 0, 0];
    for (let i = 0; i < 3; i++) {
      for (let k = 0; k < DOF; k++) {
        r[i] += this.force[k][i] * z[k];
        rv[i] += this.force[k][i] * v[k];
      }
    }
    const euler = cross(a, r);
    const centrifugal = cross(w, cross(w, r));
    const coriolis = cross(w, rv);
    const u = [
      f[0] - euler[0] - centrifugal[0] - 2 * coriolis[0],
      f[1] - euler[1] - centrifugal[1] - 2 * coriolis[1],
      f[2] - euler[2] - centrifugal[2] - 2 * coriolis[2],
    ];
    u[1] += GRAVITY;
    const ww = [
      w[0] * w[0], w[1] * w[1], w[2] * w[2],
      w[0] * w[1], w[1] * w[2], w[0] * w[2],
    ];
    const g = new Array(DOF);
    for (let k = 0; k < DOF; k++) {
      let val = this.arm[k] * arm + dot(this.spinSquared[k], ww);
      for (let i = 0; i < 3; i++) val += this.force[k][i] * u[i] + this.spin[k][i] * a[i];
      val -= dot(this.stiffness[k], z);
      g[k] = val;
    }
    const m = [];
    for (let k = 0; k < DOF; k++) {
      const row = new Array(DOF);
      for (let j = 0; j < DOF; j++) row[j] = (k === j ? 1 : 0) + h * this.dampingM[k][j];
      m.push(row);
    }
    for (const strap of this.straps) {
      const dir = strap.direction;
      const stretch = dot(dir, z) - strap.slack;
      const tension = hinge(stretch, this.corner) - strap.preload;
      const hd = h * strap.damping * hingeSlope(stretch, this.corner);
      for (let k = 0; k < DOF; k++) {
        g[k] -= dir[k] * tension;
        for (let j = 0; j < DOF; j++) m[k][j] += hd * dir[k] * dir[j];
      }
    }
    const size = Math.sqrt(dot(z, z));
    if (size > this.stopRadius) {
      const c = this.stopStiffness * (size - this.stopRadius) / size;
      for (let k = 0; k < DOF; k++) g[k] -= c * z[k];
    }
    const rhs = new Array(DOF);
    for (let k = 0; k < DOF; k++) rhs[k] = v[k] + h * g[k];
    this.v = solve(m, rhs);
    const nextZ = new Array(DOF);
    for (let k = 0; k < DOF; k++) nextZ[k] = z[k] + h * this.v[k];
    this.z = nextZ;
  }
}

function solve(m, y) {
  const n = y.length;
  for (let k = 0; k < n; k++) {
    for (let j = k + 1; j < n; j++) {
      const q = m[j][k] / m[k][k];
      for (let i = k; i < n; i++) m[j][i] -= q * m[k][i];
      y[j] -= q * y[k];
    }
  }
  const x = new Array(n).fill(0);
  for (let k = n - 1; k >= 0; k--) {
    let s = 0;
    for (let j = k + 1; j < n; j++) s += m[k][j] * x[j];
    x[k] = (y[k] - s) / m[k][k];
  }
  return x;
}

class History {
  constructor() {
    this.last = null;
  }

  static features(d, p) {
    const a = saturate(d[0] / 5);
    const b = saturate((d[1] + GRAVITY) / 5);
    const c = saturate(d[2] / 5);
    const u = saturate(d[3] / 2.5);
    const v = saturate(d[4] / 2.5);
    const w = saturate(d[5] / 2.5);
    const x = saturate(d[6] / 25);
    const y = saturate(d[7] / 25);
    const z = saturate(d[8] / 25);
    return [
      a, b, c, p, p * Math.abs(p), p * p, b * Math.abs(b), a * a, c * c, b * p,
      u, v, w, x, y, z,
      v * v, v * w, u * v, u * u, w * w, y * y, y * v, v * p, y * p, u * p, w * p,
      v * a, v * b, v * c, y * a, y * b, y * c, Math.abs(v) * v, Math.abs(y) * y, y * z, v * z, y * w, x * v,
      v * v * v, v * v * y, y * y * v, b * b, b * c, a * c, a * b, p * a, p * c, p * y * y,
    ];
  }

  step(dt, d, p) {
    const f = History.features(d, p);
    if (this.last === null) {
      this.single = [f.slice(), f.slice(), f.slice()];
      this.triple = [f.slice(), f.slice(), f.slice()];
    } else {
      const last = this.last;
      const lags = History.LAGS;
      this.single = this.single.map((s, i) => lag(s, last, f, dt, lags[i]));
      let before = last;
      let now = f;
      const next = [];
      for (const stage of this.triple) {
        const out = lag(stage, before, now, dt, History.CASCADE);
        before = stage;
        now = out;
        next.push(out);
      }
      this.triple = next;
    }
    this.last = f;
    return this.single[0].concat(this.single[1], this.single[2], this.triple[2]);
  }
}
History.LAGS = [0.018, 0.075, 0.24];
History.CASCADE = 0.030;

class Readout400Bra {
  constructor(c) {
    this.tau = c.memory.tau;
    this.level = c.memory.level;
    this.armWeight = c.memory.arm_weight;
    this.memoryWeights = c.memory_weights;
    this.stateWeights = c.state_weights;
    this.vertical = c.vertical;
    this.verticalLevel = c.vertical_level;
    this.soften = c.vertical_soften;
    this.last = null;
  }

  step(dt, d, p, z, v, xyz) {
    const x = [p, d[0], d[1] + GRAVITY, d[2], d[6] * 0.1, d[7] * 0.1, d[8] * 0.1];
    let energy = 0;
    for (let i = 1; i < x.length; i++) energy += x[i] * x[i];
    energy += this.armWeight * p * p;
    if (this.last === null) {
      this.energy = energy;
      this.lags = [x.slice(), x.slice(), x.slice()];
    } else {
      const [lastX, lastEnergy] = this.last;
      this.energy = lag([this.energy], [lastEnergy], [energy], dt, Readout400Bra.ENERGY_LAG)[0];
      this.lags = this.lags.map((s, i) => lag(s, lastX, x, dt, this.tau[i]));
    }
    this.last = [x.slice(), energy];
    const q = this.energy;
    const a = this.lags[0];
    const b = this.lags[1];
    const c = this.lags[2];

    const gate = 1 / (1 + Math.max(0, q) / (this.level * this.level));
    const arm = [a[0], b[0], c[0], p - a[0]];
    const f = [];
    f.push(...arm);
    f.push(...this.lags.map((s) => s[0] * Math.abs(s[0])));
    f.push(...this.lags.map((s) => s[0] * s[0]));
    f.push(...arm.map((t) => gate * t));
    for (const s of [a, b]) for (let i = 1; i < s.length; i++) f.push(gate * s[i] * 0.1);
    let out = xyz.map((t, i) => t + 0.001 * dot(f, this.memoryWeights[i]));

    const weight = 1 / (1 + (Math.max(0, q) / (this.verticalLevel * this.verticalLevel)) ** 2);
    for (let i = 0; i < this.vertical.length; i++) {
      const k = 3 * i + 1;
      out[k] += weight * ((1 + this.vertical[i]) * xyz[k] - out[k]);
    }

    const f2 = [];
    for (const t of z) f2.push(saturate(t / 0.009));
    for (const t of v) f2.push(saturate(t / 0.28));
    f2.push(p, a[0], b[0], c[0], Math.abs(p) * p, p * p);
    for (const s of [a, b]) for (let i = 1; i < s.length; i++) f2.push(0.1 * s[i]);
    out = out.map((t, i) => t + 0.001 * dot(this.stateWeights[i], f2));
    const ratio = 1 - this.soften / (1 + (q / 16) ** 2);
    return out.map((t, i) => (i % 3 === 1 ? t * ratio : t));
  }
}
Readout400Bra.ENERGY_LAG = 0.13;

/** 单侧乳房 19 点位移模型（对应 Python SwayModel）。 */
export class SwayModel {
  constructor(volumeMl, condition, opts = {}) {
    const { adult = false, side = 'L', softness = 1.0, damping = 1.0, data = null } = opts;
    if (adult !== true) {
      throw new Error('NatuPy 仅限成年体型（adult 必须显式传 true）');
    }
    const cond = ALIASES[condition] ?? condition;
    if (!CONDITIONS.includes(cond)) {
      throw new Error(`condition 必须是 ${CONDITIONS.join(' / ')} 之一：${condition}`);
    }
    if (!VOLUMES_ML.includes(volumeMl)) {
      throw new Error(`volume_ml 必须是 ${VOLUMES_ML.join(' / ')} 之一（最大 ${MAX_VOLUME_ML} mL）：${volumeMl}`);
    }
    if (side !== 'L' && side !== 'R') throw new Error(`side 必须是 'L' 或 'R'：${side}`);
    if (!data) throw new Error('缺少 NatuPy 系数数据：用 SwayModel.load() 异步加载，或传 opts.data');
    this.volumeMl = Number(volumeMl);
    this.condition = cond;
    this.side = side;
    this._c = data;
    this._sign = side === 'L' ? 1 : -1;
    this._points = POINTS.map((k) => data.readout.points[k]);
    this.rest = {};
    POINTS.forEach((k, i) => {
      const p = this._points[i].rest;
      this.rest[k] = [this._sign * p[0], p[1], p[2]];
    });
    this.softness = 1;
    this.damping = 1;
    this.tune({ softness, damping });
    this.reset();
  }

  static async load(volumeMl, condition, opts = {}) {
    const cond = ALIASES[condition] ?? condition;
    const data = opts.data ?? await loadSwayData(volumeMl, cond);
    return new SwayModel(volumeMl, condition, { ...opts, data });
  }

  tune({ softness, damping } = {}) {
    const next = [
      ['softness', softness === undefined ? this.softness : softness, SOFTNESS_RANGE],
      ['damping', damping === undefined ? this.damping : damping, DAMPING_RANGE],
    ];
    for (const [name, x, [low, high]] of next) {
      if (!(low <= x && x <= high)) throw new Error(`${name} 必须在 ${low} 到 ${high} 之间：${x}`);
    }
    this.softness = Number(next[0][1]);
    this.damping = Number(next[1][1]);
    if (this._dynamics) this._dynamics.tune(this.softness, this.damping);
  }

  reset() {
    this._dynamics = new Dynamics(this._c.dynamics);
    this._dynamics.tune(this.softness, this.damping);
    this._history = new History();
    this._extra = this._c.readout400 ? new Readout400Bra(this._c.readout400) : null;
    this._force = [0, 0, 0];
    this._last = null;
  }

  step(dt, drive, arm = 0) {
    let d = Array.from(drive, Number);
    let p = Number(arm);
    const finite = Number.isFinite(dt) && dt > 0 && Number.isFinite(p) && d.every(Number.isFinite);
    if (d.length !== 9 || !finite) throw new Error('step() 需要 dt > 0 与 9 个有限 drive 值');
    if (Math.abs(p) > 1.00001) throw new Error(`arm 必须在 -1 到 1 之间：${arm}`);
    if (this.side === 'R') {
      d = [-d[0], d[1], d[2], d[3], -d[4], -d[5], d[6], -d[7], -d[8]];
      p = -p;
    }
    if (this._last !== null) {
      const [d0, p0] = this._last;
      this._dynamics.step(dt, d0, d, p0, p);
      if (this.volumeMl !== REFERENCE_ML) {
        this._force = lag(this._force, this._forceAtRest(d0), this._forceAtRest(d), dt, 0.015);
      }
    }
    this._last = [d.slice(), p];
    let out = this._read(p);
    if (this._extra) out = this._extra.step(dt, d, p, this._dynamics.z, this._dynamics.v, out);
    const history = this._history.step(dt, d, p);
    const cap = this._c.history.cap_mm;
    const weights = this._c.history.weights;
    out = out.map((x, i) => x + 0.001 * Math.max(-cap, Math.min(cap, dot(weights[i], history))));
    const res = {};
    POINTS.forEach((k, i) => {
      res[k] = [this._sign * out[3 * i], out[3 * i + 1], out[3 * i + 2]];
    });
    return res;
  }

  positions(displacement) {
    const out = {};
    for (const k of POINTS) {
      const r = this.rest[k];
      const d = displacement[k];
      out[k] = [r[0] + d[0], r[1] + d[1], r[2] + d[2]];
    }
    return out;
  }

  _forceAtRest(d) {
    const r = this._dynamics.center;
    const w = d.slice(3, 6);
    const euler = cross(d.slice(6, 9), r);
    const centrifugal = cross(w, cross(w, r));
    return [
      d[0] - euler[0] - centrifugal[0],
      d[1] - euler[1] - centrifugal[1] + GRAVITY,
      d[2] - euler[2] - centrifugal[2],
    ];
  }

  _read(p) {
    const z = this._dynamics.z;
    const limit = this._c.readout.bend_limit;
    const bent = z.map((t) => t / Math.sqrt(1 + (t / limit) * (t / limit)));
    const f = [...z, p];
    for (let i = 0; i < DOF; i++) for (let j = i; j < DOF; j++) f.push(bent[i] * bent[j]);
    if (this.volumeMl !== REFERENCE_ML) {
      f.push(p * Math.abs(p), p * p);
      for (const t of this._dynamics.v) f.push(t / Math.sqrt(1 + (t / 0.9) * (t / 0.9)));
      for (const t of this._force) f.push(t / Math.sqrt(1 + (t / 23) * (t / 23)));
    }
    const out = [];
    for (const point of this._points) {
      let d = point.weights.map((row) => dot(f, row));
      const size = Math.sqrt(dot(d, d));
      const cap = point.limit;
      if (size > cap) {
        const k = (cap + 0.5 * cap * (1 - Math.exp(-(size - cap) / (0.5 * cap)))) / size;
        d = d.map((t) => t * k);
      }
      for (let i = 0; i < 3; i++) out.push(d[i]);
    }
    return out;
  }
}

/** 摆臂输入：left/right 为胸腔视角下上臂角度（度，下垂 0、前摆为正）。 */
export function armSwing(leftDeg, rightDeg) {
  return Math.max(-1, Math.min(1, (leftDeg - rightDeg) / ARM_SWING_DEG));
}

/** 离线：逐帧胸腔位姿（位置 + 3x3 旋转矩阵，列 = 左/上/前）→ 每帧 9 数驱动（同 drive.py）。 */
export function driveFromPoses(positions, rotations, fps, loop = false) {
  const n = positions.length;
  if (n !== rotations.length || n < 3 || !(fps > 0)) {
    throw new Error('driveFromPoses 需要至少 3 帧、与位置等长的旋转，且 fps > 0');
  }
  if (loop) {
    const pad = 12;
    const index = [];
    for (let i = -pad; i < n + pad; i++) index.push(((i % n) + n) % n);
    const full = driveFromPoses(index.map((i) => positions[i]), index.map((i) => rotations[i]), fps, false);
    return full.slice(pad, pad + n);
  }
  const h = 1 / fps;
  const accCols = transpose(positions).map((col) => _splineSecondDerivative(col, h));
  const acc = positions.map((_, i) => accCols.map((col) => col[i]));
  const turn = [];
  for (let i = 0; i < n - 1; i++) {
    const rel = relative(rotations[i], rotations[i + 1]);
    turn.push(rotationVector(rel).map((x) => x / h));
  }
  const omega = [turn[0]];
  for (let i = 0; i < turn.length - 1; i++) {
    omega.push(turn[i].map((a, k) => (a + turn[i + 1][k]) / 2));
  }
  omega.push(turn[turn.length - 1]);
  const alpha = [];
  for (let i = 0; i < turn.length - 1; i++) alpha.push(turn[i + 1].map((b, k) => (b - turn[i][k]) / h));
  const alphas = [alpha[0], ...alpha, alpha[alpha.length - 1]];
  const out = [];
  for (let i = 0; i < n; i++) {
    const a = acc[i];
    const r = rotations[i];
    const world = [-a[0], -a[1] - GRAVITY, -a[2]];
    const f = [0, 1, 2].map((col) => r[0][col] * world[0] + r[1][col] * world[1] + r[2][col] * world[2]);
    out.push([...f, ...omega[i], ...alphas[i]]);
  }
  return out;
}

function transpose(m) {
  return m[0].map((_, j) => m.map((row) => row[j]));
}

function relative(a, b) {
  const out = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  for (let i = 0; i < 3; i++) {
    for (let j = 0; j < 3; j++) {
      let s = 0;
      for (let k = 0; k < 3; k++) s += a[k][i] * b[k][j];
      out[i][j] = s;
    }
  }
  return out;
}

function rotationVector(r) {
  const axis = [r[2][1] - r[1][2], r[0][2] - r[2][0], r[1][0] - r[0][1]];
  const sine = Math.sqrt(axis.reduce((s, t) => s + t * t, 0)) / 2;
  const angle = Math.atan2(sine, (r[0][0] + r[1][1] + r[2][2] - 1) / 2);
  const k = angle < 1e-6 ? 0.5 : angle / (2 * sine);
  return axis.map((t) => k * t);
}

function _splineSecondDerivative(y, h) {
  const n = y.length;
  const c = new Array(n).fill(0);
  const d = new Array(n).fill(0);
  for (let i = 1; i < n - 1; i++) {
    const m = 4 - c[i - 1];
    c[i] = 1 / m;
    d[i] = (6 * (y[i + 1] - 2 * y[i] + y[i - 1]) / (h * h) - d[i - 1]) / m;
  }
  const s = new Array(n).fill(0);
  for (let i = n - 2; i >= 1; i--) s[i] = d[i] - c[i] * s[i + 1];
  s[0] = s[1];
  s[n - 1] = s[n - 2];
  return s;
}

