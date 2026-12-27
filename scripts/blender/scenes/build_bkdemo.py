"""
build_bkdemo.py — BlenderKit 素材建景演示：程序化壳体 + BlenderKit 家具落场。

用法：
    blender -b -P build_bkdemo.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W --resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene bkdemo

产物（落 --out，默认 scripts/blender/scenes/out/）：
    bkdemo.png  预览帧
    bkdemo.glb  导演台布景（地面 z=0；含相机=视角提示）

看点：验证「BlenderKit 素材进建景流水线」全链路——椅子 / 桌子 / 植物由
scene_bk（搜索 + start_download + 泵 timer）从 BlenderKit 落场；壳体 / 灯光 /
相机仍程序化（scene_util）。素材下载走 BlenderKit client（headless 自动拉起），
落场后与程序化件同权：soften / render / glb 导出全走既有路径。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene_bk
from scene_util import (area_light, box, camera, export_glb, mat, parse_args,
                        plane, render, reset_scene, sun, world_background)

NAME = "bkdemo"

W, D, H = 5.0, 5.0, 2.7  # 房宽 / 房深（y 向）/ 层高


def build():
    reset_scene()
    plaster = mat("plaster", (0.72, 0.68, 0.62), roughness=0.9)
    wood = mat("wood", (0.38, 0.26, 0.16), roughness=0.6)
    rug = mat("rug", (0.42, 0.34, 0.30), roughness=0.98)

    # ── 壳体：地板 + 地毯 + 两面墙（开口朝相机）──
    plane("Floor", (W, D), (0, 0, 0), wood)
    plane("Rug", (2.6, 2.0), (0.1, -0.2, 0.005), rug)
    box("WallBack", (W, 0.12, H), (0, D / 2 + 0.06, H / 2), plaster)
    box("WallL", (0.12, D, H), (-W / 2 - 0.06, 0, H / 2), plaster)

    # ── BlenderKit 素材：椅 + 桌 + 植物 ──
    if not scene_bk.ensure_client():
        raise RuntimeError("bkdemo: BlenderKit client unreachable")

    scene_bk.place_first("chair", (-0.7, 0.5, 0.0), rotation=(0, 0, math.radians(140)))
    scene_bk.place_first("table", (0.8, 0.9, 0.0))
    scene_bk.place_first("plant", (-1.9, 1.9, 0.0))
    scene_bk.matte_plant()

    tris = sum(len(o.data.polygons) for o in bpy.data.objects if o.type == "MESH")
    print("BKDEMO_TRIS", tris)

    # ── 环境 + 相机 + 灯 ──
    # 太阳是布景上台唯一带得走的光（glTF punctual 只认 point/spot/directional，
    # area / world 出了 glb 就没了）；area 留给出帧预览做柔光主光。
    world_background((0.06, 0.06, 0.08), strength=0.5)
    camera("Cam", (3.1, -3.3, 2.0), (0.0, 0.4, 0.7), lens=30)
    sun("Sun", (-0.63, 0.57, -0.54), energy=4.0)
    area_light("Key", (2.2, -1.6, 2.5), (0, 0.4, 0.6), energy=150, size=2.0)
    area_light("Fill", (-2.4, -2.0, 1.8), (0, 0.4, 0.6), energy=90, size=2.0,
               color=(0.8, 0.85, 1.0))


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"))


main()