"""
build_street.py — 城市街道布景（程序化搭建，零外部资产，室外）。

用法：
    blender -b -P build_street.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W] [--resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene street

产物（落 --out，默认 scripts/blender/scenes/out/）：
    street.png  预览帧
    street.glb  导演台布景（表演地面 = 人行道 z=0）

看点：人行道 + 马路牙 + 斑马线、店面橱窗与招牌、路灯——接霓虹街的日间/夜间街景位。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (box, camera, cylinder, export_glb, mat, parse_args, plane,
                        point_light, render, reset_scene, sun, world_background)

NAME = "street"

W, D = 14.0, 8.0  # 街宽（x）/ 纵深（y）


def build():
    reset_scene()
    walk = mat("walk", (0.45, 0.45, 0.46), roughness=0.9)
    road = mat("road", (0.12, 0.12, 0.13), roughness=0.8)
    curb = mat("curb", (0.55, 0.55, 0.55), roughness=0.8)
    stripe = mat("stripe", (0.85, 0.85, 0.85), roughness=0.7)
    shop = mat("shop", (0.30, 0.32, 0.36), roughness=0.8)
    glass = mat("glass", (0.5, 0.7, 0.8), roughness=0.15)
    sign = mat("sign", (0.9, 0.4, 0.3), roughness=0.4,
               emission=(1.0, 0.45, 0.3), emission_strength=1.2)
    lamp = mat("lamp", (1.0, 0.9, 0.7), roughness=0.4,
               emission=(1.0, 0.88, 0.65), emission_strength=2.0)
    met = mat("met", (0.25, 0.25, 0.28), roughness=0.4, metallic=0.8)

    # ── 地面：人行道（y<0，z=0）+ 马路牙 + 沥青路（y>0）──
    plane("Sidewalk", (W, D / 2), (0, -D / 4, 0), walk)
    box("Curb", (W, 0.15, 0.15), (0, 0, 0.075), curb)
    plane("Road", (W, D / 2), (0, D / 4, 0.0), road)
    for i in range(6):  # 斑马线
        box("Zebra%d" % i, (0.5, 2.2, 0.02), (-2.5 + i * 1.0, D / 4, 0.01), stripe)

    # ── 店面一排（马路对面 = +y 边，朝相机）：墙 + 橱窗 + 招牌 + 门 ──
    for i, sx in enumerate((-4.5, -1.5, 1.5, 4.5)):
        box("Shop%d" % i, (2.8, 0.3, 3.2), (sx, D / 2 - 0.15, 1.6), shop)
        box("ShopGlass%d" % i, (1.6, 0.06, 1.4), (sx - 0.4, D / 2 - 0.32, 1.3), glass)
        box("ShopDoor%d" % i, (0.7, 0.06, 2.0), (sx + 0.9, D / 2 - 0.32, 1.0), met)
        box("ShopSign%d" % i, (2.0, 0.08, 0.5), (sx, D / 2 - 0.34, 2.6), sign)

    # ── 路灯 ×2（人行道边）──
    for px in (-3.0, 3.0):
        cylinder("LampPost%d" % px, 0.06, 3.4, (px, -0.6, 1.7), met, verts=12)
        box("LampArm%d" % px, (0.06, 0.8, 0.06), (px, -0.2, 3.35), met)
        box("LampHead%d" % px, (0.3, 0.5, 0.08), (px, 0.1, 3.3), lamp)
        point_light("LampGlow%d" % px, (px, 0.1, 3.1), energy=30.0, color=(1.0, 0.88, 0.65), radius=0.15)

    # ── 环境 + 相机：街角斜看 ──
    world_background((0.55, 0.65, 0.8), strength=0.5)
    sun("Sun", (0.5, 0.4, -0.8), energy=3.5)
    camera("Cam", (5.5, -3.2, 1.8), (-1.5, 1.5, 1.0), lens=24)


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"), skip_prefixes=("Vol",))


main()