"""
build_living.py — 经典场景：客厅（程序化搭建，零外部资产）。

用法：
    blender -b -P build_living.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W] [--resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene living

产物（落 --out，默认 scripts/blender/scenes/out/）：
    living.png  预览帧
    living.glb  导演台布景（地面 z=0；含相机=视角提示）

看点：沙发 + 茶几 + 电视墙（自发光屏冷光）+ 书架 + 落地灯暖光的家居暖调；
地毯压住会客区；相机在对角看沙发与电视墙。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (box, camera, cone, cylinder, curtain, export_glb, mat, parse_args,
                        plane, point_light, render, reset_scene, world_background)

NAME = "living"

W, D, H = 6.0, 5.0, 2.8  # 房宽 / 房深（y 向）/ 层高


def build():
    reset_scene()
    plaster = mat("plaster", (0.74, 0.7, 0.64), roughness=0.9)
    wood = mat("wood", (0.4, 0.28, 0.17), roughness=0.6)
    sofa = mat("sofa", (0.35, 0.38, 0.42), roughness=0.95)
    cushion = mat("cushion", (0.5, 0.44, 0.36), roughness=0.95)
    rug = mat("rug", (0.36, 0.3, 0.26), roughness=0.98)
    screen = mat("screen", (0.5, 0.65, 0.85), roughness=0.2, emission=(0.55, 0.7, 0.95), emission_strength=1.3)
    shade = mat("shade", (0.9, 0.8, 0.6), roughness=0.8, emission=(1.0, 0.8, 0.55), emission_strength=1.0)
    window_mat = mat("window", (0.8, 0.88, 1.0), roughness=0.2, emission=(0.75, 0.85, 1.0), emission_strength=0.8)
    curtain_mat = mat("curtain", (0.6, 0.56, 0.5), roughness=0.95)

    # ── 壳体：地板 + 地毯 + 四面墙 ──
    plane("Floor", (W, D), (0, 0, 0), wood)
    plane("Rug", (2.6, 1.8), (0, -0.3, 0.005), rug)
    box("WallBack", (W, 0.12, H), (0, D / 2 + 0.06, H / 2), plaster)
    box("WallFront", (W, 0.12, H), (0, -D / 2 - 0.06, H / 2), plaster)
    box("WallL", (0.12, D, H), (-W / 2 - 0.06, 0, H / 2), plaster)
    box("WallR", (0.12, D, H), (W / 2 + 0.06, 0, H / 2), plaster)

    # ── 沙发（靠后墙）：底座 + 靠背 + 两扶手 + 两坐垫 ──
    box("SofaBase", (2.2, 0.9, 0.35), (0, D / 2 - 0.6, 0.175), sofa)
    box("SofaBack", (2.2, 0.2, 0.55), (0, D / 2 - 0.15, 0.6), sofa)
    for sx in (-1.0, 1.0):
        box("SofaArm", (0.2, 0.9, 0.55), (sx * 1.2, D / 2 - 0.6, 0.45), sofa)
    box("Cushion1", (0.9, 0.7, 0.12), (-0.5, D / 2 - 0.65, 0.42), cushion, rot=(0, 0, 0.05))
    box("Cushion2", (0.9, 0.7, 0.12), (0.5, D / 2 - 0.65, 0.42), cushion, rot=(0, 0, -0.04))

    # ── 茶几（地毯上）：台面 + 四腿 ──
    box("TableTop", (1.1, 0.6, 0.05), (0, -0.3, 0.4), wood)
    for sx in (-0.5, 0.5):
        for sy in (-0.25, 0.25):
            cylinder("TableLeg", 0.025, 0.4, (sx, -0.3 + sy, 0.2), wood, verts=12)

    # ── 电视墙（前墙）：柜 + 自发光屏 + 屏前冷光 ──
    box("TvStand", (1.6, 0.4, 0.5), (0, -D / 2 + 0.3, 0.25), wood)
    box("TvScreen", (1.4, 0.04, 0.8), (0, -D / 2 + 0.16, 1.25), screen)
    point_light("TvGlow", (0, -D / 2 + 0.7, 1.25), energy=30.0, color=(0.55, 0.7, 0.95), radius=0.3)

    # ── 书架（左墙）+ 几本彩色书 ──
    box("Shelf", (0.3, 1.2, 1.8), (-W / 2 + 0.2, 0.8, 0.9), wood)
    for i, (sy, h, col) in enumerate(((-0.35, 0.3, (0.5, 0.2, 0.2)), (-0.1, 0.34, (0.2, 0.35, 0.5)), (0.15, 0.28, (0.4, 0.4, 0.2)))):
        box("Book%d" % i, (0.2, 0.06, h), (-W / 2 + 0.2, 0.8 + sy, 1.35), mat("book%d" % i, col, roughness=0.8))

    # ── 落地灯（右前角）：杆 + 暖光罩 ──
    cylinder("LampPole", 0.02, 1.4, (W / 2 - 0.5, -D / 2 + 0.6, 0.7), wood, verts=12)
    cone("LampShade", 0.16, 0.1, 0.22, (W / 2 - 0.5, -D / 2 + 0.6, 1.5), shade)
    point_light("LampGlow", (W / 2 - 0.5, -D / 2 + 0.6, 1.5), energy=28.0, color=(1.0, 0.8, 0.55), radius=0.08)

    # ── 右墙窗 + 窗帘 ──
    box("Window", (0.02, 1.2, 1.4), (W / 2 - 0.02, 0.4, 1.5), window_mat)
    point_light("WindowGlow", (W / 2 - 0.5, 0.4, 1.6), energy=35.0, color=(0.75, 0.85, 1.0), radius=0.3)
    curtain("Curtain", 0.5, 1.6, pleats=6, amp=0.06, loc=(W / 2 - 0.12, 1.15, 1.5), rot=(0, 0, math.pi / 2), material=curtain_mat)

    # ── 环境 + 相机：对角看沙发与电视墙 ──
    world_background((0.05, 0.05, 0.06), strength=0.25)
    camera("Cam", (-2.5, 2.0, 1.9), (1.4, -1.6, 0.8), lens=20)


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"), skip_prefixes=("Vol",))


main()