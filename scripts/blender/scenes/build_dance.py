"""
build_dance.py — 舞蹈排练室布景（程序化搭建，零外部资产）。

用法：
    blender -b -P build_dance.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W] [--resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene dance

产物（落 --out，默认 scripts/blender/scenes/out/）：
    dance.png  预览帧
    dance.glb  导演台布景（表演地面 z=0）

看点：木地板 + 整墙镜 + 把杆、吸顶灯条——排练 / 镜前戏位。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (box, camera, cylinder, export_glb, mat, parse_args, plane,
                        point_light, render, reset_scene, world_background)

NAME = "dance"

W, D, H = 8.0, 6.0, 3.2


def build():
    reset_scene()
    floor = mat("floor", (0.55, 0.40, 0.26), roughness=0.35)
    wall = mat("wall", (0.85, 0.84, 0.82), roughness=0.9)
    mirror = mat("mirror", (0.85, 0.9, 0.95), roughness=0.05, metallic=0.9)
    barre = mat("barre", (0.6, 0.5, 0.35), roughness=0.4)
    met = mat("met", (0.4, 0.4, 0.44), roughness=0.35, metallic=1.0)
    panel = mat("panel", (1.0, 0.98, 0.92), roughness=0.5,
                emission=(1.0, 0.97, 0.9), emission_strength=1.0)

    # ── 壳体 ──
    plane("Floor", (W, D), (0, 0, 0), floor)
    box("Ceiling", (W, D, 0.08), (0, 0, H + 0.04), wall)
    box("WallBack", (W, 0.12, H), (0, D / 2 + 0.06, H / 2), wall)
    box("WallFront", (W, 0.12, H), (0, -D / 2 - 0.06, H / 2), wall)
    box("WallL", (0.12, D, H), (-W / 2 - 0.06, 0, H / 2), wall)
    box("WallR", (0.12, D, H), (W / 2 + 0.06, 0, H / 2), wall)

    # ── 整墙镜（后墙）+ 镜下踢脚 ──
    box("MirrorWall", (W - 0.4, 0.04, 2.2), (0, D / 2 - 0.03, 1.3), mirror)
    box("MirrorKick", (W - 0.4, 0.06, 0.12), (0, D / 2 - 0.05, 0.06), met)

    # ── 把杆（左墙双层）──
    for bz in (0.8, 1.1):
        cylinder("Barre%d" % bz, 0.03, W - 1.0, (-W / 2 + 0.25, 0, bz), barre, rot=(math.pi / 2, 0, 0), verts=12)
    for py in (-2.0, 0.0, 2.0):
        cylinder("BarrePost%d" % py, 0.025, 1.1, (-W / 2 + 0.25, py, 0.55), met, verts=10)

    # ── 吸顶灯条 ×2 ──
    for i, ly in enumerate((-1.4, 1.4)):
        box("CeilPanel%d" % i, (3.0, 0.35, 0.03), (0, ly, H - 0.02), panel)
        point_light("CeilGlow%d" % i, (0, ly, H - 0.25), energy=35.0,
                    color=(1.0, 0.97, 0.9), radius=0.3)

    # ── 环境 + 相机 ──
    world_background((0.6, 0.62, 0.66), strength=0.3)
    camera("Cam", (3.2, -2.6, 1.7), (-0.8, 1.2, 1.0), lens=24)


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"), skip_prefixes=("Vol",))


main()