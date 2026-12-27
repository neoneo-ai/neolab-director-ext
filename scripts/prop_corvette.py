"""
prop_corvette.py — 把 BlenderKit「Corvette C7 Stingray」灌进道具库
（prop_carshow.py 同款管线；model 素材、无地面、无相机，比 carshow 少剥车那步）。

与骨弓（单件模型）的差别：
  · 面数按**求值后**的修改器栈量再压：素材自带 Mirror / Subdivision / bkdec 混挂，
    基面数会漏筛；导演台几米外看不吃这档面数，0.15 压一轮（export_apply 烘进 glb）；
  · Roughness 接在导出器不认的节点上会被丢（roughnessFactor 缺省 = three 按 1.0 读，
    亮漆变哑光）：导出前摘链烘回常数（本素材实测只有 Tire_rubber 中招）；
  · 导出器只认 Principled：node group 常量（车漆）与 Glass BSDF（玻璃）整条丢 →
    白金属铬面 / 奶白挡风。patch_materials 把 group 混色烘回 baseColorFactor、
    Glass BSDF 烘回 transmission（前挡透 / 侧后窗烟灰 / 灯罩磨砂）；
  · 灯是 Strength 0 的 Emission shader（源里灯默认关；导出器丢 Emission → 缺省
    不透明白 = 白尾灯管 / 白反射碗）。烘关灯态：反射碗亮金属铬、尾灯管暗红带
    一点自发光；
  · 自发光强度封顶 4：灯组 emission strength 进 three 的 ACES 会 clip 成粉白；
  · 方向不旋（轮子朝下）、缩 1/realHeight + bbox 居中；注册表 scale = 真实车高。

用法：blender -b --python prop_corvette.py
产物：lib/public/models/props/corvette_c7.glb + preview/corvette_c7.png + 注册表字段 JSON。
"""
import json
import os
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "blender", "scenes"))
import scene_bk
import scene_util

ASSET_ID = "a6abe2f680d546e7a4f824909109637f"   # Corvette C7 Stingray（Billy Mukhiddinov）
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..",
                   "lib", "public", "models", "props")
GLB = os.path.join(OUT, "corvette_c7.glb")


def mesh_bbox(objs):
    lo = Vector((1e9, 1e9, 1e9))
    hi = Vector((-1e9, -1e9, -1e9))
    for o in objs:
        for c in o.bound_box:
            w = o.matrix_world @ Vector(c)
            lo = Vector(map(min, lo, w))
            hi = Vector(map(max, hi, w))
    return lo, hi


def patch_materials(path, specs):
    """导出器丢的节点图在这里烘回 glTF：base / metal / rough / transmission / ior /
    emissiveFactor（Emission shader 灯关态也丢）。
    丢因实测两类：node group 内部常量（车漆）、Glass BSDF（玻璃——Cycles 靠
    Glass BSDF + Light Path 混 Transparent 出「相机射线才见玻璃」，导出器只认
    Principled 的 Transmission → 缺省 = 不透明白 → 挡风玻璃奶白一片）。
    glb JSON 切片手术同 cap_emissive_strength。"""
    import json as _json
    import struct
    with open(path, "rb") as f:
        data = f.read()
    jlen = struct.unpack_from("<I", data, 12)[0]
    js = _json.loads(data[20:20 + jlen].decode("utf-8"))
    n = 0
    for mm in js.get("materials", []):
        sp = specs.get(mm.get("name"))
        if not sp:
            continue
        p = mm.setdefault("pbrMetallicRoughness", {})
        if sp.get("base"):
            p["baseColorFactor"] = [sp["base"][0], sp["base"][1], sp["base"][2], 1.0]
        if sp.get("metal") is not None:
            p["metallicFactor"] = sp["metal"]
        if sp.get("rough") is not None:
            p["roughnessFactor"] = sp["rough"]
        ex = mm.setdefault("extensions", {})
        if sp.get("transmission") is not None:
            ex["KHR_materials_transmission"] = {"transmissionFactor": sp["transmission"]}
        if sp.get("ior") is not None:
            ex["KHR_materials_ior"] = {"ior": sp["ior"]}
        if sp.get("emis") is not None:
            mm["emissiveFactor"] = list(sp["emis"])
        n += 1
    if not n:
        print("GLB_MAT_FIX 0")
        return
    new_json = _json.dumps(js, separators=(",", ":")).encode("utf-8")
    pad = (4 - len(new_json) % 4) % 4
    new_json += b" " * pad
    tail = data[20 + jlen:]
    total = 12 + (8 + len(new_json)) + (len(data) - (20 + jlen))
    with open(path, "wb") as f:
        f.write(data[0:8])
        f.write(struct.pack("<I", total))
        f.write(struct.pack("<I", len(new_json)))
        f.write(data[16:20])
        f.write(new_json)
        f.write(tail)
    print("GLB_MAT_FIX", n)


