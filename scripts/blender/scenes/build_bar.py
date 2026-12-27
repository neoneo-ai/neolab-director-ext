"""
build_bar.py — 酒吧布景（程序化搭建，零外部资产）。

用法：
    blender -b -P build_bar.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W] [--resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene bar

产物（落 --out，默认 scripts/blender/scenes/out/）：
    bar.png  预览帧
    bar.glb  导演台布景（表演地面 z=0）

看点：长吧台 + 酒架彩瓶、吧凳一排、台沿霓虹灯条、暗场 + 吧台聚光——夜戏社交位。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (box, camera, cone, cylinder, export_glb, mat, parse_args, plane,
                        point_light, render, reset_scene, seat, spot, world_background, write_seats)

NAME = "bar"

W, D, H = 7.0, 5.5, 2.8


def build():
    reset_scene()
    floor = mat("floor", (0.10, 0.08, 0.08), roughness=0.3)
    wall = mat("wall", (0.13, 0.10, 0.11), roughness=0.9)
    wood = mat("wood", (0.26, 0.16, 0.10), roughness=0.45)
    top = mat("top", (0.30, 0.22, 0.16), roughness=0.25)
    met = mat("met", (0.35, 0.35, 0.38), roughness=0.35, metallic=1.0)
    neon = mat("neon", (0.9, 0.3, 0.5), roughness=0.4,
               emission=(1.0, 0.25, 0.5), emission_strength=1.8)

    # ── 壳体 ──
    plane("Floor", (W, D), (0, 0, 0), floor)
    box("Ceiling", (W, D, 0.08), (0, 0, H + 0.04), wall)
    box("WallBack", (W, 0.12, H), (0, D / 2 + 0.06, H / 2), wall)
    box("WallFront", (W, 0.12, H), (0, -D / 2 - 0.06, H / 2), wall)
    box("WallL", (0.12, D, H), (-W / 2 - 0.06, 0, H / 2), wall)
    box("WallR", (0.12, D, H), (W / 2 + 0.06, 0, H / 2), wall)

    # ── 长吧台（后墙）+ 台面 + 台沿霓虹 ──
    box("Counter", (4.6, 0.7, 1.0), (0, D / 2 - 0.55, 0.5), wood)
    box("CounterTop", (4.8, 0.8, 0.06), (0, D / 2 - 0.55, 1.03), top)
    box("CounterNeon", (4.6, 0.04, 0.05), (0, D / 2 - 0.92, 0.85), neon)
    point_light("NeonGlow", (0, D / 2 - 1.2, 0.7), energy=20.0, color=(1.0, 0.3, 0.55), radius=0.4)

    # ── 酒架（后墙上）+ 彩瓶：瓶身 + 斜肩 + 瓶颈 + 瓶盖，才有瓶子样 ──
    for sz in (1.5, 1.9):
        box("Shelf%d" % sz, (4.0, 0.25, 0.04), (0, D / 2 - 0.18, sz), wood)
    cap = mat("cap", (0.75, 0.6, 0.3), roughness=0.3, metallic=0.7)
    bottle_cols = ((0.2, 0.6, 0.3), (0.7, 0.4, 0.1), (0.5, 0.2, 0.3), (0.2, 0.4, 0.7), (0.8, 0.7, 0.2))

    def bottle(name, x, y, z, col, h):
        m = mat(name + "_m", col, roughness=0.2)
        cylinder(name + "Body", 0.045, h, (x, y, z + h / 2), m, verts=12)
        cone(name + "Shoulder", 0.045, 0.014, 0.05, (x, y, z + h + 0.025), m, verts=12)
        cylinder(name + "Neck", 0.014, 0.07, (x, y, z + h + 0.085), m, verts=10)
        cylinder(name + "Cap", 0.017, 0.022, (x, y, z + h + 0.13), cap, verts=10)

    for r, sz in enumerate((1.52, 1.92)):
        for i in range(9):
            bottle("B%d_%d" % (r, i), -1.6 + i * 0.4, D / 2 - 0.18, sz + 0.02,
                   bottle_cols[(r + i) % 5], 0.16 + 0.02 * ((r + i) % 3))

    # ── 吧凳 ×4 ──
    for i, bx in enumerate((-1.6, -0.55, 0.55, 1.6)):
        # 凳面压到 ~0.48：sitChair 的髋在 ~0.5，凳面太高人会坐穿凳面。
        cylinder("StoolSeat%d" % i, 0.17, 0.06, (bx, D / 2 - 1.35, 0.45), wood, verts=20)
        cylinder("StoolPost%d" % i, 0.03, 0.42, (bx, D / 2 - 1.35, 0.21), met, verts=10)
        cylinder("StoolFoot%d" % i, 0.15, 0.03, (bx, D / 2 - 1.35, 0.02), met, verts=16)
        # 座位锚点：凳面在人腿下、吧台在 +y 侧 → 人朝 +y 对吧台 → rotY=π
        seat(bx, -(D / 2 - 1.35), math.pi, label="bar-stool")

    # ── 吧台聚光 ×2（暖光打台面）──
    for px in (-1.2, 1.2):
        spot("BarSpot%d" % px, (px, D / 2 - 0.6, H - 0.15), (px, D / 2 - 0.55, 1.0),
             energy=250.0, color=(1.0, 0.8, 0.6))
        cone("BarLamp%d" % px, 0.08, 0.03, 0.12, (px, D / 2 - 0.6, H - 0.1), met)

    # ── 环境 + 相机 ──
    world_background((0.05, 0.03, 0.04), strength=0.5)
    camera("Cam", (2.4, 0.9, 1.7), (-0.6, 2.2, 0.8), lens=22)   # 客侧看吧台（blender +y 才是吧台）


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"), skip_prefixes=("Vol",))
    write_seats(out, NAME)


main()
