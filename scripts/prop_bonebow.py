"""
prop_bonebow.py — 把 BlenderKit 骨弓灌进道具库（prop:bk 管线丢失后的最小复刻）。

约定照 index.json 里 BlenderKit 导入件的口径：
  · glb 归一化到长轴 1m（旋转长轴到 local Y、缩放 1/realLongM）；
  · 注册表 scale = realLongM（米），gripSpecOf 照 scale 还原；
  · grab = 握点沿长轴的归一化位置；handleR/handleRm = 柄半径；
  · export_glb 同套紧凑管线（512 贴图 + WEBP + 摘 SoftenBevel + webp 修复）。

用法：blender -b --python prop_bonebow.py
产物：lib/public/models/props/bow_bone.glb + preview/bow_bone.png + 注册表字段 JSON。
"""
import json
import os
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "blender", "scenes"))
import scene_bk
import scene_util

ASSET_ID = "4e410267-4558-4356-bbd3-19af1c10a400"   # Stylized Hand-Painted Bone Bow
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..",
                   "lib", "public", "models", "props")
GLB = os.path.join(OUT, "bow_bone.glb")
PREVIEW = os.path.join(OUT, "preview", "bow_bone.png")


def main():
    scene_bk.ensure_client()
    scene_util.reset_scene()   # 默认 startup Cube/Camera/Light 会进 bbox 和根选择
    asset = scene_bk.get_asset(ASSET_ID)
    if asset is None:
        raise RuntimeError("bone bow: get_asset failed")
    if not scene_bk.place(asset, (0.0, 0.0, 0.0)):
        raise RuntimeError("bone bow: place failed")

    # ── 量：长轴 + 实长 ──
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    lo = Vector((1e9, 1e9, 1e9))
    hi = Vector((-1e9, -1e9, -1e9))
    for o in meshes:
        for c in o.bound_box:
            w = o.matrix_world @ Vector(c)
            lo = Vector(map(min, lo, w))
            hi = Vector(map(max, hi, w))
    dims = hi - lo
    axis = int(dims.to_tuple().index(max(dims)))          # 0=x 1=y 2=z
    real = dims[axis]
    print("BOW_BBOX", tuple(round(v, 4) for v in dims), "axis", axis, "real", round(real, 4))

    # ── 旋到长轴 = Y、缩到 1m、bbox 居中 ──
    # 道具管线约定「高度归一到 1m」（getGlbTemplate：底面中心为原点、Y 向归一）——
    # 既有件全是立起来（长轴局部 Y）的；骨弓躺平（长轴 glTF Z）会被模板按高度
    # 放大 37 倍。长轴先旋到 Blender Z（glTF 导出 Y-up：Blender Z → glTF Y）。
    tops = [o for o in bpy.data.objects if o.parent is None]
    if not tops:
        raise RuntimeError("bone bow: no top-level object after place")
    root = max(tops, key=lambda o: len(o.children_recursive))
    ctr = (lo + hi) / 2
    if axis == 0:
        root.rotation_euler = (0, -1.5707963, 0)     # +X → +Z
    elif axis == 1:
        root.rotation_euler = (1.5707963, 0, 0)      # +Y → +Z
    # axis 2：长轴已在 Z，不转
    s = 1.0 / real
    bpy.context.view_layer.update()
    # 缩 + 居中：改 root scale 后重算 bbox 再平移
    root.scale = (s, s, s)
    bpy.context.view_layer.update()
    lo2 = Vector((1e9, 1e9, 1e9))
    hi2 = Vector((-1e9, -1e9, -1e9))
    for o in meshes:
        for c in o.bound_box:
            w = o.matrix_world @ Vector(c)
            lo2 = Vector(map(min, lo2, w))
            hi2 = Vector(map(max, hi2, w))
    root.location += -((lo2 + hi2) / 2)
    bpy.context.view_layer.update()

    # ── 导出 ──
    scene_util.export_glb(GLB)

    # ── 预览图：就地拍一张（同出帧管线，512²）──
    scene_util.camera("Cam", (1.6, -1.6, 1.0), (0, 0, 0), lens=50)
    scene_util.area_light("Key", (1.5, -1.0, 2.0), (0, 0, 0), energy=120, size=1.5)
    scene_util.world_background((0.2, 0.2, 0.22), strength=0.6)
    scene_util.render(os.path.join(OUT, "preview"), "bow_bone", engine="CYCLES",
                      samples=24, resx=512, resy=512)

    # ── 注册表字段（写 index.json 用）──
    print("BOW_REGISTRY", json.dumps({
        "file": "bow_bone.glb",
        "label": "骨弓（Stylized）",
        "scale": round(real, 4),
        "realLongM": round(real, 4),
        "source": "blenderkit",
        "assetBaseId": asset.get("id"),
        "license": asset.get("licenseType", asset.get("license")),
        "sourceFormat": "blenderkit-glb-cleaned",
        "importedAt": "2026-12-27",
        "grab": 0.5,
        "handleR": 0.02,
        "handleRm": 0.02,
        "standing": False,
        "longAxisLocal": [0, 1, 0],
        "preview": "preview/bow_bone.png",
        "replaces": "builtin:bow",
    }, ensure_ascii=False))


main()