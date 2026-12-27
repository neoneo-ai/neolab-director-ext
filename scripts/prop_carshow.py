"""
prop_carshow.py — 把 BlenderKit「Animated Car Studio Showroom」的车体剥进道具库
（prop_bonebow.py 同款管线，scene 素材的口径适配）。

与骨弓（单件模型）的差别：
  · 这是 **scene** 素材（车 + 灯架 + 101m 背景幕 + 15 台相机）：带地面就只算场景，
    车体在素材里是干净的层级（空物体 Lamborghini Terzo Millennio 挂全部车件，
    地面 / 灯架 / 相机都是并列顶层件）→ 只留车体进道具库，其余全删；
  · 车体集合在素材 view layer 里带 exclude（不解开整台车出不了帧 / 进不了 glb）；
  · 方向不旋：车天然 Z-up 轮子朝下，glTF 导出器自会换 Y-up；getGlbTemplate 按
    「高度归一到 1m」，归一轴 = 车高 → 注册表 scale = 真实车高（米），不是长轴；
  · Blender 侧照旧缩 1/realHeight + bbox 居中，让 glb 文件本身就是「1m 高」那一把尺。

用法：blender -b --python prop_carshow.py
产物：lib/public/models/props/car_terzo.glb + preview/car_terzo.png + 注册表字段 JSON。
"""
import json
import os
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "blender", "scenes"))
import scene_bk
import scene_util

ASSET_ID = "ccbf6934-0f7b-43a4-9cd5-beba6494ca00"   # Animated Car Studio Showroom（3d cars studio）
CAR_ROOT = "Lamborghini Terzo Millennio"
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..",
                   "lib", "public", "models", "props")
GLB = os.path.join(OUT, "car_terzo.glb")


def mesh_bbox(objs):
    lo = Vector((1e9, 1e9, 1e9))
    hi = Vector((-1e9, -1e9, -1e9))
    for o in objs:
        for c in o.bound_box:
            w = o.matrix_world @ Vector(c)
            lo = Vector(map(min, lo, w))
            hi = Vector(map(max, hi, w))
    return lo, hi


