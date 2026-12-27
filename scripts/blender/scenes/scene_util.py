"""
scene_util.py — Blender 程序化建景脚本的共用搭建/渲染/导出助手（build_interior / build_stage 用）。

坐标系：Z-up、米；**表演地面 = z 0**（three.js 侧 y=0 即站立面，角色装进场景就落在地板/台面上）。
每个场景脚本只做「建 + 渲 + 导出」：
    blender -b -P build_xxx.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W --resy H]
产物：<dir>/<scene>.png 预览帧 + <dir>/<scene>.glb 导演台布景（Y-up，含相机与灯光）。
"""
import math
import os
import sys

import bpy
from mathutils import Vector


def parse_args():
    """blender -b -P x.py -- --key value … → dict（与 render_scene.py 同一约定）。"""
    argv = sys.argv
    cut = argv.index("--") + 1 if "--" in argv else len(argv)
    rest = argv[cut:]
    out = {}
    i = 0
    while i < len(rest):
        token = rest[i]
        if token.startswith("--"):
            key = token[2:]
            if i + 1 < len(rest) and not rest[i + 1].startswith("--"):
                out[key] = rest[i + 1]
                i += 2
            else:
                out[key] = True
                i += 1
        else:
            i += 1
    return out


# ── 座位锚点（seat anchors）：建景收尾时随 glb 出 <name>.seats.json 侧车 ──
# 导演台装载布景、开「带人物」且这套没存过 cast 时，自动把人放上这些座位
# 套坐姿（比一排站着的素体像戏）。坐标用导演台 three.js 口径的地面 (x, z)：
# Blender Z-up 导 glb 时 y → -z，所以写座位时传 z = -blender_y。
SEATS = []


def reset_scene():
    # 座位表随场景清：模块是单例，不清会把上一套景的座位带进下一套的侧车。
    SEATS.clear()
    bpy.ops.wm.read_homefile(use_empty=True)


def seat(x, z, rot_y=0.0, off=0.0, pose="sitChair", label=""):
    """记一个座位锚点。(x, z) = 座面中心的 three.js 地面坐标（z = -blender_y）；
    rot_y = 人的朝向弧度（背对椅背、面朝桌 / 屏）；off = 脚落点朝向前方的偏移
    （sitChair 的髋在脚后 off；默认 0 = 脚落座心，椅深小的场景给 0.34~0.42）；
    pose 用 lib/pose/presets.js 的预设 key。偏移逐场景显式给，改一处不波及别家。"""
    import math as _m
    SEATS.append({"x": round(x + off * _m.sin(rot_y), 3),
                  "z": round(z + off * _m.cos(rot_y), 3),
                  "rotY": rot_y, "pose": pose, "label": label})


def write_seats(out_dir, name):
    """出 <out_dir>/<name>.seats.json = {"seats": SEATS}：导演台 loadSet 用读 cast
    的同一条 reqJson 取它（host /scenes/file 路由认 out 目录里的任何文件名）。
    没记座位也照出空表——消费方按「空 = 不自动落座」处理，不必猜文件在不在。"""
    import json as _json
    os.makedirs(out_dir, exist_ok=True)
    dest = os.path.join(out_dir, name + ".seats.json")
    with open(dest, "w", encoding="utf-8") as f:
        _json.dump({"seats": SEATS}, f, ensure_ascii=False, indent=2)
    print("SCENE_SEATS_OK", dest, len(SEATS))


