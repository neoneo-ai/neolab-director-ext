"""
build_stage.py — 舞台场景：剧场镜框式舞台（程序化搭建，零外部资产）。

用法：
    blender -b -P build_stage.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W] [--resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene stage

产物（落 --out，默认 scripts/blender/scenes/out/）：
    stage.png  预览帧
    stage.glb  导演台布景（**台面 = z 0**：角色装进来就站在台面上；含相机与全部灯光）

布局：10×6m 台身（台面高 0.8 → 建景时整体下移，台面落在 z=0）+ 镜框台口（柱 / 额 / 金带）
+ 侧幕 / 檐幕 / 天幕（正弦褶皱幕布）+ 灯杆五盏彩色聚光 + 脚灯一排 + 话筒架 + 凳子。
体积雾盒让聚光出可见光束（Cycles）。相机在观众席正看台口。
"""
import colorsys
import math
import os
import sys

import bpy
from mathutils import Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (box, camera, curtain, cylinder, export_glb, mat, parse_args, plane,
                        point_light, render, render_animation, reset_scene, sphere, spot,
                        volume_scatter, world_background)

NAME = "stage"

# animate(frame) 要碰的东西在 build() 里登记进来。
_refs: dict = {"spots": [], "foot": [], "legs": []}


def animate(f):
    """舞台的动力学：五盏聚光沿色环慢转（彩虹追光）、脚灯微闪、侧幕轻摆。
    确定性函数，重渲同帧同像。"""
    t = f / 12.0
    for i, ld in enumerate(_refs["spots"]):
        r, g, b = colorsys.hsv_to_rgb((0.08 * i + t * 0.04) % 1.0, 0.75, 1.0)
        ld.data.color = (r, g, b)
    for i, ld in enumerate(_refs["foot"]):
        ld.data.energy = 18.0 * (0.85 + 0.15 * math.sin(t * 9.0 + i * 1.9))
    for i, leg in enumerate(_refs["legs"]):
        leg.rotation_euler.y = 0.015 * math.sin(t * 1.3 + i * 2.4)


