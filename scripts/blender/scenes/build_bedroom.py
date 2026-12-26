"""
build_bedroom.py — 经典场景：卧室（程序化搭建，零外部资产）。

用法：
    blender -b -P build_bedroom.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W] [--resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene bedroom

产物（落 --out，默认 scripts/blender/scenes/out/）：
    bedroom.png  预览帧
    bedroom.glb  导演台布景（地面 z=0；含相机=视角提示）

看点：暖色床头灯 + 冷色窗光的冷暖对打；床 / 床头柜 / 衣柜 / 地毯一件件摆；
窗帘用 curtain() 的褶皱面；相机在门口斜看床。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (box, camera, cone, curtain, cylinder, export_glb, mat, parse_args,
                        plane, point_light, render, reset_scene, world_background)

NAME = "bedroom"

W, D, H = 4.2, 4.8, 2.7  # 房宽 / 房深（y 向）/ 层高


def build():
    reset_scene()
    plaster = mat("plaster", (0.72, 0.68, 0.62), roughness=0.9)
    wood = mat("wood", (0.38, 0.26, 0.16), roughness=0.6)
    wood_dark = mat("wood_dark", (0.24, 0.16, 0.10), roughness=0.6)
    fabric = mat("fabric", (0.55, 0.52, 0.48), roughness=0.95)
    blanket = mat("blanket", (0.30, 0.36, 0.44), roughness=0.9)
    rug = mat("rug", (0.42, 0.34, 0.30), roughness=0.98)
    shade = mat("shade", (0.9, 0.8, 0.6), roughness=0.8, emission=(1.0, 0.82, 0.55), emission_strength=1.0)
    window_mat = mat("window", (0.8, 0.88, 1.0), roughness=0.2, emission=(0.75, 0.85, 1.0), emission_strength=0.8)
    curtain_mat = mat("curtain", (0.62, 0.58, 0.52), roughness=0.95)

    # ── 壳体：地板 + 地毯 + 三面墙 + 门侧留空墙 ──
    plane("Floor", (W, D), (0, 0, 0), wood)
    plane("Rug", (2.2, 1.6), (0.2, -0.4, 0.005), rug)
    box("WallBack", (W, 0.12, H), (0, D / 2 + 0.06, H / 2), plaster)
    box("WallL", (0.12, D, H), (-W / 2 - 0.06, 0, H / 2), plaster)
    box("WallR", (0.12, D, H), (W / 2 + 0.06, 0, H / 2), plaster)
    box("WallFront", (W, 0.12, H), (0, -D / 2 - 0.06, H / 2), plaster)

    # ── 床：框 + 床垫 + 两只枕头 + 搭毯（靠左墙）──
    bx = -W / 2 + 0.85
    box("BedFrame", (1.5, 2.0, 0.3), (bx, 0.9, 0.15), wood_dark)
    box("Mattress", (1.4, 1.9, 0.18), (bx, 0.9, 0.39), fabric)
    box("Pillow1", (0.55, 0.32, 0.12), (bx - 0.35, 1.62, 0.54), fabric, rot=(0, 0, 0.06))
    box("Pillow2", (0.55, 0.32, 0.12), (bx + 0.35, 1.62, 0.54), fabric, rot=(0, 0, -0.05))
    box("Blanket", (1.42, 1.1, 0.07), (bx, 0.35, 0.5), blanket)

    # ── 床头柜 + 台灯（暖光点光）──
    box("Nightstand", (0.45, 0.45, 0.5), (bx + 1.05, 1.6, 0.25), wood)
    cylinder("LampBase", 0.06, 0.02, (bx + 1.05, 1.6, 0.51), wood_dark, verts=16)
    cylinder("LampStem", 0.012, 0.28, (bx + 1.05, 1.6, 0.66), wood_dark, verts=8)
    cone("LampShade", 0.12, 0.08, 0.16, (bx + 1.05, 1.6, 0.86), shade)
    point_light("LampGlow", (bx + 1.05, 1.6, 0.86), energy=40.0, color=(1.0, 0.78, 0.5), radius=0.06)

    # ── 衣柜（靠后墙）+ 穿衣镜位留空 ──
    box("Wardrobe", (1.2, 0.55, 1.9), (0.9, D / 2 - 0.3, 0.95), wood_dark)
    box("WardrobeTrim", (1.2, 0.02, 1.9), (0.9, D / 2 - 0.58, 0.95), wood)

    # ── 右墙窗：自发光窗面 + 冷色点光 + 窗帘褶皱面 ──
    box("Window", (0.02, 1.2, 1.4), (W / 2 - 0.02, -0.6, 1.5), window_mat)
    point_light("WindowGlow", (W / 2 - 0.5, -0.6, 1.6), energy=80.0, color=(0.75, 0.85, 1.0), radius=0.3)
    curtain("Curtain", 0.5, 1.6, pleats=6, amp=0.06, loc=(W / 2 - 0.12, -1.35, 1.5), rot=(0, 0, math.pi / 2), material=curtain_mat)

    # ── 环境 + 相机：门口斜看床 ──
    world_background((0.05, 0.05, 0.07), strength=0.4)
    camera("Cam", (1.5, -1.9, 1.5), (bx + 0.2, 0.9, 0.8), lens=24)


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"), skip_prefixes=("Vol",))


main()