"""
build_interior.py — 室内场景：有阳光洒进来的客厅（程序化搭建，零外部资产）。

用法：
    blender -b -P build_interior.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W] [--resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene interior

产物（落 --out，默认 scripts/blender/scenes/out/）：
    interior.png  预览帧
    interior.glb  导演台布景（表演地面 z=0；含相机=视角提示、太阳/补光/台灯点光）

布局：6×5m 房间，右墙（x=+3）开窗，太阳从窗外斜入；沙发靠后墙、茶几+地毯、
落地灯、书架、盆栽、两幅挂画。相机在房间内部斜看全景。
"""
import math
import os
import random
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (area_light, box, camera, cone, cylinder, export_glb, mat, parse_args,
                        plane, point_light, render, reset_scene, sphere, sun, world_background)

NAME = "interior"


def build():
    reset_scene()
    rng = random.Random(7)
    W, D, H, T = 6.0, 5.0, 2.8, 0.1  # 房间宽 / 深 / 高 / 墙厚

    wood = mat("wood", (0.45, 0.30, 0.18), roughness=0.55)
    dark_wood = mat("dark_wood", (0.24, 0.15, 0.09), roughness=0.5)
    wall = mat("wall", (0.88, 0.85, 0.79), roughness=0.9)
    white = mat("white", (0.95, 0.95, 0.95), roughness=0.4)
    fabric = mat("fabric", (0.36, 0.40, 0.48), roughness=0.95, sheen=0.4)
    accent = mat("accent", (0.78, 0.55, 0.18), roughness=0.9)
    rug_mat = mat("rug", (0.55, 0.28, 0.20), roughness=1.0)
    metal = mat("metal", (0.35, 0.35, 0.38), roughness=0.35, metallic=1.0)
    terracotta = mat("terracotta", (0.62, 0.32, 0.20), roughness=0.8)
    leaf = mat("leaf", (0.18, 0.42, 0.16), roughness=0.8)
    glass = mat("glass", (0.92, 0.96, 1.0), roughness=0.03, transmission=1.0)
    shade = mat("shade", (1.0, 0.87, 0.66), roughness=0.6,
                emission=(1.0, 0.82, 0.55), emission_strength=4.0)

    # ── 外壳：地板 / 天花 / 三面墙；右墙留窗洞（y∈[-1.2,1.2]、z∈[0.9,2.2]）──
    plane("Floor", (W, D), (0, 0, 0), wood)
    box("Ceiling", (W + 2 * T, D + 2 * T, T), (0, 0, H + T / 2), wall)
    box("WallBack", (W + 2 * T, T, H), (0, D / 2 + T / 2, H / 2), wall)
    box("WallLeft", (T, D, H), (-W / 2 - T / 2, 0, H / 2), wall)
    box("WallFront", (W + 2 * T, T, H), (0, -D / 2 - T / 2, H / 2), wall)
    wy0, wy1, wz0, wz1 = -1.2, 1.2, 0.9, 2.2
    box("WallR_A", (T, wy0 + D / 2, H), (W / 2 + T / 2, (-D / 2 + wy0) / 2, H / 2), wall)
    box("WallR_B", (T, D / 2 - wy1, H), (W / 2 + T / 2, (wy1 + D / 2) / 2, H / 2), wall)
    box("WallR_C", (T, wy1 - wy0, wz0), (W / 2 + T / 2, 0, wz0 / 2), wall)
    box("WallR_D", (T, wy1 - wy0, H - wz1), (W / 2 + T / 2, 0, (wz1 + H) / 2), wall)
    box("WindowGlass", (0.02, wy1 - wy0, wz1 - wz0), (W / 2, 0, (wz0 + wz1) / 2), glass)
    for nm, sz, lc in (  # 窗框 + 中梃
        ("WinL", (0.12, 0.06, wz1 - wz0), (W / 2, wy0, (wz0 + wz1) / 2)),
        ("WinR", (0.12, 0.06, wz1 - wz0), (W / 2, wy1, (wz0 + wz1) / 2)),
        ("WinT", (0.12, wy1 - wy0 + 0.12, 0.06), (W / 2, 0, wz1)),
        ("WinB", (0.12, wy1 - wy0 + 0.12, 0.06), (W / 2, 0, wz0)),
        ("WinMullV", (0.08, 0.04, wz1 - wz0), (W / 2, 0, (wz0 + wz1) / 2)),
        ("WinMullH", (0.08, wy1 - wy0, 0.04), (W / 2, 0, (wz0 + wz1) / 2)),
    ):
        box(nm, sz, lc, white)

    # ── 沙发（靠后墙）+ 坐垫 / 靠垫 / 木脚 ──
    cx = -0.5
    box("SofaBase", (2.2, 0.9, 0.30), (cx, 2.0, 0.27), fabric, bevel=0.04)
    box("SofaBack", (2.2, 0.22, 0.62), (cx, 2.40, 0.62), fabric, bevel=0.05)
    box("SofaArmL", (0.24, 0.9, 0.34), (cx - 0.98, 2.0, 0.59), fabric, bevel=0.06)
    box("SofaArmR", (0.24, 0.9, 0.34), (cx + 0.98, 2.0, 0.59), fabric, bevel=0.06)
    box("CushionSeatA", (0.92, 0.60, 0.14), (cx - 0.48, 1.92, 0.49), accent, bevel=0.05)
    box("CushionSeatB", (0.92, 0.60, 0.14), (cx + 0.48, 1.92, 0.49), fabric, bevel=0.05)
    box("CushionBackA", (0.92, 0.16, 0.44), (cx - 0.48, 2.24, 0.74), fabric, bevel=0.05)
    box("CushionBackB", (0.92, 0.16, 0.44), (cx + 0.48, 2.24, 0.74), accent, bevel=0.05)
    for lx in (cx - 1.0, cx + 1.0):
        for ly in (1.62, 2.38):
            cylinder("SofaLeg", 0.028, 0.12, (lx, ly, 0.06), dark_wood, verts=12)

    # ── 茶几 + 桌面小物 + 地毯 ──
    box("TableTop", (1.1, 0.6, 0.05), (cx, 1.05, 0.44), dark_wood, bevel=0.015)
    for lx in (cx - 0.48, cx + 0.48):
        for ly in (0.81, 1.29):
            cylinder("TableLeg", 0.022, 0.42, (lx, ly, 0.21), metal, verts=12)
    box("Book1", (0.24, 0.17, 0.035), (cx - 0.25, 1.05, 0.485),
        mat("book1", (0.25, 0.35, 0.55), roughness=0.7))
    box("Book2", (0.22, 0.16, 0.03), (cx - 0.24, 1.06, 0.518),
        mat("book2", (0.60, 0.25, 0.20), roughness=0.7), rot=(0, 0, 0.3))
    cylinder("Mug", 0.04, 0.09, (cx + 0.3, 1.0, 0.51), white, verts=16)
    box("Rug", (2.8, 1.9, 0.015), (cx, 1.35, 0.008), rug_mat)

    # ── 落地灯（右后角）：灯罩自发光 + 罩内点光 ──
    lx, ly = 2.3, 2.0
    cylinder("LampBase", 0.15, 0.03, (lx, ly, 0.015), metal)
    cylinder("LampPole", 0.017, 1.42, (lx, ly, 0.74), metal, verts=12)
    cone("LampShade", 0.17, 0.11, 0.28, (lx, ly, 1.52), shade)
    point_light("LampGlow", (lx, ly, 1.46), energy=30.0, color=(1.0, 0.8, 0.55), radius=0.06)

    # ── 盆栽（右前角）──
    px, py = 2.5, -2.0
    cone("Pot", 0.17, 0.13, 0.26, (px, py, 0.13), terracotta)
    cylinder("Trunk", 0.02, 0.3, (px, py, 0.35), dark_wood, verts=8)
    for i, (r, dz, ox, oy) in enumerate(((0.20, 0.62, 0.0, 0.0), (0.15, 0.78, 0.12, 0.05),
                                         (0.14, 0.72, -0.10, -0.08), (0.12, 0.86, 0.02, -0.10))):
        sphere("Leaf%d" % i, r, (px + ox, py + oy, dz), leaf)

    # ── 书架（左墙）+ 随机书 ──
    bx = -2.82
    shelf_w = 1.2
    shelf_cy = -0.6
    for s in (-1, 1):
        box("ShelfSide", (0.3, 0.035, 1.8), (bx, shelf_cy + s * shelf_w / 2, 0.9), dark_wood)
    box("ShelfBackPanel", (0.02, shelf_w, 1.8), (bx - 0.14, shelf_cy, 0.9), dark_wood)
    levels = (0.06, 0.52, 0.98, 1.78)
    for lz in levels:
        box("ShelfBoard", (0.3, shelf_w, 0.035), (bx, shelf_cy, lz), dark_wood)
    book_colors = [(0.55, 0.20, 0.15), (0.20, 0.35, 0.50), (0.65, 0.50, 0.20),
                   (0.30, 0.45, 0.30), (0.45, 0.25, 0.45), (0.70, 0.60, 0.50)]
    for lz in levels[:3]:
        y = shelf_cy - shelf_w / 2 + 0.06
        while y < shelf_cy + shelf_w / 2 - 0.08:
            bw = rng.uniform(0.03, 0.055)
            if rng.random() < 0.12:  # 留空档，书脊才不像栅栏
                y += bw + rng.uniform(0.01, 0.05)
                continue
            bh = rng.uniform(0.22, 0.33)
            c = book_colors[rng.randrange(len(book_colors))]
            box("Book", (0.2, bw, bh), (bx + 0.02, y + bw / 2, lz + 0.018 + bh / 2),
                mat("bookc", c, roughness=0.75))
            y += bw + 0.004

    # ── 挂画 ×2（沙发上方后墙）──
    for i, (ax, col) in enumerate(((cx - 0.5, (0.15, 0.45, 0.45)), (cx + 0.5, (0.75, 0.55, 0.25)))):
        box("ArtFrame%d" % i, (0.52, 0.04, 0.68), (ax, D / 2 - 0.02, 1.72), dark_wood)
        box("ArtCanvas%d" % i, (0.44, 0.02, 0.60), (ax, D / 2 - 0.05, 1.72),
            mat("art%d" % i, col, roughness=0.6))

    # ── 光照：太阳穿窗 + 窗内冷补光 + 环境天光 ──
    sun("Sun", (-0.85, -0.30, -0.55), energy=6.5, angle=math.radians(1.2))
    area_light("WindowFill", (2.6, 0, 1.7), (-1.0, 0.3, 0.9), energy=40.0, size=2.0,
               color=(0.82, 0.88, 1.0))
    world_background((0.55, 0.68, 0.85), strength=0.3)

    # ── 相机：房间内斜看全景（进 glb 后兼作导演台的视角提示）──
    camera("Cam", (-2.3, -1.9, 1.5), (0.5, 0.9, 0.7), lens=24)


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"), skip_prefixes=("Vol",))


main()