def main():
    scene_bk.ensure_client()
    scene_util.reset_scene()   # 默认 startup Cube/Camera/Light 会进 bbox 和根选择
    asset = scene_bk.get_asset(ASSET_ID)
    if asset is None:
        raise RuntimeError("car: get_asset failed")
    if not scene_bk.place(asset, (0.0, 0.0, 0.0)):
        raise RuntimeError("car: place failed")
    # 素材自带「排除」的 view layer collection（实测车体集合 exclude=True）：
    # 出帧 / 导出吃 view layer，车会整台消失。道具要整台车，排除一律解开。
    def _unexclude(lc):
        lc.exclude = False
        for ch in lc.children:
            _unexclude(ch)
    _unexclude(bpy.context.view_layer.layer_collection)
    bpy.context.view_layer.update()

    # ── 压面：车体单件 21.5 万顶点、glb 18MB 全是几何（贴图才 30KB）──
    # 面数要按**求值后**的修改器栈量：车件带 Mirror + Subdivision，基面数才几千、
    # 求值后几十万（按基面数筛只筛得到 tires 一件）。place 的 decimate_new（0.3 /
    # 5 千面）同口径但只碰了一件；导演台几米外看不吃这档面数，0.25 再压一轮
    # （export_apply 烘进 glb）。加载器没接 DRACO / meshopt 解码器，压面是唯一
    # 不动加载侧的压缩口径。
    decimated = 0
    dg = bpy.context.evaluated_depsgraph_get()
    for o in bpy.data.objects:
        if o.type != "MESH":
            continue
        ev = o.evaluated_get(dg)
        if len(ev.data.polygons) <= 2000:
            continue
        md = o.modifiers.new("cardec", "DECIMATE")
        md.ratio = 0.25
        decimated += 1
    print("CAR_DECIMATED", decimated)

    # ── 剥离：只留车体层级，地面 / 灯架 / 相机全删（带地面就只算场景，不算道具）──
    car_root = bpy.data.objects.get(CAR_ROOT)
    if car_root is None:
        raise RuntimeError("car: no %r in scene" % CAR_ROOT)
    keep = {car_root} | set(car_root.children_recursive)
    for o in list(bpy.data.objects):
        if o not in keep:
            bpy.data.objects.remove(o, do_unlink=True)
    bpy.context.view_layer.update()
    meshes = [o for o in car_root.children_recursive if o.type == "MESH"]
    if not meshes:
        raise RuntimeError("car: car root has no mesh children")

    # ── 量：车体 bbox ──
    lo, hi = mesh_bbox(meshes)
    dims = hi - lo
    height = dims.z
    longest = max(dims)
    print("CAR_BBOX", tuple(round(v, 4) for v in dims),
          "height", round(height, 4), "longest", round(longest, 4))

    # ── 缩到 1m 高 + bbox 居中（方向不旋：Blender Z → glTF Y 由导出器换算）──
    tops = [o for o in bpy.data.objects if o.parent is None]
    if len(tops) != 1 or tops[0] != car_root:
        raise RuntimeError("car: expected single top-level root, got %r" % [o.name for o in tops])
    pivot = bpy.data.objects.new("CarPivot", None)
    bpy.context.scene.collection.objects.link(pivot)
    car_root.parent = pivot
    s = 1.0 / height
    pivot.scale = (s, s, s)
    bpy.context.view_layer.update()
    lo2, hi2 = mesh_bbox(meshes)
    pivot.location += -((lo2 + hi2) / 2)
    bpy.context.view_layer.update()

    # ── 导出 ──
    # Roughness 接在不认识的节点上时导出器直接丢：carPaint 实测 roughnessFactor 缺省 →
    # three 按 1.0 读，亮漆变哑光深灰（导演台里「颜色变了」的主因）。Metallic 缺省
    # 无碍（spec 默认 1.0，源就是 1.0）；Roughness 的 default_value 即源常数值，摘链写回。
    for mat in bpy.data.materials:
        nt = mat.node_tree
        if nt is None:
            continue
        for nd in nt.nodes:
            if nd.type != "BSDF_PRINCIPLED" or "Roughness" not in nd.inputs:
                continue
            sock = nd.inputs["Roughness"]
            if not sock.is_linked:
                continue
            v = sock.default_value
            for l in list(nt.links):
                if l.to_node == nd and l.to_socket == sock:
                    nt.links.remove(l)
            sock.default_value = v
    scene_util.export_glb(GLB)
    # 尾灯 ×27 / 前灯 ×60 的自发光强度进 three 的 ACES 会 clip 成粉白（红变白），
    # 封顶到 4：饱和端回红色，仍够发光档。
    scene_util.cap_emissive_strength(GLB, cap=4.0)
    # 灯罩 / 车窗 / glass 烘成玻璃口径（不透明自发光灯 → 透波玻璃灯罩）。
    scene_util.bake_car_glass(GLB)

    # ── 预览图：对着车拍（素材灯架已删，补一盏 area 兜底；world 只补个底）──
    ctr = (lo2 + hi2) / 2
    diag = (hi2 - lo2).length
    scene_util.camera("Cam", tuple(ctr + Vector((diag * 0.9, -diag * 0.9, diag * 0.45))),
                      tuple(ctr), lens=35)
    scene_util.area_light("Key", tuple(ctr + Vector((diag * 0.5, -diag * 0.4, diag * 0.8))),
                          tuple(ctr), energy=150, size=diag)
    scene_util.world_background((0.2, 0.2, 0.22), strength=0.5)
    scene_util.render(os.path.join(OUT, "preview"), "car_terzo", engine="CYCLES",
                      samples=24, resx=512, resy=512)

    # ── 注册表字段（写 index.json 用）──
    # 长轴在 Blender 是 Y（车长）→ glTF 局部 Z（Blender Z→glTF Y、Y→glTF Z）。
    bl_axis = int(dims.to_tuple().index(max(dims)))
    gltf_axis = {0: 0, 1: 2, 2: 1}[bl_axis]
    long_axis_local = [0, 0, 0]
    long_axis_local[gltf_axis] = 1
    print("CAR_REGISTRY", json.dumps({
        "file": "car_terzo.glb",
        "label": "Terzo Millennio 超跑",
        "scale": round(height, 4),
        "realLongM": round(longest, 4),
        "source": "blenderkit",
        "assetBaseId": asset.get("id"),
        "license": asset.get("licenseType", asset.get("license")),
        "sourceFormat": "blenderkit-glb-cleaned",
        "importedAt": "2026-12-27",
        "standing": False,
        "longAxisLocal": long_axis_local,
        "preview": "preview/car_terzo.png",
    }, ensure_ascii=False))


main()