def build():
    reset_scene()
    wood = mat("stage_wood", (0.30, 0.19, 0.11), roughness=0.45)
    dark = mat("dark", (0.045, 0.045, 0.055), roughness=0.8)
    black = mat("auditorium", (0.02, 0.02, 0.025), roughness=0.9)
    red = mat("velvet_red", (0.40, 0.03, 0.06), roughness=0.95, sheen=0.6)
    navy = mat("velvet_navy", (0.05, 0.07, 0.20), roughness=0.95, sheen=0.5)
    gold = mat("gold", (0.85, 0.62, 0.22), roughness=0.3, metallic=1.0)
    steel = mat("steel", (0.30, 0.30, 0.33), roughness=0.4, metallic=1.0)

    # ── 台体：台面 z=0（观众席地面 z=-0.8）+ 前缘金带 + 踏步 + 观众席地板 ──
    box("Deck", (10.4, 6.2, 0.8), (0, 3.1, -0.4), wood)
    box("DeckTrim", (10.5, 0.08, 0.12), (0, -0.02, -0.06), gold)
    box("Step1", (2.2, 0.45, 0.53), (0, -0.225, -0.535), wood)
    box("Step2", (2.2, 0.45, 0.27), (0, -0.675, -0.665), wood)
    plane("AudienceFloor", (26, 18), (0, -9, -0.8), black)

    # ── 镜框台口：柱 + 柱础柱帽 + 额部 + 金带 ──
    for s in (-1, 1):
        box("Column", (0.75, 0.75, 6.2), (s * 5.55, 0.15, 2.3), dark)
        box("ColumnBase", (0.95, 0.95, 0.3), (s * 5.55, 0.15, -0.65), dark)
        box("ColumnCap", (0.95, 0.95, 0.25), (s * 5.55, 0.15, 5.275), dark)
    box("Header", (12.7, 0.8, 1.1), (0, 0.15, 5.95), dark)
    box("HeaderGold", (12.7, 0.06, 0.16), (0, -0.28, 5.62), gold)

    # ── 幕布：侧幕（legs）+ 檐幕（valance）+ 天幕（backdrop）──
    _refs["legs"].append(curtain("LegL", 1.8, 4.7, pleats=5, amp=0.16, loc=(-4.45, 0.5, 0.0), material=red))
    _refs["legs"].append(curtain("LegR", 1.8, 4.7, pleats=5, amp=0.16, loc=(4.45, 0.5, 0.0), material=red))
    curtain("Valance", 11.0, 1.6, pleats=12, amp=0.14, loc=(0, -0.45, 3.9), material=red)
    curtain("Backdrop", 10.6, 5.0, pleats=14, amp=0.10, loc=(0, 5.9, 0.0), material=navy)

    # ── 灯杆 + 吊杆 + 五盏聚光（中心暖白打话筒区，两侧红 / 蓝 / 紫 / 青）──
    cylinder("LightBar", 0.05, 8.6, (0, 1.0, 4.05), steel, rot=(0, math.pi / 2, 0), verts=16)
    for hx in (-3.5, 3.5):
        cylinder("Hanger", 0.02, 1.35, (hx, 1.0, 4.725), steel, verts=8)
    beam_specs = (
        (-3.4, (0.65, 0.30, 1.00), 900, (-3.0, 3.0, 0.0)),
        (-1.7, (1.00, 0.30, 0.22), 1300, (-1.4, 2.4, 0.0)),
        (0.0, (1.00, 0.92, 0.80), 2200, (0.0, 1.7, 0.4)),
        (1.7, (0.30, 0.45, 1.00), 1300, (1.4, 2.4, 0.0)),
        (3.4, (0.25, 0.85, 0.85), 900, (3.0, 3.0, 0.0)),
    )
    for i, (bx_, col, energy, target) in enumerate(beam_specs):
        hloc = Vector((bx_, 1.0, 3.92))
        # 灯头壳挂在灯杆下、朝目标；光源沿光束方向挪出壳外，免得被壳挡住。
        housing = cylinder("Housing%d" % i, 0.09, 0.24, tuple(hloc), steel, verts=16)
        direction = (Vector(target) - hloc).normalized()
        housing.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
        _refs["spots"].append(spot("Spot%d" % i, tuple(hloc + direction * 0.18), target,
                                   energy=energy, color=col, size=math.radians(24), blend=0.25))

    # ── 脚灯：台口一排暖色小灯 ──
    for i in range(7):
        x = -3.6 + i * 1.2
        _refs["foot"].append(point_light("Footlight%d" % i, (x, 0.12, 0.08), energy=18.0,
                                         color=(1.0, 0.72, 0.42), radius=0.05))

    # ── 话筒架（台口中心，正好吃暖白聚光）+ 凳子 ──
    mx, my = 0.0, 1.7
    cylinder("MicBase", 0.17, 0.03, (mx, my, 0.015), steel)
    cylinder("MicPole", 0.016, 1.3, (mx, my, 0.68), steel, verts=12)
    cylinder("MicCapsule", 0.035, 0.12, (mx, my - 0.05, 1.32), steel,
             rot=(math.radians(55), 0, 0), verts=12)
    sphere("MicWindscreen", 0.045, (mx, my - 0.10, 1.37), dark)
    sx, sy = 2.4, 3.4
    cylinder("StoolSeat", 0.24, 0.06, (sx, sy, 0.53), wood)
    for k in range(3):
        ang = k * 2 * math.pi / 3
        cylinder("StoolLeg", 0.02, 0.5, (sx + 0.15 * math.cos(ang), sy + 0.15 * math.sin(ang), 0.25),
                 steel, verts=8)

    # ── 体积雾：聚光出可见光束（纯体积材质，无表面；Vol* 前缀 = 视口专用，不进 glb）──
    box("VolHaze", (12.5, 7.6, 6.2), (0, 2.9, 2.3),
        volume_scatter("haze", density=0.02, color=(0.9, 0.92, 1.0), anisotropy=0.4))

    # ── 环境 + 相机（观众席正看台口；进 glb 后兼作导演台的视角提示）──
    world_background((0.012, 0.012, 0.02), strength=1.0)
    camera("Cam", (0, -8.6, 2.2), (0, 2.0, 2.6), lens=24)


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    frames = int(a.get("frames", 0))
    if frames > 1:
        render_animation(out, NAME, frames, int(a.get("fps", 12)), animate,
                         resx=int(a.get("resx", 854)), resy=int(a.get("resy", 480)),
                         samples=int(a.get("samples", 24)), device=str(a.get("device", "auto")))
    else:
        render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
               resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"), skip_prefixes=("Vol",))


main()
