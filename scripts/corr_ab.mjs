#!/usr/bin/env node
/**
 * corr_ab —— 矫正 shape key 的运行时 A/B：无头 Chrome 起 stage harness，
 * 套库姿势后导 clay 图（corr on / off 各一张）。
 *
 * 用法：node scripts/corr_ab.mjs [--char bodyFemaleCorr] [--id sweetan008-sitting-pose]
 */
import { writeFileSync } from 'node:fs';
import { serveStatic, launchChrome } from '../../3d-pose-art/tests/helpers/cdp.mjs';

const arg = (name, dflt) => {
  const key = '--' + name;
  const i = process.argv.indexOf(key);
  return i >= 0 ? process.argv[i + 1] : dflt;
};
const charKey = arg('char', 'bodyFemaleCorr');
const id = arg('id', 'sweetan008-sitting-pose');

const server = await serveStatic(process.cwd());
const chrome = await launchChrome({ width: 900, height: 900 });
try {
  await chrome.goto(`${server.url}/scripts/corr_harness.html`, 40000);
  await chrome.evalJs('window.__poseDebug.ready.then(() => window.__poseDebug.isReady())');
  const loaded = await chrome.evalJs(`(async () => {
    const d = window.__poseDebug;
    await d.switchCharacter(${JSON.stringify(charKey)});
    const r = await (await fetch('/pose-lib/poses/sit/${id}.scene.json')).json();
    d.applyRecords(r.subjects[0].bones, { clamp: false });
    d.clampPoseLimits();
    return d.characterKey;
  })()`);
  console.log('基座', loaded);
  console.log('boneProbe', JSON.stringify(await chrome.evalJs(`(() => {
    const hips = window.__poseDebug.memberHips()[0];
    const found = [];
    hips.traverse((o) => { if (/ForeArm|UpLeg/.test(o.name)) found.push(o.name); });
    return { root: hips.name, kids: hips.children.length, found: found.slice(0, 8) };
  })()`)));
  console.log('influences', JSON.stringify(await chrome.evalJs('window.__poseDebug.corrState()')));
  for (const [tag, v] of [['on', 1], ['off', 0]]) {
    await chrome.evalJs(`window.__poseDebug.setCorrectives(${v}); new Promise((r) => setTimeout(r, 300));`);
    console.log(tag, 'influences', JSON.stringify((await chrome.evalJs('window.__poseDebug.corrState()'))[0].infl.map((x) => +x.toFixed(2))));
    const url = await chrome.evalJs(
      `window.__poseDebug.exportClayImage({ view: 'front34', size: 560 })`,
    );
    writeFileSync(`scripts/blender/out/corr-app-${tag}.png`, Buffer.from(url.split(',')[1], 'base64'));
    console.log('✓', tag);
  }
} finally {
  chrome.close();
  await server.close();
}