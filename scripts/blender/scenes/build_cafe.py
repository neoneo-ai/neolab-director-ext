"""
build_cafe.py — 咖啡馆布景（程序化搭建，零外部资产）。

用法：
    blender -b -P build_cafe.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W] [--resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene cafe

产物（落 --out，默认 scripts/blender/scenes/out/）：
    cafe.png  预览帧
    cafe.glb  导演台布景（表演地面 z=0）

看点：吧台 + 意式机 + 菜单灯箱、散台圆桌配椅、左墙大窗透日光、吧台吊灯泡——暖色社交戏位。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (box, camera, cone, cylinder, export_glb, mat, parse_args, plane,
                        point_light, render, reset_scene, seat, world_background, write_seats)

NAME = "cafe"

W, D, H = 8.0, 6.0, 3.0


def build():
    reset_scene()
    floor = mat("floor", (0.35, 0.24, 0.16), roughness=0.4)
    wall = mat("wall", (0.78, 0.70, 0.60), roughness=0.9)
    wood = mat("wood", (0.30, 0.19, 0.12), roughness=0.5)
    steel = mat("steel", (0.55, 0.55, 0.58), roughness=0.3, metallic=1.0)
    fab = mat("fab", (0.45, 0.30, 0.26), roughness=0.9, sheen=0.3)
    menu = mat("menu", (0.95, 0.9, 0.8), roughness=0.4,
               emission=(1.0, 0.85, 0.6), emission_strength=1.2)
    bulb = mat("bulb", (1.0, 0.85, 0.6), roughness=0.4,
               emission=(1.0, 0.8, 0.55), emission_strength=2.5)
    day = mat("day", (0.85, 0.92, 1.0), roughness=0.4,
              emission=(0.8, 0.88, 1.0), emission_strength=1.0)

    # ── 壳体 ──
    plane("Floor", (W, D), (0, 0, 0), floor)
    box("Ceiling", (W, D, 0.08), (0, 0, H + 0.04), wall)
    box("WallBack", (W, 0.12, H), (0, D / 2 + 0.06, H / 2), wall)
    box("WallFront", (W, 0.12, H), (0, -D / 2 - 0.06, H / 2), wall)
    box("WallL", (0.12, D, H), (-W / 2 - 0.06, 0, H / 2), wall)
    box("WallR", (0.12, D, H), (W / 2 + 0.06, 0, H / 2), wall)

    # ── 左墙大窗（日光）──
    box("WinFrame", (0.06, 2.6, 1.7), (-W / 2 + 0.03, -0.6, 1.6), wood)
    box("WinGlass", (0.02, 2.4, 1.5), (-W / 2 + 0.06, -0.6, 1.6), day)
    point_light("DayGlow", (-W / 2 + 0.7, -0.6, 1.7), energy=40.0, color=(0.85, 0.92, 1.0), radius=0.4)

    # ── 吧台（后墙左段）+ 台面 + 意式机 + 菜单灯箱 + 杯架 ──
    box("Counter", (3.2, 0.7, 1.0), (-1.6, D / 2 - 0.5, 0.5), wood)
    box("CounterTop", (3.4, 0.8, 0.06), (-1.6, D / 2 - 0.5, 1.03), steel)
    box("Espresso", (0.45, 0.35, 0.4), (-2.4, D / 2 - 0.5, 1.26), steel)
    cylinder("EspGroup", 0.05, 0.12, (-2.4, D / 2 - 0.68, 1.15), steel, rot=(math.pi / 2, 0, 0), verts=12)
    box("MenuBoard", (1.6, 0.06, 0.7), (-0.6, D / 2 - 0.06, 1.9), menu)
    box("Shelf", (1.4, 0.25, 0.04), (1.6, D / 2 - 0.2, 1.5), wood)
    for i in range(5):
        cylinder("Cup%d" % i, 0.035, 0.08, (1.05 + i * 0.28, D / 2 - 0.2, 1.56), fab, verts=12)

    # ── 吧台吊灯泡 ×2（锥罩 + 点光）──
    for px in (-2.2, -1.0):
        cone("Pendant%d" % px, 0.09, 0.03, 0.12, (px, D / 2 - 0.5, 2.2), bulb)
        point_light("PendGlow%d" % px, (px, D / 2 - 0.5, 2.0), energy=18.0, color=(1.0, 0.8, 0.55), radius=0.08)

    # ── 散台圆桌 ×3 + 椅 ×2 ──
    def table(cx, cy):
        cylinder("TableTop%d" % cx, 0.35, 0.04, (cx, cy, 0.72), wood, verts=24)
        cylinder("TablePost%d" % cx, 0.04, 0.68, (cx, cy, 0.36), steel, verts=12)
        cylinder("TableFoot%d" % cx, 0.20, 0.03, (cx, cy, 0.02), steel, verts=20)

    def chair(cx, cy, dy):
        box("ChairSeat%d" % cx, (0.4, 0.4, 0.05), (cx, cy, 0.45), fab)
        box("ChairBack%d" % cx, (0.4, 0.05, 0.45), (cx, cy + dy, 0.7), fab)
        cylinder("ChairPost%d" % cx, 0.03, 0.42, (cx, cy, 0.22), steel, verts=10)
        cylinder("ChairFoot%d" % cx, 0.16, 0.03, (cx, cy, 0.02), steel, verts=16)

    table(1.6, -1.2)
    chair(1.6, -1.75, -0.22)
    chair(1.6, -0.65, 0.22)
    table(2.7, 0.7)
    chair(2.7, 0.15, -0.22)
    chair(2.7, 1.25, 0.22)
    table(0.6, 1.3)
    chair(0.6, 0.75, -0.22)
    chair(0.6, 1.85, 0.22)

    # ── 座位锚点（three 口径：z = -blender_y）：与上面六把椅子一一对应 ──
    # 椅背在 -y 侧（dy<0）→ 人朝 +y 对桌 → rotY=π；dy>0 → rotY=0。
    for cx, cy, dy in ((1.6, -1.75, -0.22), (1.6, -0.65, 0.22),
                       (2.7, 0.15, -0.22), (2.7, 1.25, 0.22),
                       (0.6, 0.75, -0.22), (0.6, 1.85, 0.22)):
        seat(cx, -cy, math.pi if dy < 0 else 0.0, label="cafe-chair")

    # ── 环境 + 相机 ──
    world_background((0.45, 0.40, 0.34), strength=0.35)
    camera("Cam", (3.3, -2.5, 1.8), (-1.0, 1.0, 1.0), lens=24)


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"), skip_prefixes=("Vol",))
    write_seats(out, NAME)


main()
