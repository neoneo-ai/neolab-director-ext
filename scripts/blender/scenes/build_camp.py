"""
build_camp.py — 创意布景：林间营地夜（程序化搭建，零外部资产）。

用法：
    blender -b -P build_camp.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W] [--resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene camp

产物（落 --out，默认 scripts/blender/scenes/out/）：
    camp.png  预览帧
    camp.glb  导演台布景（草地 z=0；含相机=视角提示、篝火点光 / 月光 / 串灯中点光）

看点：篝火双层自发光焰 + 暖点光在夜雾里晕出火塘；松树环列；帐篷四棱锥；
 两树之间串灯垂弧（自发光小灯泡）；月亮自发光球 + 冷月光 directional。
相机从营地侧后方低角度看火堆。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (box, camera, cone, cylinder, emission_strength, export_glb, mat,
                        parse_args, point_light, render, render_animation, reset_scene,
                        sphere, sun, volume_scatter, world_background)

NAME = "camp"

# animate(frame) 要碰的东西在 build() 里登记进来。
_refs: dict = {"bulbs": []}


def animate(f):
    """营地的动力学：篝火焰跳（缩放钉底 + 光强联动）、灯泡各自相位闪、串灯中点光呼吸。
    确定性函数，重渲同帧同像。"""
    t = f / 12.0
    fl = max(0.4, 0.7 + 0.3 * abs(math.sin(t * 7.3) * math.sin(t * 3.1 + 1.7)) + 0.12 * math.sin(t * 13.7))
    for obj, base, half in ((_refs["flame"], 0.45, 0.35), (_refs["flameCore"], 0.35, 0.225)):
        obj.scale = (1.0, 1.0, fl)
        obj.location.z = base - half + half * fl   # 钉住焰底：缩放只往上跳
    _refs["fire"].data.energy = 260.0 * (0.75 + 0.45 * fl)
    for i, (_obj, sock) in enumerate(_refs["bulbs"]):
        sock.default_value = 4.0 + 2.0 * math.sin(t * 5.0 + i * 1.3)
    if _refs.get("stringGlow") is not None:
        _refs["stringGlow"].data.energy = 30.0 * (0.8 + 0.2 * math.sin(t * 3.1))


def tree(name, x, y, s, bark, pine):
    cylinder(name + "Trunk", 0.12 * s, 0.9 * s, (x, y, 0.45 * s), bark, verts=12)
    cone(name + "Skirt", 1.1 * s, 0.0, 1.6 * s, (x, y, 1.4 * s), pine, verts=12)
    cone(name + "Mid", 0.85 * s, 0.0, 1.3 * s, (x, y, 2.2 * s), pine, verts=12)
    cone(name + "Top", 0.6 * s, 0.0, 1.1 * s, (x, y, 2.9 * s), pine, verts=12)


def build():
    reset_scene()
    grass = mat("grass", (0.05, 0.09, 0.05), roughness=1.0)
    bark = mat("bark", (0.22, 0.15, 0.10), roughness=0.9)
    pine = mat("pine", (0.07, 0.16, 0.10), roughness=0.9)
    canvas = mat("canvas", (0.65, 0.30, 0.12), roughness=0.9)
    wood = mat("log", (0.30, 0.20, 0.12), roughness=0.85)
    # 焰强压到裁切线附近：8 / 12 会裁成白锥；1.6 / 2.2 在 AgX 下才是橙焰黄芯。
    flame = mat("flame", (1.0, 0.35, 0.08), roughness=0.5, emission=(1.0, 0.35, 0.08), emission_strength=1.6)
    flame_core = mat("flame_core", (1.0, 0.7, 0.25), roughness=0.5, emission=(1.0, 0.7, 0.25), emission_strength=2.2)
    bulb = mat("bulb", (1.0, 0.75, 0.35), roughness=0.4, emission=(1.0, 0.75, 0.35), emission_strength=6.0)
    moon_mat = mat("moon", (0.9, 0.93, 1.0), roughness=0.5, emission=(0.9, 0.93, 1.0), emission_strength=4.0)

    # ── 草地圆盘 ──
    cylinder("Meadow", 9.0, 0.2, (0, 0, -0.1), grass, verts=48)

    # ── 松树环列 ──
    for i, (tx, ty, ts) in enumerate(((-4.5, 3.5, 1.2), (4.2, 4.0, 1.0), (-5.2, -1.5, 0.9),
                                      (3.6, -3.8, 1.1), (0.5, 6.0, 1.3))):
        tree("Tree%d" % i, tx, ty, ts, bark, pine)

    # ── 帐篷（四棱锥 = 圆锥 verts=4 转 45°）──
    cone("Tent", 1.3, 0.0, 1.5, (-1.8, 1.0, 0.75), canvas, rot=(0, 0, math.pi / 4), verts=4)

    # ── 篝火：交叉木柴 + 双层焰 + 暖点光 ──
    fx, fy = 0.5, -0.4
    for k, rot in enumerate(((0, math.pi / 2, 0.5), (0, math.pi / 2, -0.5),
                             (0.9, 0, 0.6), (0.9, 0, -0.6))):
        cylinder("Log%d" % k, 0.07, 0.9, (fx, fy, 0.1), wood, rot=rot, verts=10)
    cone("Flame", 0.22, 0.0, 0.7, (fx, fy, 0.45), flame, verts=12)
    cone("FlameCore", 0.12, 0.0, 0.45, (fx, fy, 0.35), flame_core, verts=10)
    _refs["flame"] = bpy.context.scene.objects["Flame"]
    _refs["flameCore"] = bpy.context.scene.objects["FlameCore"]
    _refs["fire"] = point_light("FireGlow", (fx, fy, 0.7), energy=260.0, color=(1.0, 0.55, 0.25), radius=0.25)

    # ── 原木凳 ──
    cylinder("SeatLog1", 0.16, 1.2, (1.6, 0.4, 0.16), wood, rot=(0, math.pi / 2, 0.3), verts=12)
    cylinder("SeatLog2", 0.16, 1.2, (-0.6, -1.3, 0.16), wood, rot=(0, math.pi / 2, -0.4), verts=12)

    # ── 串灯：两树之间垂弧挂自发光灯泡（中点补一盏暖光）──
    ax, ay, az = -4.5, 3.5, 3.0
    bx, by, bz = 0.5, 6.0, 3.3
    n = 9
    for i in range(n):
        t = i / (n - 1)
        lx = ax + (bx - ax) * t
        ly = ay + (by - ay) * t
        lz = az + (bz - az) * t - 0.6 * math.sin(math.pi * t)
        # 每盏灯泡独立材质：闪才有相位差，共用材质会整串齐闪。
        bm = mat("bulb%d" % i, (1.0, 0.75, 0.35), roughness=0.4, emission=(1.0, 0.75, 0.35), emission_strength=6.0)
        sphere("Bulb%d" % i, 0.035, (lx, ly, lz), bm, subdiv=1)
        _refs["bulbs"].append((None, emission_strength(bm)))
    _refs["stringGlow"] = point_light("StringGlow", ((ax + bx) / 2, (ay + by) / 2, (az + bz) / 2 - 0.6),
                                      energy=30.0, color=(1.0, 0.75, 0.4), radius=0.15)

    # ── 月亮 + 夜雾 ──
    sphere("Moon", 0.7, (7, 9, 8), moon_mat, subdiv=2)
    box("VolMist", (20, 20, 4), (0, 0, 2.0),
        volume_scatter("mist", density=0.022, color=(0.55, 0.65, 0.9), anisotropy=0.4))

    # ── 月光 + 环境 ──
    sun("Moonlight", (-0.4, -0.5, -0.75), energy=1.1, angle=math.radians(2.0), color=(0.65, 0.75, 1.0))
    world_background((0.01, 0.013, 0.03), strength=1.0)

    # ── 相机：营地侧后方低角度看火堆（进 glb 后兼作导演台的视角提示）。
    #    别贴 (3.6,-3.8) 那棵树：裙锥半径 ~1.2m，站锥里半屏都是锥内壁的黑。 ──
    camera("Cam", (2.6, -5.6, 1.6), (-0.2, 0.6, 0.4), lens=30)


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
