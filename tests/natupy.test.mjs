import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import zlib from 'node:zlib';
import { SwayModel, VOLUMES_ML, CONDITIONS, armSwing } from '../lib/core/natupy.js';

const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/natupy_ref.json', import.meta.url), 'utf8'));

let _allData = null;
function loadData(volume, condition) {
  if (!_allData) {
    const file = new URL('../lib/public/natupy/data.json.gz', import.meta.url);
    _allData = JSON.parse(zlib.gunzipSync(fs.readFileSync(file)).toString('utf8'));
  }
  return _allData[`${volume}_${condition}`];
}

test('JS 移植输出与 Python NatuPy 参考一致（400_none）', () => {
  for (const c of fixture.cases) {
    const data = loadData(c.volume, c.condition);
    const model = new SwayModel(c.volume, c.condition, {
      adult: true,
      side: c.side,
      softness: 1.25,
      damping: 0.8,
      data,
    });
    let worst = 0;
    for (let i = 0; i < fixture.drives.length; i++) {
      const moved = model.step(1 / fixture.fps, fixture.drives[i], fixture.arms[i]);
      const got = ['T1', 'N3', 'B3'].map((k) => moved[k]);
      for (let p = 0; p < 3; p++) {
        for (let a = 0; a < 3; a++) {
          worst = Math.max(worst, Math.abs(got[p][a] - c.frames[i][p][a]));
        }
      }
    }
    assert.ok(worst < 1e-12, `${c.volume}_${c.condition}_${c.side} 最大误差 ${worst}`);
  }
});

test('成年约束 / 参数校验 / 摆臂公式', () => {
  const data = loadData(400, 'none');
  assert.throws(() => new SwayModel(400, 'none', { data }), /adult/);
  assert.throws(() => new SwayModel(400, 'none', { adult: true, side: 'X', data }), /side/);
  assert.throws(() => new SwayModel(999, 'none', { adult: true, data }), /volume_ml/);
  assert.throws(() => new SwayModel(400, 'wedding', { adult: true, data }), /condition/);
  const m = new SwayModel(400, 'none', { adult: true, data });
  assert.throws(() => m.tune({ softness: 0.5 }), /softness/);
  assert.throws(() => m.tune({ damping: 2 }), /damping/);
  assert.throws(() => m.step(0, [0, 0, 0, 0, 0, 0, 0, 0, 0]), /dt/);
  assert.throws(() => m.step(1 / 60, [0, 0, 0, 0, 0, 0, 0, 0, 0], 2), /arm/);
  assert.equal(VOLUMES_ML.length, 9);
  assert.equal(CONDITIONS.length, 4);
  assert.equal(armSwing(30, -20), (30 - -20) / 62);
  assert.equal(armSwing(200, -200), 1);
});
