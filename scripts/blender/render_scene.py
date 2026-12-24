"""
render_scene.py — Blender headless 伴生脚本（导演台 → Blender 渲染腿的 Blender 侧）。

用法（Blender 侧）：
    blender -b -P render_scene.py -- --glb <scene.glb> --out <dir> [--frames N] [--engine E] [--resx W --resy H]

职责（最小闭环）：把导演台导出的 glb 导入 → 没有相机就补一台框住主体 → 没有光就补一盏太阳 →
按引擎出 N 帧 PNG。镜头 / 姿势 / 道具都在 glb 里（导演台导出时带上），这里只管「渲染」不管「摆」。
LLM 自动操作 Blender 的「look / 渲染配置」脚本由调用方拼在命令行或后续版本叠加（见 host 侧 runner）。

引擎默认 WORKBENCH：headless 无 GPU 也能出图（EEVEE 要 GL 上下文、Cycles CPU 慢），冒烟与默认用 WB，
要质量由调用方传 --engine CYCLES。
"""
import bpy
import math
import os
import sys

from mathutils import Vector


def _args():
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


def _engine(name):
    """友好名 → Blender 5.2 的渲染引擎枚举（WB/EEVEE/Cycles）。"""
    table = {
        "workbench": "BLENDER_WORKBENCH",
        "wb": "BLENDER_WORKBENCH",
        "eevee": "BLENDER_EEVEE",
        "cycles": "CYCLES",
    }
    return table.get(name.strip().lower(), name)


def _bbox(objs):
    mins = Vector((1e9, 1e9, 1e9))
    maxs = Vector((-1e9, -1e9, -1e9))
    for o in objs:
        for corner in o.bound_box:
            w = o.matrix_world @ Vector(corner)
            mins = Vector((min(mins.x, w.x), min(mins.y, w.y), min(mins.z, w.z)))
            maxs = Vector((max(maxs.x, w.x), max(maxs.y, w.y), max(maxs.z, w.z)))
    return mins, maxs


def main():
    a = _args()
    glb = str(a.get("glb", ""))
    out = str(a.get("out", os.path.join(os.getcwd(), "blender_out")))
    frames = int(a.get("frames", 1))
    fps = int(a.get("fps", 24))
    engine = _engine(str(a.get("engine", "WORKBENCH")))
    hdri = str(a.get("hdri", ""))
    res_x = int(a.get("resx", 960))
    res_y = int(a.get("resy", 540))
    if not glb or not os.path.exists(glb):
        print("BLENDER_RENDER_ERR glb missing:", glb)
        sys.exit(1)
    os.makedirs(out, exist_ok=True)

    bpy.ops.wm.read_homefile(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=glb)

    meshes = [o for o in bpy.context.scene.objects if o.type == "MESH"]
    if not meshes:
        print("BLENDER_RENDER_ERR glb has no mesh")
        sys.exit(1)

    # 相机：glb 自带就用（导演台导出机位，原样保留），没有才补一台框住主体。
    cam = next((o for o in bpy.context.scene.objects if o.type == "CAMERA"), None)
    created_cam = cam is None
    if created_cam:
        cam_data = bpy.data.cameras.new("Cam")
        cam = bpy.data.objects.new("Cam", cam_data)
        bpy.context.scene.collection.objects.link(cam)
    bpy.context.scene.camera = cam
    if created_cam:
        mins, maxs = _bbox(meshes)
        center = (mins + maxs) / 2.0
        span = max((maxs - mins).length, 0.5)
        cam.location = center + Vector((span * 0.8, -span, span * 0.5))
        cam.rotation_euler = (center - cam.location).to_track_quat("-Z", "Y").to_euler()

    # 光：glb 没带、也没给 HDRI 才补一盏太阳（HDRI 本身就是光；WORKBENCH 不吃光但 Cycles/EEVEE 要）。
    if not any(o.type == "LIGHT" for o in bpy.context.scene.objects) and not hdri:
        light_data = bpy.data.lights.new("Sun", "SUN")
        light_data.energy = 3.0
        light = bpy.data.objects.new("Sun", light_data)
        bpy.context.scene.collection.objects.link(light)
        light.rotation_euler = (math.radians(50), 0.0, math.radians(30))

    scene = bpy.context.scene
    # HDRI 环境光（IBL）：--hdri 给了就把 world 设成 Environment Texture —— 既当光照也当背景，
    # 出片级灯光的第一块。放在 look 之前，look 脚本仍可覆盖。
    if hdri and os.path.exists(hdri):
        world = scene.world or bpy.data.worlds.new("World")
        scene.world = world
        world.use_nodes = True
        nt = world.node_tree
        nt.nodes.clear()
        w_out = nt.nodes.new("ShaderNodeOutputWorld")
        w_bg = nt.nodes.new("ShaderNodeBackground")
        w_env = nt.nodes.new("ShaderNodeTexEnvironment")
        w_env.image = bpy.data.images.load(hdri)
        nt.links.new(w_env.outputs["Color"], w_bg.inputs["Color"])
        nt.links.new(w_bg.outputs["Background"], w_out.inputs["Surface"])
    scene.render.engine = engine
    scene.render.resolution_x = res_x
    scene.render.resolution_y = res_y
    scene.render.image_settings.file_format = "PNG"
    # 帧率与帧区间：glb 自带动画时逐帧 frame_set 采样出序列（无动画时各帧相同）。
    scene.render.fps = fps
    scene.frame_start = 1
    scene.frame_end = max(1, frames)
    # LLM look 脚本（--look）：场景已导入、基础相机/光/渲染已设好之后 exec，让模型的光照/
    # 材质/渲染意图覆盖默认值。失败只警告不崩（base 渲染仍出）。
    look = str(a.get("look", ""))
    if look and os.path.exists(look):
        try:
            with open(look, "r", encoding="utf-8") as fh:
                src = fh.read().strip()
            # LLM 常把代码包在 ```python 围栏里：剥掉再 compile，否则首行反引号直接 SyntaxError。
            if src.startswith("```"):
                src = src.split("\n", 1)[1] if "\n" in src else ""
                if src.rstrip().endswith("```"):
                    src = src.rstrip()[:-3]
            exec(compile(src, look, "exec"), {"bpy": bpy, "math": math, "os": os})
        except Exception as exc:  # noqa: BLE001
            print("BLENDER_LOOK_WARN", str(exc))
    # 预览限采样：LLM 常写 CYCLES 128（headless CPU 会慢到像卡死），封到 32。
    if scene.render.engine == "CYCLES" and hasattr(scene, "cycles"):
        scene.cycles.samples = min(int(getattr(scene.cycles, "samples", 32) or 32), 32)
    for f in range(max(1, frames)):
        scene.frame_set(f + 1)
        scene.render.filepath = os.path.join(out, "frame_%03d.png" % f)
        bpy.ops.render.render(write_still=True)
    print("BLENDER_RENDER_OK", out, max(1, frames))


main()