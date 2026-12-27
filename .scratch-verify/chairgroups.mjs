// 模拟 sets.ts 的 buildGroups（world AABB + 0.05 膨胀并查集），验 meeting.glb 单椅是否成一组。
// glb accessor 自带 min/max（轴对齐局部包围盒），直接取用，不解析 bin。
import fs from "node:fs";

const b = fs.readFileSync("scripts/blender/scenes/out/meeting.glb");
const jl = b.readUInt32LE(12);
const j = JSON.parse(b.slice(20, 20 + jl).toString("utf8"));

function qToMat(q) {
  const [x, y, z, w] = q ?? [0, 0, 0, 1];
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}
const xf = (R, t, v) => [
  R[0] * v[0] + R[1] * v[1] + R[2] * v[2] + (t?.[0] ?? 0),
  R[3] * v[0] + R[4] * v[1] + R[5] * v[2] + (t?.[1] ?? 0),
  R[6] * v[0] + R[7] * v[1] + R[8] * v[2] + (t?.[2] ?? 0),
];

const items = [];
for (const ni of j.nodes ?? []) {
  if (!/Chair|Caster/.test(ni.name ?? "") || ni.mesh === undefined) continue;
  const R = qToMat(ni.rotation);
  let mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (const prim of j.meshes[ni.mesh].primitives) {
    const acc = j.accessors[prim.attributes.POSITION];
    for (const corner of [
      [acc.min[0], acc.min[1], acc.min[2]], [acc.max[0], acc.max[1], acc.max[2]],
      [acc.min[0], acc.max[1], acc.min[2]], [acc.max[0], acc.min[1], acc.max[2]],
      [acc.min[0], acc.min[1], acc.max[2]], [acc.max[0], acc.min[1], acc.min[2]],
      [acc.max[0], acc.max[1], acc.max[2]], [acc.min[0], acc.max[1], acc.max[2]],
    ]) {
      const w = xf(R, ni.translation, corner);
      for (let c = 0; c < 3; c++) { if (w[c] < mn[c]) mn[c] = w[c]; if (w[c] > mx[c]) mx[c] = w[c]; }
    }
  }
  items.push({ name: ni.name, mn, mx });
}
console.log("chair parts:", items.length);

// 并查集：expand 0.05 相交合并（与 sets.ts buildGroups 同口径）
const parent = items.map((_, i) => i);
const find = (i) => { while (parent[i] !== i) { parent[i] = parent[parent[i]]; i = parent[i]; } return i; };
for (let i = 0; i < items.length; i++)
  for (let k = i + 1; k < items.length; k++) {
    let hit = true;
    for (let c = 0; c < 3; c++)
      if (items[i].mx[c] + 0.05 < items[k].mn[c] || items[k].mx[c] + 0.05 < items[i].mn[c]) { hit = false; break; }
    if (hit) { const ra = find(i), rk = find(k); if (ra !== rk) parent[ra] = rk; }
  }

// 按座心聚组：每把椅子 = 一个 root；root 大小应 = 一件椅子的全部网格
const roots = new Map();
for (let i = 0; i < items.length; i++) {
  const r = find(i);
  if (!roots.has(r)) roots.set(r, []);
  roots.get(r).push(items[i].name);
}
let bad = 0;
for (const [, members] of roots) {
  const ok = members.length >= 13;  // 一把转椅 = 座+背+杆+5爪+5轮 = 13 件
  if (!ok) bad++;
  const seat = members.find(n => /^ChairSeat/.test(n));
  console.log(ok ? "OK " : "BAD", members.length + "件", seat ?? "(no seat)", members.length < 13 ? members.join(",") : "");
}
console.log(bad ? "SPLIT groups: " + bad : "ALL CHAIRS WHOLE");