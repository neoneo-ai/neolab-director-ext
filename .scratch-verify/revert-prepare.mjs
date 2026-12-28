/* 一次性脚本：把 prepareBakedClip 回退到最小版（unitComp 换算、四元数原样） */
import fs from 'node:fs';
const p = 'lib/motion/motionClips.js';
let s = fs.readFileSync(p, 'utf8');
const start = 'export function prepareBakedClip';
const endMark = '/**\n * 素体自带动画 → 可复用动作片段（纯数据 Clip），带跨素体单位换算。';
const i = s.indexOf(start);
const j = s.indexOf(endMark);
if (i < 0 || j < 0 || j < i) { console.log('marker not found', i, j); process.exit(1); }
const fn = `export function prepareBakedClip(rawClip, targetChar = {}) {
  const clip = JSON.parse(JSON.stringify(rawClip));
  if (!Array.isArray(clip.tracks)) clip.tracks = [];

  /* 单位换算：clip 位置轨道是米（canonical unitComp=1）→ 乘目标 unitComp。
   * 四元数原样：canonical rest identity，局部四元数沿父链即目标世界朝向；
   * 不做 canonical→rest 对齐 —— soldier 那类 bind 翻转 + Character 朝向节点的骨架
   * 在这条路上会错朝向（整身趴地），动画面板已拦截 soldier 挂 canonical（见 AGENTS.md rig 边界）。 */
  const tgtUnit = Number(targetChar?.unitComp) || 1;
  if (Math.abs(tgtUnit - 1) > 0.001) {
    for (const track of clip.tracks) {
      if (track.channel !== 'position') continue;
      for (const key of track.keys) key.value = key.value.map((v) => v * tgtUnit);
    }
  }
  return clip;
}

`;
s = s.slice(0, i) + fn + s.slice(j);
fs.writeFileSync(p, s);
console.log('prepareBakedClip reverted to minimal version');