def mat(name, color, roughness=0.6, metallic=0.0, emission=None, emission_strength=0.0,
        transmission=0.0, sheen=None, alpha=1.0):
    """Principled 材质快设：节点名随 UI 语言本地化（中文档叫「原理化 BSDF」），按 type 找；
    插口名各版本有漂移且不吃本地化，逐个候选名尝试。"""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    bsdf = next((n for n in m.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
    if bsdf is None:
        bsdf = m.node_tree.nodes.new("ShaderNodeBsdfPrincipled")

    def put(names, value):
        for cand in names:
            if cand in bsdf.inputs:
                bsdf.inputs[cand].default_value = value
                return

    put(("Base Color",), (*color, 1.0))
    put(("Roughness",), roughness)
    put(("Metallic",), metallic)
    put(("Alpha",), alpha)
    put(("Transmission Weight", "Transmission"), transmission)
    if sheen is not None:
        put(("Sheen Weight", "Sheen"), sheen)
    if emission is not None:
        put(("Emission Color", "Emission"), (*emission, 1.0))
        put(("Emission Strength",), emission_strength)
    return m


def assign(obj, material):
    obj.data.materials.clear()
    obj.data.materials.append(material)
    return obj


def _link(obj):
    bpy.context.scene.collection.objects.link(obj)
    return obj


def box(name, size, loc, material=None, bevel=0.0, rot=(0.0, 0.0, 0.0)):
    """轴对齐长方体（size=三边长）：直接建顶点，避开 ops/scale，bevel 宽度才均匀。"""
    sx, sy, sz = size
    verts = [(-sx / 2, -sy / 2, -sz / 2), (sx / 2, -sy / 2, -sz / 2),
             (sx / 2, sy / 2, -sz / 2), (-sx / 2, sy / 2, -sz / 2),
             (-sx / 2, -sy / 2, sz / 2), (sx / 2, -sy / 2, sz / 2),
             (sx / 2, sy / 2, sz / 2), (-sx / 2, sy / 2, sz / 2)]
    faces = [(0, 3, 2, 1), (4, 5, 6, 7), (0, 1, 5, 4), (1, 2, 6, 5), (2, 3, 7, 6), (3, 0, 4, 7)]
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    obj = _link(bpy.data.objects.new(name, mesh))
    obj.location = loc
    obj.rotation_euler = rot
    if bevel > 0:
        b = obj.modifiers.new("Bevel", "BEVEL")
        b.width = bevel
        b.segments = 3
    if material:
        assign(obj, material)
    return obj


def cylinder(name, radius, depth, loc, material=None, rot=(0.0, 0.0, 0.0), verts=32):
    bpy.ops.mesh.primitive_cylinder_add(radius=radius, depth=depth, vertices=verts,
                                        location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    if material:
        assign(obj, material)
    return obj


def cone(name, r1, r2, depth, loc, material=None, rot=(0.0, 0.0, 0.0), verts=32):
    bpy.ops.mesh.primitive_cone_add(radius1=r1, radius2=r2, depth=depth, vertices=verts,
                                    location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    if material:
        assign(obj, material)
    return obj


def plane(name, size, loc, material=None, rot=(0.0, 0.0, 0.0)):
    bpy.ops.mesh.primitive_plane_add(size=1.0, location=loc, rotation=rot)
    obj = bpy.context.active_object
    obj.name = name
    obj.scale = (size[0], size[1], 1.0)
    if material:
        assign(obj, material)
    return obj


def sphere(name, radius, loc, material=None, subdiv=2):
    bpy.ops.mesh.primitive_ico_sphere_add(radius=radius, subdivisions=subdiv, location=loc)
    obj = bpy.context.active_object
    obj.name = name
    for p in obj.data.polygons:
        p.use_smooth = True
    if material:
        assign(obj, material)
    return obj


def curtain(name, width, height, pleats=10, amp=0.12, loc=(0, 0, 0), rot=(0, 0, 0), material=None):
    """褶皱幕布：XZ 网格细分后按正弦沿 Y 位移（越靠顶部褶越深），Solidify 出厚度。"""
    mesh = bpy.data.meshes.new(name)
    obj = _link(bpy.data.objects.new(name, mesh))
    sx = max(24, pleats * 6)
    sy = 8
    verts, faces = [], []
    for j in range(sy + 1):
        t = j / sy
        for i in range(sx + 1):
            x = -width / 2 + width * i / sx
            y = amp * (0.35 + 0.65 * t) * math.sin(x / width * pleats * 2.0 * math.pi)
            verts.append((x, y, height * t))
    for j in range(sy):
        for i in range(sx):
            a = j * (sx + 1) + i
            faces.append((a, a + 1, a + sx + 2, a + sx + 1))
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    for p in mesh.polygons:
        p.use_smooth = True
    obj.modifiers.new("Solidify", "SOLIDIFY").thickness = 0.04
    obj.location = loc
    obj.rotation_euler = rot
    if material:
        assign(obj, material)
    return obj


def volume_scatter(name, density=0.02, color=(1, 1, 1), anisotropy=0.3):
    """纯体积材质（无表面）：让聚光灯在 Cycles 里出可见光束。"""
    m = bpy.data.materials.new(name)
    m.use_nodes = True
    nt = m.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputMaterial")
    try:
        vol = nt.nodes.new("ShaderNodeVolumePrincipled")
        vol.inputs["Color"].default_value = (*color, 1.0)
        vol.inputs["Anisotropy"].default_value = anisotropy
    except RuntimeError:
        vol = nt.nodes.new("ShaderNodeVolumeScatter")
        vol.inputs["Color"].default_value = (*color, 1.0)
    vol.inputs["Density"].default_value = density
    vol_out = vol.outputs.get("Volume") or vol.outputs[0]
    nt.links.new(vol_out, out.inputs["Volume"])
    return m


def look_at(obj, target):
    d = Vector(target) - obj.location
    obj.rotation_euler = d.to_track_quat("-Z", "Y").to_euler()


def camera(name, loc, target, lens=35.0):
    data = bpy.data.cameras.new(name)
    data.lens = lens
    cam = _link(bpy.data.objects.new(name, data))
    cam.location = loc
    look_at(cam, target)
    bpy.context.scene.camera = cam
    return cam


def sun(name, direction, energy=4.0, angle=math.radians(2.0), color=(1.0, 0.96, 0.88)):
    data = bpy.data.lights.new(name, "SUN")
    data.energy = energy
    data.angle = angle
    data.color = color
    obj = _link(bpy.data.objects.new(name, data))
    obj.rotation_euler = Vector(direction).normalized().to_track_quat("-Z", "Y").to_euler()
    return obj


def area_light(name, loc, target, energy=100.0, size=1.0, color=(1, 1, 1)):
    data = bpy.data.lights.new(name, "AREA")
    data.energy = energy
    data.size = size
    data.color = color
    obj = _link(bpy.data.objects.new(name, data))
    obj.location = loc
    look_at(obj, target)
    return obj


def spot(name, loc, target, energy=800.0, color=(1, 1, 1), size=math.radians(28),
         blend=0.3, radius=0.08):
    data = bpy.data.lights.new(name, "SPOT")
    data.energy = energy
    data.color = color
    data.spot_size = size
    data.spot_blend = blend
    data.shadow_soft_size = radius
    obj = _link(bpy.data.objects.new(name, data))
    obj.location = loc
    look_at(obj, target)
    return obj


def point_light(name, loc, energy=40.0, color=(1, 1, 1), radius=0.08):
    data = bpy.data.lights.new(name, "POINT")
    data.energy = energy
    data.color = color
    data.shadow_soft_size = radius
    obj = _link(bpy.data.objects.new(name, data))
    obj.location = loc
    return obj


def world_background(color, strength=1.0):
    world = bpy.context.scene.world or bpy.data.worlds.new("World")
    bpy.context.scene.world = world
    world.use_nodes = True
    nt = world.node_tree
    nt.nodes.clear()
    out = nt.nodes.new("ShaderNodeOutputWorld")
    bg = nt.nodes.new("ShaderNodeBackground")
    bg.inputs["Color"].default_value = (*color, 1.0)
    bg.inputs["Strength"].default_value = strength
    nt.links.new(bg.outputs["Background"], out.inputs["Surface"])
    return world


def emission_strength(material):
    """Principled 的 Emission Strength 插口引用（动画逐帧改它 = 自发光闪烁）。"""
    bsdf = next(n for n in material.node_tree.nodes if n.type == "BSDF_PRINCIPLED")
    return bsdf.inputs["Emission Strength"]


def volume_density_socket(material):
    """体积材质（Principled Volume / Volume Scatter）的 Density 插口引用。"""
    node = next((n for n in material.node_tree.nodes
                 if n.type in ("VOLUME_PRINCIPLED", "VOLUME_SCATTER")), None)
    return node.inputs["Density"] if node else None


def render_animation(out_dir, name, frames, fps, animate, resx=854, resy=480, samples=24, device="auto"):
    """逐帧动画：animate(frame) 挂 render_pre，每帧渲染前回调一次改属性（确定性函数，无随机）。
    一次过 FFMPEG 出 <name>.mp4；另落 25% / 75% 两张海报帧 PNG 供肉眼验收动势。"""
    soften_edges()
    scene = _apply_engine("CYCLES", samples, device)
    scene.frame_start = 1
    scene.frame_end = max(2, frames)
    scene.render.fps = fps

    def _pre(*_args):
        animate(scene.frame_current)

    bpy.app.handlers.render_pre.append(_pre)
    try:
        scene.render.resolution_x = resx
        scene.render.resolution_y = resy
        # 5.2 起 file_format 的枚举按 media_type 门控：FFMPEG 只在 VIDEO 档下认。
        scene.render.image_settings.media_type = "VIDEO"
        scene.render.image_settings.file_format = "FFMPEG"
        scene.render.ffmpeg.format = "MPEG4"
        scene.render.ffmpeg.codec = "H264"
        scene.render.ffmpeg.constant_rate_factor = "MEDIUM"
        scene.render.filepath = os.path.join(out_dir, name + "_flip")
        bpy.ops.render.render(animation=True)
    finally:
        bpy.app.handlers.render_pre.remove(_pre)
    for f in os.listdir(out_dir):
        if f.startswith(name + "_flip") and f.endswith(".mp4"):
            os.replace(os.path.join(out_dir, f), os.path.join(out_dir, name + ".mp4"))
    scene.render.image_settings.media_type = "IMAGE"
    scene.render.image_settings.file_format = "PNG"
    for tag, fr in (("a", max(1, round(scene.frame_end * 0.25))), ("b", round(scene.frame_end * 0.75))):
        scene.frame_set(fr)
        animate(fr)
        scene.render.filepath = os.path.join(out_dir, "%s_%s" % (name, tag))
        bpy.ops.render.render(write_still=True)
    print("SCENE_ANIM_OK", os.path.join(out_dir, name + ".mp4"))


def enable_gpu(device="auto"):
    """Cycles 上 GPU：OPTIX 优先、CUDA / HIP / METAL / ONEAPI 兜底；一个都没有回 CPU。
    同后端去重（CUDA+OPTIX 同 use 会重复计数），返回用的后端名给调用方记账。"""
    if str(device).lower() == "cpu":
        return "cpu"
    addon = bpy.context.preferences.addons.get("cycles")
    if addon is None:
        return "cpu"
    prefs = addon.preferences
    for kind in ("OPTIX", "CUDA", "HIP", "METAL", "ONEAPI"):
        try:
            prefs.compute_device_type = kind
        except TypeError:
            continue
        try:
            prefs.get_devices()
        except AttributeError:
            prefs.refresh_devices()
        if not any(d.type == kind for d in prefs.devices):
            continue
        for d in prefs.devices:
            d.use = (d.type == kind)
        return kind
    return "cpu"


def _apply_engine(engine="CYCLES", samples=48, device="auto"):
    """渲染引擎 + 采样 + 设备一体设置：headless 无 GPU 时 enable_gpu 回 cpu 不报错。"""
    scene = bpy.context.scene
    table = {"workbench": "BLENDER_WORKBENCH", "wb": "BLENDER_WORKBENCH",
             "eevee": "BLENDER_EEVEE", "cycles": "CYCLES"}
    scene.render.engine = table.get(str(engine).lower(), str(engine))
    if scene.render.engine == "CYCLES" and hasattr(scene, "cycles"):
        scene.cycles.samples = max(1, samples)
        scene.cycles.use_denoising = True
        backend = enable_gpu(device)
        scene.cycles.device = "GPU" if backend != "cpu" else "CPU"
        print("SCENE_DEVICE", backend)
    return scene


def soften_edges(width=0.02, segments=2):
    """轻微圆角（2026-12-26 用户口径：棱角太多）：给场景全部网格件挂 Bevel 修改器，
    宽度按最薄边 40% 夹紧、角度限制只认尖棱——家具盒体上台不再像刀片。
    平面（零厚度）与 Vol* 视口件跳过。render / render_animation 入口统一调用。"""
    bpy.context.view_layer.update()
    for obj in bpy.context.scene.objects:
        if obj.type != "MESH" or obj.name.startswith("Vol"):
            continue
        d = obj.dimensions
        thin = min(d.x, d.y, d.z)
        if thin < 0.001:
            continue
        b = obj.modifiers.new("SoftenBevel", "BEVEL")
        b.width = min(width, thin * 0.4)
        b.segments = segments


def render(out_dir, name="preview", engine="CYCLES", samples=48, resx=1280, resy=720, device="auto"):
    """出一张预览帧到 <out_dir>/<name>.png。headless 无 GPU：默认 CYCLES（CPU 采样封顶由调用方给）。"""
    soften_edges()
    scene = _apply_engine(engine, samples, device)
    scene.render.resolution_x = resx
    scene.render.resolution_y = resy
    scene.render.image_settings.file_format = "PNG"
    os.makedirs(out_dir, exist_ok=True)
    # filepath 给「不带扩展名的完整名」：write_still 落 <name>.png（给目录会落 blend 名、
    # 给带扩展名的全名也认，唯独目录+分隔符这条会写成 未命名.png）。
    scene.render.filepath = os.path.join(out_dir, name)
    bpy.ops.render.render(write_still=True)
    final = os.path.join(out_dir, "%s.png" % name)
    print("SCENE_RENDER_OK", final if os.path.exists(final) else "MISSING " + final)


def compact_images(max_px: int = 512):
    """超 max_px 的贴图就内存里缩到 max_px：BlenderKit 素材带 2K/4K 贴图、PNG 直进
    glb 是 living/bkdemo 二百多 MB 的大头；舞台是几米外看的，喂视频生成更不需要
    高清——1K 砍到 512（像素 1/4）。带 alpha 的（叶抠图）也吃 WEBP——WEBP 有 alpha，
    JPEG 没有。"""
    n = 0
    for img in bpy.data.images:
        # 文件贴图的 source 是 FILE（不是 IMAGE——写错这过滤全跳过）；VIEWER /
        # GENERATED 不碰。
        if img.source != "FILE":
            continue
        # 懒加载：append 进来的贴图 has_data 可能还是 False（size 量不到），
        # 先 reload 把像素读进来再量再缩。
        if not img.has_data:
            try:
                img.reload()
            except Exception:
                continue
        w, h = img.size
        if max(w, h) > max_px:
            img.scale(max_px, max_px)
            n += 1
    print("GLB_IMG_SHRUNK", n)


def fix_webp_textures(path):
    """three r170 的 GLTFLoader 不认 EXT_texture_webp：texture 只有
    extensions.EXT_texture_webp.source、没有顶层 source → loader 读
    images[undefined].uri 直接炸（「Cannot read properties of undefined」）。
    导出器写 WEBP 必带这扩展；把 source 提顶层、删扩展——mime 仍是 webp，
    浏览器 ImageBitmap 原生解，r170 也认。"""
    import json as _json
    import struct
    with open(path, "rb") as f:
        data = f.read()
    jlen = struct.unpack_from("<I", data, 12)[0]
    js = _json.loads(data[20:20 + jlen].decode("utf-8"))
    n = 0
    for t in js.get("textures", []):
        ext = (t.get("extensions") or {}).get("EXT_texture_webp")
        if ext and t.get("source") is None:
            t["source"] = ext["source"]
            del t["extensions"]["EXT_texture_webp"]
            if not t["extensions"]:
                del t["extensions"]
            n += 1
    # 空 texture（导出器 webp 编码失败的件，texture 条目没 source）：被材质引用
    # 就炸 loader——引用槽删掉（含 extensions 里的 specular/sheen/... 槽；沙发
    # Cloth 的 normalTexture 实测中招）。引用判定看 texture.source 有没有，
    # 不是拿 texture 索引比 image 数——比错字段就漏（texture 25 < images 32 溜过）。
    def dangling_paths(obj, prefix, out):
        for k, v in list(obj.items()):
            if isinstance(v, dict) and isinstance(v.get("index"), int):
                t = js["textures"][v["index"]] if v["index"] < len(js["textures"]) else None
                if t is None or t.get("source") is None:
                    out.append(prefix + [k])
            elif isinstance(v, dict):
                dangling_paths(v, prefix + [k], out)

    m = 0
    for mat in js.get("materials", []):
        paths_ = []
        dangling_paths(mat, [], paths_)
        for p in paths_:
            node = mat
            for k in p[:-1]:
                node = node[k]
            del node[p[-1]]
            m += 1
    # 导出器把素材节点图解错槽：实测 Peru 沙发 cushion 的 baseColor ← Roughness 图、
    # pillow 的 baseColor ← Dark Wood_Normal（法线图的蓝紫直接显出来 = 斑驳藏青）。
    #  donor 取第一个 base color 槽名字干净的材质（_Normal / Roughness 开头的不算），
    #  把这些错槽指过去（gallery 里垫/枕与框同布）。注意 bt["index"] 是 texture 索引，
    #  图名要经 textures[i]["source"] 再取 images——直接当 image 索引会越界。
    def _img_name(ti):
        src = js["textures"][ti].get("source") if ti is not None and ti < len(js["textures"]) else None
        if src is None or src >= len(js["images"]):
            return ""
        return (js["images"][src].get("name") or "").lower()

    donor = None
    for mm in js.get("materials", []):
        bt = (mm.get("pbrMetallicRoughness") or {}).get("baseColorTexture")
        if not bt:
            continue
        nm = _img_name(bt["index"])
        if nm and not (nm.endswith("_normal") or nm.startswith("roughness")):
            donor = bt["index"]
            break
    k = 0
    if donor is not None:
        for mm in js.get("materials", []):
            bt = (mm.get("pbrMetallicRoughness") or {}).get("baseColorTexture")
            if not bt or bt["index"] == donor:
                continue
            nm = _img_name(bt["index"])
            if nm.endswith("_normal") or nm.startswith("roughness"):
                bt["index"] = donor
                k += 1
    if not n and not m and not k:
        print("GLB_WEBP_FIX 0 0 0")
        return
    new_json = _json.dumps(js, separators=(",", ":")).encode("utf-8")
    pad = (4 - len(new_json) % 4) % 4
    new_json += b" " * pad
    tail = data[20 + jlen:]  # BIN chunk（长度/类型/数据）原样搬
    total = 12 + (8 + len(new_json)) + (len(data) - (20 + jlen))
    with open(path, "wb") as f:
        f.write(data[0:8])                          # 0-7   magic glTF + version
        f.write(struct.pack("<I", total))           # 8-11  总长
        f.write(struct.pack("<I", len(new_json)))   # 12-15 chunk0 长
        f.write(data[16:20])                        # 16-19 chunk0 类型 JSON
        f.write(new_json)
        f.write(tail)
    print("GLB_WEBP_FIX", n, m, k)


def cap_emissive_strength(path, cap: float = 4.0):
    """KHR_materials_emissive_strength 封顶：Blender 素材的灯条 / 车灯常挂 ×27 / ×60
    的强度（Cycles + AgX 下只是「亮」），进导演台走 three 的 ACES 就clip成粉白——
    红尾灯实测 (1,0.01,0.01)×27 在 ACES 里出 (0.95,0.58,0.58) = 白里透红。
    强度折到 cap 以内：颜色回到饱和端，亮度仍够「发光」档。glb JSON 切片手术同
    fix_webp_textures（BIN chunk 原样搬）。"""
    import json as _json
    import struct
    with open(path, "rb") as f:
        data = f.read()
    jlen = struct.unpack_from("<I", data, 12)[0]
    js = _json.loads(data[20:20 + jlen].decode("utf-8"))
    n = 0
    for mm in js.get("materials", []):
        e = (mm.get("extensions") or {}).get("KHR_materials_emissive_strength")
        if not e:
            continue
        s = e.get("emissiveStrength", 1.0)
        if s > cap:
            e["emissiveStrength"] = cap
            n += 1
    if not n:
        print("GLB_EMISSIVE_CAP 0")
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
    print("GLB_EMISSIVE_CAP", n)


def bake_car_glass(path):
    """车灯 / 车窗 / glass 烘成玻璃口径（glb JSON 切片手术，同 cap_emissive_strength）。
    BlenderKit 车的灯常是不透明自发光（frontLight 黑底白发光、backLights 红发光——
    导演台里读作「塑料壳」不是灯罩玻璃），车窗近黑不透明，还有个空 glass 材质
    （导出器丢光 → three 按白金属哑光读 = 磨砂白块）。统一烘成透波玻璃：
    灯罩 transmission + 温和自发光（仍读作点亮的灯）、车窗深色透波、glass 补清玻璃。"""
    import json as _json
    import struct
    with open(path, "rb") as f:
        data = f.read()
    jlen = struct.unpack_from("<I", data, 12)[0]
    js = _json.loads(data[20:20 + jlen].decode("utf-8"))
    used = set(js.get("extensionsUsed") or [])
    patches = {
        "frontLight": dict(base=[0.85, 0.87, 0.9, 1], metal=0, rough=0.06,
                           emissive=[1, 1, 1], emit=2, tr=0.85, ior=1.5),
        "backLights": dict(base=[0.75, 0.02, 0.02, 1], rough=0.06,
                           emissive=[1, 0.04, 0.04], emit=2, tr=0.85, ior=1.5),
        "Windows": dict(base=[0.1, 0.1, 0.12, 1], metal=0, rough=0.05, tr=0.85, ior=1.5),
        "glass": dict(base=[1, 1, 1, 1], metal=0, rough=0.03, tr=1.0, ior=1.45),
    }
    n = 0
    for mm in js.get("materials", []):
        p = patches.get(mm.get("name"))
        if not p:
            continue
        pbr = mm.setdefault("pbrMetallicRoughness", {})
        pbr["baseColorFactor"] = p["base"]
        if "metal" in p:
            pbr["metallicFactor"] = p["metal"]
        pbr["roughnessFactor"] = p["rough"]
        if "emissive" in p:
            mm["emissiveFactor"] = p["emissive"]
        ext = mm.setdefault("extensions", {})
        ext["KHR_materials_transmission"] = {"transmissionFactor": p["tr"]}
        ext["KHR_materials_ior"] = {"ior": p["ior"]}
        used.add("KHR_materials_transmission")
        used.add("KHR_materials_ior")
        if "emit" in p:
            ext["KHR_materials_emissive_strength"] = {"emissiveStrength": p["emit"]}
            used.add("KHR_materials_emissive_strength")
        n += 1
    if not n:
        print("GLB_CAR_GLASS 0")
        return
    js["extensionsUsed"] = sorted(used)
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
    print("GLB_CAR_GLASS", n)


def bake_glass_alpha(path, alpha_map):
    """玻璃材质改 alpha 透波口径（glb JSON 切片手术）。导演台（three r170）里
    KHR_materials_transmission 出奶白不透明壳（车灯读作磨砂塑料、车窗不透），
    alphaMode BLEND + baseColorFactor alpha 才出透波。alpha_map：材质名 → alpha
    （越小越透）。transmission 归零避免奶白，透波走 alpha。"""
    import json as _json
    import struct
    with open(path, "rb") as f:
        data = f.read()
    jlen = struct.unpack_from("<I", data, 12)[0]
    js = _json.loads(data[20:20 + jlen].decode("utf-8"))
    n = 0
    for mm in js.get("materials", []):
        spec = alpha_map.get(mm.get("name"))
        if spec is None:
            continue
        a, white = spec if isinstance(spec, (list, tuple)) else (spec, False)
        mm["alphaMode"] = "BLEND"
        pbr = mm.setdefault("pbrMetallicRoughness", {})
        bc = pbr.setdefault("baseColorFactor", [1.0, 1.0, 1.0, 1.0])
        if white:
            bc[0] = bc[1] = bc[2] = 1.0
        bc[3] = a
        tr = (mm.get("extensions") or {}).get("KHR_materials_transmission")
        if tr:
            tr["transmissionFactor"] = 0.0
        n += 1
    if not n:
        print("GLB_GLASS_ALPHA 0")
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
    print("GLB_GLASS_ALPHA", n)


def export_glb(path, skip_prefixes=()):
    """场景 → .glb（导演台布景口径）：Z-up→Y-up 由导出器换算；灯光 / 相机 / 修改器全带上。
    相机进 glb 就是「视角提示」——导演台装载布景时拿它当机位。
    skip_prefixes：视口专用对象（如体积雾盒 Vol*——glTF 没有体积，进 three 会成一坨挡视线的实心盒）不进 glb。
    贴图先 compact_images 缩到 1K 再 WEBP 编码：工厂场景贴图本就小是 no-op，
    BlenderKit 素材场景从几百 MB 砍到几十 MB。"""
    parent = os.path.dirname(path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    # SoftenBevel 是预览帧的边高光；export_apply 会把它烘进 glb 且面数翻几倍
    # （bkscene 2.5M 面烘成 6M）——出 glb 前摘掉：布景喂视频生成，不吃这档高光。
    for o in bpy.data.objects:
        for md in list(o.modifiers):
            if md.name == "SoftenBevel":
                o.modifiers.remove(md)
    compact_images()
    use_selection = bool(skip_prefixes)
    if use_selection:
        bpy.ops.object.select_all(action="SELECT")
        prefixes = tuple(skip_prefixes)
        for o in bpy.context.scene.objects:
            if o.name.startswith(prefixes):
                o.select_set(False)
    try:
        bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=use_selection,
                                  export_lights=True, export_cameras=True, export_apply=True,
                                  export_image_format="WEBP", export_image_quality=80)
    except TypeError:
        # 版本参数名漂移：退最小参数，灯光 / 相机走导出器默认。
        bpy.ops.export_scene.gltf(filepath=path, export_format="GLB")
    fix_webp_textures(path)
    print("SCENE_GLB_OK", path, "%.1fMB" % (os.path.getsize(path) / 1e6))