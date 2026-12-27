"""
build_classroom.py — 经典场景：教室（程序化搭建，零外部资产）。

用法：
    blender -b -P build_classroom.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W] [--resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene classroom

产物（落 --out，默认 scripts/blender/scenes/out/）：
    classroom.png  预览帧
    classroom.glb  导演台布景（地面 z=0；含相机=视角提示）

看点：三排九套课桌椅朝黑板、讲台偏一侧；左墙三扇自发光窗打冷色日光；
相机在教室后排中线看黑板——典型「上课机位」。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (box, camera, export_glb, mat, parse_args, plane, point_light,
                        render, reset_scene, seat, world_background, write_seats)

NAME = "classroom"

W, D, H = 8.0, 6.0, 3.2  # 教室宽（x）/ 深（y）/ 层高


def build():
    reset_scene()
    plaster = mat("plaster", (0.75, 0.73, 0.68), roughness=0.9)
    floor_mat = mat("floor", (0.45, 0.4, 0.34), roughness=0.7)
    desk_top = mat("desk_top", (0.55, 0.4, 0.24), roughness=0.55)
    desk_metal = mat("desk_metal", (0.4, 0.42, 0.45), roughness=0.4, metallic=1.0)
    board = mat("board", (0.06, 0.16, 0.12), roughness=0.35)
    window_mat = mat("window", (0.8, 0.88, 1.0), roughness=0.2, emission=(0.78, 0.86, 1.0), emission_strength=0.8)

    # ── 壳体：地板 + 四面墙 ──
    plane("Floor", (W, D), (0, 0, 0), floor_mat)
    box("WallBack", (W, 0.12, H), (0, D / 2 + 0.06, H / 2), plaster)
    box("WallFront", (W, 0.12, H), (0, -D / 2 - 0.06, H / 2), plaster)
    box("WallL", (0.12, D, H), (-W / 2 - 0.06, 0, H / 2), plaster)
    box("WallR", (0.12, D, H), (W / 2 + 0.06, 0, H / 2), plaster)

    # ── 黑板（前墙中线）+ 粉笔槽 ──
    plane("Blackboard", (4.0, 1.4), (0, D / 2 - 0.02, 1.6), board, rot=(math.pi / 2, 0, 0))
    box("ChalkTray", (2.0, 0.12, 0.06), (0, D / 2 - 0.1, 0.85), desk_metal)

    # ── 讲台（前墙左段，避开右列课桌；原先靠右跟右列桌挤成一团）──
    box("TeacherDesk", (1.4, 0.6, 0.75), (-2.4, D / 2 - 0.8, 0.375), desk_top)
    # 面板前面原与箱体前面同在 y=1.90 —— 共面 z-fighting 一直闪；前移错开 0.04。
    box("TeacherDeskPanel", (1.3, 0.04, 0.6), (-2.4, D / 2 - 1.14, 0.35), desk_metal)

    # ── 三排九套课桌 + 椅（朝前墙）：列距 2.0 / 排距 1.5，居中对称 ──
    for row in range(3):
        ry = 1.4 - row * 1.5
        for col in range(3):
            cx = -2.0 + col * 2.0
            box("Desk%d%d" % (row, col), (1.2, 0.6, 0.06), (cx, ry, 0.72), desk_top)
            for sx in (-0.55, 0.55):
                box("DeskLeg%d%d%s" % (row, col, "L" if sx < 0 else "R"), (0.05, 0.5, 0.72),
                    (cx + sx, ry, 0.36), desk_metal)
            box("Chair%d%d" % (row, col), (0.42, 0.42, 0.05), (cx, ry - 0.75, 0.44), desk_top)
            box("ChairBack%d%d" % (row, col), (0.42, 0.05, 0.45), (cx, ry - 0.95, 0.7), desk_top)
            for sx in (-0.18, 0.18):
                for sy in (-0.18, 0.18):
                    box("ChairLeg%d%d%s%s" % (row, col, "L" if sx < 0 else "R", "L" if sy < 0 else "R"),
                        (0.03, 0.03, 0.44), (cx + sx, ry - 0.75 + sy, 0.22), desk_metal)
            # 座位锚点：椅背在 -y 侧（ry-0.95）→ 人朝 +y 看黑板 → rotY=π；
            # three 口径 z = -blender_y。
            seat(cx, -(ry - 0.75), math.pi, label="classroom-desk")

    # ── 左墙三扇窗：自发光窗面 + 冷色点光（日光从侧墙进来）──
    for wy in (-1.8, 0.0, 1.8):
        box("Window", (0.02, 1.3, 1.5), (-W / 2 + 0.02, wy, 1.7), window_mat)
        point_light("WindowGlow", (-W / 2 + 0.6, wy, 1.8), energy=30.0, color=(0.78, 0.86, 1.0), radius=0.35)

    # ── 环境 + 相机：后排中线看黑板 ──
    world_background((0.06, 0.07, 0.09), strength=0.3)
    camera("Cam", (0.8, -2.8, 1.7), (-0.3, 2.8, 1.2), lens=20)


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"), skip_prefixes=("Vol",))
    write_seats(out, NAME)


main()
