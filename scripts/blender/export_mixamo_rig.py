"""export_mixamo_rig.py — Mixamo 骨架 GLB → m2mr 用二进制 FBX rig（Blender headless）。

背景：m2mr（Motion2MixamoRig）的 assets/mixamo/ 要 Mixamo 角色 FBX（Adobe 账号下载）。
仓库自带的 ybot.glb 本身就是 Y Bot（CC0，PixelMannen；Mixamo 骨架：骨骼厘米制 +
Armature 0.01 缩放 + 网格米制），转成 FBX 即可免 Adobe 账号。

导出配方（2026-12-28 实测 v7400 验证）：
  1. 骨骼名 / 顶点组名 mixamorigXxx → mixamorig:Xxx（m2mr 映射表带冒号；顶点组必须
     同步改名，蒙皮权重按组名匹配骨骼）
  2. **不做 transform_apply** —— 保持 glTF 导入原样。Blender FBX 导出器的单位行为：
     Lcl Translation 按 BU 原样写（glTF 骨骼局部就是厘米数 → 落盘即厘米），
     Pose bind 矩阵 = BU 世界矩阵 ×100；Armature 的 0.01 恰好被 ×100 抵消：
     Pose = [R | t_cm]（线性部分纯旋转），正是 Mixamo / m2mr 解析器的口径。
     （apply 过反而错：骨骼世界打到米制 → Pose 线性部分 ×100 → verify_rest_fk 炸 ~171。）
  3. 导出二进制 FBX：不带动画、不补末端骨（ybot 自带 HeadTop_End / Toe_End）

验证口径（.scratch-verify/verify_rig.py，m2mr venv 里跑）——ybot.glb 实测：
  check_rig OK；髖骨 rest_world ≈ (0, 104, 2.08) cm；rest_fk_err 5.3e-06；
  rest_skin_err 8.8e-06 cm（网格/蒙皮一致，产物 GLB 的网格也可用）。

用法：blender -b -P export_mixamo_rig.py -- --glb <in.glb> --fbx <out.fbx>
"""
import sys

import bpy

argv = sys.argv[sys.argv.index("--") + 1:] if "--" in sys.argv else []


def arg(name, dflt=None):
    i = argv.index(name) if name in argv else -1
    return argv[i + 1] if i >= 0 and i + 1 < len(argv) else dflt


glb_path = arg("--glb")
fbx_path = arg("--fbx")
if not glb_path or not fbx_path:
    raise SystemExit("usage: --glb <in.glb> --fbx <out.fbx>")


def colon(name: str) -> str:
    """mixamorigHips → mixamorig:Hips；mixamorig1Hips → mixamorig1:Hips（m2mr 前缀正则允许数字）。"""
    if not name.startswith("mixamorig") or ":" in name:
        return name
    rest = name[len("mixamorig"):]
    i = 0
    while i < len(rest) and rest[i].isdigit():
        i += 1
    return f"mixamorig{rest[:i]}:{rest[i:]}"


bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=glb_path)

armatures = [o for o in bpy.data.objects if o.type == "ARMATURE"]
meshes = [o for o in bpy.data.objects if o.type == "MESH"]
if not armatures:
    raise SystemExit("glb 里没有 armature")
if not meshes:
    raise SystemExit("glb 里没有网格（m2mr load_character_asset 要蒙皮网格）")

# 1) 骨骼 + 顶点组同步加冒号
for arm in armatures:
    for bone in arm.data.bones:
        bone.name = colon(bone.name)
for m in meshes:
    for vg in m.vertex_groups:
        vg.name = colon(vg.name)

# 2) 不做任何变换烘焙（见 docstring 第 2 条）——保持导入原样，导出器的 ×100 恰好
#    抵消 Armature 的 0.01，落盘即 Mixamo 厘米口径。

# 3) 导出二进制 FBX
bpy.ops.export_scene.fbx(
    filepath=fbx_path,
    use_selection=False,
    object_types={"ARMATURE", "MESH"},
    add_leaf_bones=False,
    bake_anim=False,
    embed_textures=True,
    path_mode="AUTO",
)
print(f"EXPORT_RIG_OK {fbx_path}")