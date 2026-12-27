"""
build_roof.py — 天台布景（程序化搭建，零外部资产，室外）。

用法：
    blender -b -P build_roof.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W] [--resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene roof

产物（落 --out，默认 scripts/blender/scenes/out/）：
    roof.png  预览帧
    roof.glb  导演台布景（表演地面 = 天台 z=0）

看点：女儿墙围合、水箱 + 空调外机 + 楼梯间 + 天线、远处城市楼群剪影 + 窗光——夜戏天台位。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (box, camera, cylinder, export_glb, mat, parse_args, plane,
                        point_light, render, reset_scene, sun, world_background)

NAME = "roof"

W, D = 10.0, 8.0  # 天台尺寸
H = 0.9           # 女儿墙高


def build():
    reset_scene()
    deck = mat("deck", (0.35, 0.35, 0.37), roughness=0.9)
    parapet = mat("parapet", (0.5, 0.5, 0.52), roughness=0.8)
    met = mat("met", (0.4, 0.4, 0.44), roughness=0.4, metallic=0.8)
    tank = mat("tank", (0.55, 0.57, 0.6), roughness=0.5, metallic=0.6)
    win = mat("win", (0.2, 0.25, 0.4), roughness=0.6,
              emission=(0.9, 0.75, 0.45), emission_strength=0.5)
    sky_b = mat("sky_b", (0.10, 0.13, 0.22), roughness=0.8)

    # ── 天台面 + 四面女儿墙 ──
    plane("Deck", (W, D), (0, 0, 0), deck)
    box("ParapetN", (W, 0.15, H), (0, D / 2, H / 2), parapet)
    box("ParapetS", (W, 0.15, H), (0, -D / 2, H / 2), parapet)
    box("ParapetW", (0.15, D, H), (-W / 2, 0, H / 2), parapet)
    box("ParapetE", (0.15, D, H), (W / 2, 0, H / 2), parapet)

    # ── 楼梯间 + 水箱 + 空调外机 + 天线 ──
    box("StairHouse", (1.6, 1.4, 1.6), (-W / 2 + 1.2, D / 2 - 1.1, 0.8), parapet)
    box("StairDoor", (0.06, 0.7, 1.3), (-W / 2 + 2.02, D / 2 - 1.1, 0.65), met)
    for lx in (-0.5, 0.5):
        for ly in (-0.5, 0.5):
            cylinder("TankLeg", 0.04, 0.5, (-2.0 + lx, -1.5 + ly, 0.25), met, verts=8)
    cylinder("Tank", 0.7, 1.1, (-2.0, -1.5, 1.05), tank, verts=20)
    for ax in (2.2, 3.1):
        box("ACU%d" % ax, (0.7, 0.6, 0.55), (ax, D / 2 - 0.9, 0.28), met)
        cylinder("ACUFan%d" % ax, 0.2, 0.06, (ax, D / 2 - 0.9, 0.56), met, verts=16)
    cylinder("Mast", 0.03, 2.6, (W / 2 - 0.6, -D / 2 + 0.8, 1.3), met, verts=8)

    # ── 远处城市楼群剪影（带窗光面）──
    for i, (bx, by, bh, bw) in enumerate(((-6, 7, 6, 2.2), (-3, 8, 9, 2.6), (0, 7.5, 5, 2.0),
                                          (3, 8, 8, 2.4), (6, 7, 6.5, 2.2))):
        box("Bld%d" % i, (bw, 1.6, bh), (bx, by, bh / 2), sky_b)
        box("BldWin%d" % i, (bw * 0.7, 0.04, bh * 0.75), (bx, by - 0.82, bh * 0.5), win)

    # ── 环境 + 相机：夜天台灯位 ──
    world_background((0.05, 0.07, 0.14), strength=0.6)
    sun("Moon", (0.4, 0.3, -0.7), energy=1.2, color=(0.7, 0.8, 1.0))
    point_light("DeckGlow", (0, 0, 2.2), energy=25.0, color=(0.8, 0.85, 1.0), radius=0.5)
    camera("Cam", (4.2, -3.6, 2.0), (-1.0, 1.0, 0.8), lens=24)


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"), skip_prefixes=("Vol",))


main()