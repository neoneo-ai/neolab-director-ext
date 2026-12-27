"""
build_office.py — 开放办公室布景（程序化搭建，零外部资产）。

用法：
    blender -b -P build_office.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W] [--resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene office

产物（落 --out，默认 scripts/blender/scenes/out/）：
    office.png  预览帧
    office.glb  导演台布景（表演地面 z=0）

看点：两排对坐工位（桌 + 显示器 + 隔断）、吸顶灯条、饮水柜——工作场景的高频戏位。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (box, camera, cylinder, export_glb, mat, parse_args, plane,
                        point_light, render, reset_scene, seat, world_background, write_seats)

NAME = "office"

W, D, H = 10.0, 7.0, 3.0


def build():
    reset_scene()
    carpet = mat("carpet", (0.30, 0.32, 0.36), roughness=1.0)
    wall = mat("wall", (0.84, 0.84, 0.82), roughness=0.9)
    desk = mat("desk", (0.72, 0.62, 0.48), roughness=0.5)
    part = mat("part", (0.45, 0.50, 0.58), roughness=0.9)
    partg = mat("partg", (0.70, 0.80, 0.86), roughness=0.3, transmission=0.5)  # 磨砂玻璃隔断
    glassf = mat("glassf", (0.75, 0.85, 0.90), roughness=0.05, transmission=0.8)  # 幕墙玻璃
    met = mat("met", (0.35, 0.36, 0.40), roughness=0.35, metallic=1.0)
    scr = mat("scr", (0.10, 0.12, 0.16), roughness=0.3,
              emission=(0.5, 0.65, 0.9), emission_strength=0.6)
    panel = mat("panel", (1.0, 0.97, 0.88), roughness=0.5,
                emission=(1.0, 0.96, 0.86), emission_strength=0.9)

    # ── 壳体 ──
    plane("Floor", (W, D), (0, 0, 0), carpet)
    box("Ceiling", (W, D, 0.08), (0, 0, H + 0.04), wall)
    box("WallFront", (W, 0.12, H), (0, -D / 2 - 0.06, H / 2), wall)
    box("WallL", (0.12, D, H), (-W / 2 - 0.06, 0, H / 2), wall)
    box("WallR", (0.12, D, H), (W / 2 + 0.06, 0, H / 2), wall)

    # ── 后墙 = 玻璃幕墙（竖梃 + 上下横梃 + 大玻璃）：办公室的「玻璃墙」 ──
    gy = D / 2
    box("CurtainGlass", (W - 0.1, 0.03, H - 0.2), (0, gy, H / 2), glassf)
    for mi, mx in enumerate((-4.0, -2.0, 0.0, 2.0, 4.0)):
        box("Mull%d" % mi, (0.07, 0.09, H), (mx, gy, H / 2), met)
    box("RailB", (W, 0.09, 0.12), (0, gy, 0.06), met)
    box("RailT", (W, 0.09, 0.12), (0, gy, H - 0.06), met)

    # ── 吸顶灯条 ×3 ──
    for i, ly in enumerate((-2.0, 0.0, 2.0)):
        box("CeilPanel%d" % i, (3.0, 0.4, 0.03), (0, ly, H - 0.02), panel)
        point_light("CeilGlow%d" % i, (0, ly, H - 0.25), energy=40.0,
                    color=(1.0, 0.97, 0.88), radius=0.3)

    # ── 工位 ×2 排（对坐）：桌 + 显示器 + 矮隔断 + 椅 ──
    def pod(cx, cy, flip):
        s = 1 if flip else -1
        box("DeskTop%d" % cx, (2.4, 0.7, 0.05), (cx, cy, 0.73), desk)
        for lx in (cx - 1.05, cx + 1.05):
            box("DeskLeg%d" % lx, (0.06, 0.6, 0.71), (lx, cy, 0.355), met)
        box("Partition%d" % cx, (2.4, 0.04, 0.45), (cx, cy + s * 0.37, 0.95), partg)
        for mx in (cx - 0.6, cx + 0.6):
            box("MonStand%d" % mx, (0.06, 0.06, 0.18), (mx, cy + s * 0.1, 0.85), met)
            box("MonScr%d" % mx, (0.5, 0.03, 0.32), (mx, cy + s * 0.12, 1.05), scr)
        box("ChairSeat%d" % cx, (0.44, 0.42, 0.06), (cx, cy - s * 0.75, 0.46), part)
        box("ChairBack%d" % cx, (0.44, 0.06, 0.48), (cx, cy - s * 0.95, 0.72), part)
        cylinder("ChairPost%d" % cx, 0.026, 0.4, (cx, cy - s * 0.75, 0.28), met, verts=12)
        # 座位锚点：椅背在椅座外侧（cy - s*0.95）→ 人朝 +s·y 对桌与显示器。
        # flip=False（s=-1）人朝 -y → three rotY=0；flip=True（s=+1）朝 +y → rotY=π。
        seat(cx, -(cy - s * 0.75), 0.0 if s < 0 else math.pi, label="office-desk")

    pod(-2.6, -1.2, False)
    pod(0.6, -1.2, False)
    pod(-2.6, 1.2, True)
    pod(0.6, 1.2, True)

    # ── 饮水柜（右墙前段）──
    box("Cooler", (0.4, 0.4, 1.0), (W / 2 - 0.4, -2.2, 0.5), wall)
    cylinder("CoolerJug", 0.14, 0.3, (W / 2 - 0.4, -2.2, 1.15),
             mat("jug", (0.6, 0.8, 0.9), roughness=0.2), verts=16)

    # ── 环境 + 相机 ──
    world_background((0.55, 0.65, 0.8), strength=0.6)
    camera("Cam", (-3.8, -3.0, 1.9), (1.2, 1.4, 0.9), lens=22)


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"), skip_prefixes=("Vol",))
    write_seats(out, NAME)


main()
