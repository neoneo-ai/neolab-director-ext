/**
 * 姿态序列化（对应 ArtCraft BoneJSONHelper.ts → rigData）。
 * 只序列化髋骨子树的 position / quaternion，恢复时按 child 索引递归回填。
 */

/** 在骨架树中定位髋骨 */
export function findHipBone(root) {
  let found = null;
  root.traverse((b) => {
    if (b.isBone && b.name.toLowerCase().includes('mixamorighips')) found = b;
  });
  return found;
}

/** 骨骼 → 可 JSON 序列化的对象 */
export function boneToJSON(b) {
  return {
    name: b.name,
    position: b.position.toArray(),
    quaternion: b.quaternion.toArray(),
    children: b.children.filter((c) => c.isBone).map(boneToJSON),
  };
}

/**
 * 按索引递归回填：假设两棵树结构一致。
 * 对应 ArtCraft 的 applyBoneTree。
 */
export function applyBoneTree(boneNode, data) {
  boneNode.position.fromArray(data.position);
  boneNode.quaternion.fromArray(data.quaternion);
  const kids = boneNode.children.filter((c) => c.isBone);
  data.children.forEach((d, i) => {
    if (kids[i]) applyBoneTree(kids[i], d);
  });
}