def main():
    scene_bk.ensure_client()
    scene_util.reset_scene()
    asset = scene_bk.get_asset(ASSET_ID)
    if asset is None:
        raise RuntimeError("corvette: get_asset failed")
    if not scene_bk.place(asset, (0.0, 0.0, 0.0)):
        raise RuntimeError("corvette: place failed")
    # 素材 view layer 可能带 exclude 的 collection：出帧 / 导出吃 view layer，
    # 解不开整台车会缺件（carshow 实测坑，这里照解）。
    def _unexclude(lc):
        lc.exclude = False
        for ch in lc.children:
            _unexclude(ch)
    _unexclude(bpy.context.view_layer.layer_collection)
    bpy.context.view_layer.update()

    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    if not meshes:
        raise RuntimeError("corvette: no mesh after place")

    # ── 压面：求值后 >2000 面的件挂 Decimate 0.15（基面数漏筛 Mirror/Subdiv 件）──
    # 0.25 出 11.7MB 仍嫌大；导演台几米外 + 本件本就两轮 decimate（bkdec 0.3 在先），
    # 0.15 再收一轮（export_apply 烘进 glb）。
    decimated = 0
    dg = bpy.context.evaluated_depsgraph_get()
    for o in meshes:
        ev = o.evaluated_get(dg)
        if len(ev.data.polygons) <= 2000:
            continue
        md = o.modifiers.new("cardec", "DECIMATE")
        md.ratio = 0.15
        decimated += 1
    print("CORV_DECIMATED", decimated)

    # ── 量：bbox ──
    lo, hi = mesh_bbox(meshes)
    dims = hi - lo
    height = dims.z
    longest = max(dims)
    print("CORV_BBOX", tuple(round(v, 4) for v in dims),
          "height", round(height, 4), "longest", round(longest, 4))

    # ── 缩到 1m 高 + bbox 居中（方向不旋：Blender Z → glTF Y 由导出器换算）──
    tops = [o for o in bpy.data.objects if o.parent is None]
    if len(tops) != 1:
        raise RuntimeError("corvette: expected single top-level root, got %r"
                           % [o.name for o in tops])
    pivot = bpy.data.objects.new("CorvettePivot", None)
    bpy.context.scene.collection.objects.link(pivot)
    tops[0].parent = pivot
    s = 1.0 / height
    pivot.scale = (s, s, s)
    bpy.context.view_layer.update()
    lo2, hi2 = mesh_bbox(meshes)
    pivot.location += -((lo2 + hi2) / 2)
    bpy.context.view_layer.update()

    # ── Roughness 摘链烘常数（导出器不认的链接节点整条丢 → three 按 1.0 读）──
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

    # ── 导出 ──
    scene_util.export_glb(GLB)
    scene_util.cap_emissive_strength(GLB, cap=4.0)
    # 车漆色烘回 baseColorFactor：group 常量「Base Coat - Color 1/2 + Blend」混色；
    # Infinite_Black 是 Diffuse-only 纯黑（导出器也丢）；Brushed steel 是 Glossy-only
    # （Mix 链中值灰）。不烘 = 白金属 + clearcoat = 铬面（导演台实测）。
    paints = {}
    for m in bpy.data.materials:
        nt = m.node_tree
        if nt is None:
            continue
        for nd in nt.nodes:
            if nd.type == "GROUP" and "Base Coat - Color 1" in nd.inputs:
                c1 = nd.inputs["Base Coat - Color 1"].default_value
                c2 = nd.inputs["Base Coat - Color 2"].default_value
                bl = nd.inputs["Base Coat - Color Blend"].default_value
                paints[m.name] = [c1[i] * (1.0 - bl) + c2[i] * bl for i in range(3)]
            elif nd.type == "BSDF_DIFFUSE" and m.name == "Infinite_Black":
                c = nd.inputs["Color"].default_value
                paints[m.name] = [c[0], c[1], c[2]]
    if "Brushed steel" in bpy.data.materials:
        paints["Brushed steel"] = [0.124, 0.124, 0.124]
    specs = {k: {"base": v} for k, v in paints.items()}
    # 玻璃：源是 Glass BSDF + Light Path 混 Transparent（Cycles 口径「相机射线才见
    # 玻璃」），导出器只认 Principled 的 Transmission → 整条丢 → 不透明白 = 挡风
    # 玻璃奶白。烘回 glTF transmission：前挡近白透、侧后窗烟灰、灯罩磨砂。
    specs["Glass_Windshield"] = {"base": [0.9, 0.92, 0.92], "metal": 0, "rough": 0.02,
                                 "transmission": 1.0, "ior": 1.45}
    specs["Glass_Tinted"] = {"base": [0.516, 0.523, 0.517], "metal": 0, "rough": 0.02,
                             "transmission": 1.0, "ior": 1.45}
    specs["Glass_Headlight"] = {"base": [0.9, 0.9, 0.9], "metal": 0, "rough": 0.08,
                                "transmission": 0.85, "ior": 1.45}
    # 灯：Light / Light_Rear / Light_Rear_Red 是 Strength 0 的 Emission（源里灯默认
    # 关；Cycles 出黑，导出器丢 Emission shader → 缺省不透明白 = 白尾灯管 / 白反射碗）。
    # 烘「关灯态」：反射碗 = 亮金属铬，尾灯管 = 暗红透镜带一点自发光（台上读得出是灯）。
    specs["Light"] = {"base": [0.85, 0.85, 0.85], "metal": 1, "rough": 0.18}
    specs["Light_Rear"] = {"base": [0.85, 0.85, 0.85], "metal": 1, "rough": 0.18}
    specs["Light_Rear_Red"] = {"base": [0.381, 0.003, 0.0], "metal": 0, "rough": 0.25,
                               "emis": [0.381, 0.003, 0.0]}
    patch_materials(GLB, specs)
    # 玻璃 / 灯罩改 alpha 透波：KHR_materials_transmission 在导演台（three r170）出奶白
    # 不透明壳（车灯读作磨砂塑料），alphaMode BLEND + baseColorFactor alpha 才出透波。
    scene_util.bake_glass_alpha(GLB, {
        "Glass_Clear": [0.12, True], "Glass_Headlight": [0.12, True],
        "Glass_Clear_Ridged": [0.12, True], "Glass_Clear_Ridged_Unwraped": [0.12, True],
        "Glass_Tinted": 0.2, "Glass_Windshield": 0.2,
        "Glass_Red": 0.45, "Glass_Red_Bump": 0.45, "Glass_Red_Ridged": 0.45,
        "Glass_Red_Ridged_Unwraped": 0.45, "Glass_Red_Blured": 0.45,
        "Glass_Orange": 0.45, "Glass_Orange_Bump": 0.45,
    })
    print("CORV_PAINTS", {k: [round(v, 3) for v in val] for k, val in paints.items()})

    # ── 预览图：对着车拍（补一盏 area 兜底；world 只补个底）──
    ctr = (lo2 + hi2) / 2
    diag = (hi2 - lo2).length
    scene_util.camera("Cam", tuple(ctr + Vector((diag * 0.9, -diag * 0.9, diag * 0.45))),
                      tuple(ctr), lens=35)
    scene_util.area_light("Key", tuple(ctr + Vector((diag * 0.5, -diag * 0.4, diag * 0.8))),
                          tuple(ctr), energy=150, size=diag)
    scene_util.world_background((0.2, 0.2, 0.22), strength=0.5)
    scene_util.render(os.path.join(OUT, "preview"), "corvette_c7", engine="CYCLES",
                      samples=24, resx=512, resy=512)

    # ── 注册表字段（写 index.json 用）──
    # 长轴在 Blender 是 Y（车长）→ glTF 局部 Z（Blender Z→glTF Y、Y→glTF Z）。
    bl_axis = int(dims.to_tuple().index(max(dims)))
    gltf_axis = {0: 0, 1: 2, 2: 1}[bl_axis]
    long_axis_local = [0, 0, 0]
    long_axis_local[gltf_axis] = 1
    print("CORV_REGISTRY", json.dumps({
        "file": "corvette_c7.glb",
        "label": "Corvette C7 Stingray",
        "scale": round(height, 4),
        "realLongM": round(longest, 4),
        "source": "blenderkit",
        "assetBaseId": asset.get("id"),
        "license": asset.get("licenseType", asset.get("license")),
        "sourceFormat": "blenderkit-glb-cleaned",
        "importedAt": "2026-12-27",
        "standing": False,
        "longAxisLocal": long_axis_local,
        "preview": "preview/corvette_c7.png",
    }, ensure_ascii=False))


main()