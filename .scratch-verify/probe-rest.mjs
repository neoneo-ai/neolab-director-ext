/* 只读探针：打印各素体加载瞬间（rest/bind）的骨骼局部四元数，供重定向修复定位 */
globalThis.self = globalThis;
import fs from 'node:fs';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

const short = (n) => String(n ?? '').replace(/^mixamorig\d*[:._-]*/i, '');

for (const key of ['soldier', 'ybot', 'bodyMale', 'bodyFemale']) {
  const file = `lib/public/models/${key}.glb`;
  if (!fs.existsSync(file)) { console.log(key, 'MISSING'); continue; }
  const buf = fs.readFileSync(file);
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  try {
    const gltf = await new GLTFLoader().parseAsync(ab, '');
    const bones = [];
    gltf.scene.traverse((o) => { if (o.isBone) bones.push(o); });
    const pick = (n) => bones.find((b) => short(b.name) === n);
    const q = (b) => (b ? [b.quaternion.x, b.quaternion.y, b.quaternion.z, b.quaternion.w].map((v) => +v.toFixed(3)) : null);
    const names = ['Hips', 'Spine', 'Spine1', 'Spine2', 'Neck', 'Head', 'LeftUpLeg', 'RightUpLeg', 'LeftArm', 'RightArm', 'LeftForeArm', 'RightForeArm'];
    const out = {};
    for (const n of names) out[n] = q(pick(n));
    const nonIdentity = bones.filter((b) => {
      const { x, y, z, w } = b.quaternion;
      return Math.abs(x) + Math.abs(y) + Math.abs(z) + Math.abs(w - 1) > 1e-4;
    });
    console.log(key, JSON.stringify(out));
    console.log(key, 'boneCount=', bones.length, 'nonIdentityRest=', nonIdentity.length,
      'sample=', nonIdentity.slice(0, 6).map((b) => `${short(b.name)}:[${b.quaternion.x.toFixed(2)},${b.quaternion.y.toFixed(2)},${b.quaternion.z.toFixed(2)},${b.quaternion.w.toFixed(2)}]`).join(' '));
  } catch (err) {
    console.log(key, 'PARSE FAIL:', err?.message ?? err);
  }
}