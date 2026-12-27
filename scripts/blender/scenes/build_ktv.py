"""
build_ktv.py — KTV 包厢布景（程序化搭建，零外部资产）。

用法：
    blender -b -P build_ktv.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W] [--resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene ktv

产物（落 --out，默认 scripts/blender/scenes/out/）：
    ktv.png  预览帧
    ktv.glb  导演台布景（表演地面 z=0；含相机=视角提示、霓虹灯带与屏幕辉光）

看点：L 型皮沙发围茶几、点歌屏自发光打冷蓝光、天花彩色射灯环、
墙脚品红/青色霓虹灯带洗墙、话筒与果盘落在茶几上——暗场包厢的「唱起来」气氛。
相机在包厢门角斜看全场。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (box, camera, cone, cylinder, emission_strength, export_glb, mat,
                        parse_args, plane, point_light, render, reset_scene, sphere,
                        world_background)

NAME = "ktv"

W, D, H = 7.0, 6.0, 2.9  # 包厢宽（x）/ 深（y）/ 层高

_refs: dict = {}


def build():
    reset_scene()
    floor_m = mat("floor", (0.10, 0.09, 0.12), roughness=0.25)
    wall = mat("wall", (0.14, 0.11, 0.16), roughness=0.9)
    wall_ac = mat("wall_ac", (0.20, 0.12, 0.22), roughness=0.85)
    leather = mat("leather", (0.30, 0.10, 0.14), roughness=0.55, sheen=0.5)
    leather2 = mat("leather2", (0.12, 0.16, 0.30), roughness=0.55, sheen=0.5)
    glass_top = mat("glass_top", (0.06, 0.06, 0.09), roughness=0.05)
    metal = mat("metal", (0.32, 0.32, 0.36), roughness=0.35, metallic=1.0)
    screen = mat("screen", (0.85, 0.92, 1.0), roughness=0.3,
                 emission=(0.55, 0.75, 1.0), emission_strength=1.8)
    neon_m = mat("neon_m", (0.9, 0.1, 0.5), roughness=0.4,
                 emission=(1.0, 0.12, 0.45), emission_strength=1.6)
    neon_c = mat("neon_c", (0.1, 0.7, 0.85), roughness=0.4,
                 emission=(0.15, 0.8, 1.0), emission_strength=1.6)
    _refs["sigM"] = emission_strength(neon_m)
    _refs["sigC"] = emission_strength(neon_c)
    fruit = mat("fruit", (0.9, 0.55, 0.12), roughness=0.6)

    # ── 壳体：暗色高光地板 + 四面墙（后墙主题色）+ 天花 ──
    plane("Floor", (W, D), (0, 0, 0), floor_m)
    box("Ceiling", (W, D, 0.08), (0, 0, H + 0.04), wall)
    box("WallBack", (W, 0.12, H), (0, D / 2 + 0.06, H / 2), wall_ac)
    box("WallFront", (W, 0.12, H), (0, -D / 2 - 0.06, H / 2), wall)
    box("WallL", (0.12, D, H), (-W / 2 - 0.06, 0, H / 2), wall)
    box("WallR", (0.12, D, H), (W / 2 + 0.06, 0, H / 2), wall)

    # ── 墙脚霓虹灯带（贴地一圈：品红左右墙、青色前墙）──
    box("NeonStripL", (0.04, D, 0.06), (-W / 2 + 0.03, 0, 0.08), neon_m)
    box("NeonStripR", (0.04, D, 0.06), (W / 2 - 0.03, 0, 0.08), neon_m)
    box("NeonStripF", (W, 0.04, 0.06), (0, -D / 2 + 0.03, 0.08), neon_c)
    point_light("GlowNeonM", (0, 0, 0.35), energy=25.0, color=(1.0, 0.2, 0.55), radius=0.5)
    point_light("GlowNeonC", (0, -D / 2 + 0.7, 0.3), energy=25.0, color=(0.2, 0.85, 1.0), radius=0.5)

    # ── 点歌屏 + 电视墙（后墙中线）：黑框 + 自发光屏面 + 冷蓝辉光 ──
    box("TvFrame", (2.8, 0.1, 1.7), (0, D / 2 - 0.02, 1.75), mat("tvf", (0.05, 0.05, 0.07), roughness=0.4))
    box("TvFace", (2.6, 0.02, 1.5), (0, D / 2 - 0.09, 1.75), screen)
    point_light("ScreenGlow", (0, D / 2 - 1.0, 1.8), energy=55.0,
                color=(0.5, 0.72, 1.0), radius=0.5)
    box("SongPanel", (0.5, 0.06, 0.7), (1.85, D / 2 - 0.15, 1.15),
        mat("song", (0.2, 0.5, 0.9), roughness=0.4, emission=(0.4, 0.7, 1.0), emission_strength=1.0))

    # ── L 型皮沙发：后墙长座 + 左墙短座（转角相接）──
    def sofa(name, cx, cy, w, d, m, rot=0.0):
        """座箱 + 靠背 + 两扶手；靠背建在 -y 侧，rot 绕组心 (cx,cy) 把整组转向：
        rot=π → 靠背在 +y（背贴后墙）、rot=π/2 → 靠背在 +x 侧、rot=-π/2 → 靠背在 -x（背贴左墙）。
        位置与朝向都绕组心换算（box 是轴对齐件，z 转时两轴一起转）。"""
        c, s = math.cos(rot), math.sin(rot)

        def place(px, py):
            dx, dy = px - cx, py - cy
            return (cx + dx * c - dy * s, cy + dx * s + dy * c)

        bx, by = place(cx, cy - d / 2 + 0.10)  # 靠背（-y 侧）
        lx, ly = place(cx - w / 2 + 0.10, cy)  # 左扶手
        rx, ry = place(cx + w / 2 - 0.10, cy)  # 右扶手
        box(name + "Base", (w, d, 0.32), (cx, cy, 0.28), m, bevel=0.05, rot=(0, 0, rot))
        box(name + "Back", (w, 0.20, 0.55), (bx, by, 0.62), m, bevel=0.06, rot=(0, 0, rot))
        box(name + "ArmL", (0.20, d, 0.32), (lx, ly, 0.55), m, bevel=0.06, rot=(0, 0, rot))
        box(name + "ArmR", (0.20, d, 0.32), (rx, ry, 0.55), m, bevel=0.06, rot=(0, 0, rot))

    sofa("SofaBackRow", 0, 2.35, 3.4, 0.95, leather, rot=math.pi)   # 背贴后墙、面朝茶几
    sofa("SofaSideRow", -2.75, 0.75, 2.2, 0.95, leather2, rot=-math.pi / 2)  # 背贴左墙

    # ── 茶几（玻璃台面 + 金属脚）+ 果盘 / 话筒 / 杯 ──
    tx, ty = -0.4, 0.7
    box("TableTop", (1.5, 0.8, 0.04), (tx, ty, 0.44), glass_top, bevel=0.01)
    for lx in (tx - 0.62, tx + 0.62):
        for ly in (ty - 0.3, ty + 0.3):
            cylinder("TableLeg", 0.025, 0.42, (lx, ly, 0.21), metal, verts=12)
    cone("FruitBowl", 0.20, 0.12, 0.08, (tx - 0.35, ty + 0.15, 0.50), metal)
    for i, (ox, oy, r) in enumerate(((0.0, 0.0, 0.045), (0.07, 0.03, 0.04), (-0.06, 0.04, 0.04), (0.02, -0.07, 0.038))):
        sphere("Fruit%d" % i, r, (tx - 0.35 + ox, ty + 0.15 + oy, 0.545), fruit)
    cylinder("Mic1", 0.018, 0.20, (tx + 0.3, ty - 0.12, 0.50), mat("mic", (0.15, 0.15, 0.18), roughness=0.4),
             rot=(math.radians(70), 0, 0.4), verts=12)
    sphere("MicHead1", 0.032, (tx + 0.345, ty - 0.19, 0.545), metal)
    cylinder("Cup1", 0.035, 0.08, (tx + 0.15, ty + 0.2, 0.5), mat("cup", (0.9, 0.9, 0.92), roughness=0.3), verts=16)

    # ── 音响两只（后墙两侧立地）+ 功放柜 ──
    for sx in (-2.6, 2.6):
        box("Speaker", (0.35, 0.3, 1.0), (sx, D / 2 - 0.35, 0.5),
            mat("spk", (0.07, 0.07, 0.09), roughness=0.7))
        cylinder("SpkCone", 0.11, 0.03, (sx, D / 2 - 0.51, 0.62),
                 mat("spkc", (0.2, 0.2, 0.24), roughness=0.8), rot=(math.pi / 2, 0, 0), verts=24)
    box("AmpCab", (0.9, 0.4, 0.7), (2.3, D / 2 - 0.4, 0.35), mat("amp", (0.12, 0.10, 0.10), roughness=0.6))

    # ── 天花彩色射灯环：4 盏小锥罩自发光 + 各自点光（红/绿/蓝/紫轮流）──
    ring_cols = (((1.0, 0.25, 0.2), "r"), ((0.3, 1.0, 0.4), "g"),
                 ((0.35, 0.5, 1.0), "b"), ((0.75, 0.35, 1.0), "p"))
    for i in range(4):
        th = i / 4 * 2 * math.pi + math.pi / 4
        rx, ry = math.cos(th) * 1.9, math.sin(th) * 1.5
        col, tag = ring_cols[i]
        cone("Canopy%d" % i, 0.10, 0.05, 0.14, (rx, ry, H - 0.08),
             mat("can%d" % i, col, roughness=0.4, emission=col, emission_strength=2.2))
        point_light("CanGlow%d" % i, (rx, ry, H - 0.35), energy=18.0, color=col, radius=0.1)

    # ── 环境 + 相机：门角（前墙右）斜看全场 ──
    world_background((0.03, 0.02, 0.05), strength=0.6)
    camera("Cam", (2.6, -2.4, 1.7), (-0.6, 1.2, 0.9), lens=20)


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"), skip_prefixes=("Vol",))


main()