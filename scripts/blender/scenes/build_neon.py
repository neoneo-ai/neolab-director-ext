"""
build_neon.py — 创意布景：雨夜霓虹巷（程序化搭建，零外部资产）。

用法：
    blender -b -P build_neon.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W] [--resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene neon

产物（落 --out，默认 scripts/blender/scenes/out/）：
    neon.png  预览帧
    neon.glb  导演台布景（地面 z=0；含相机=视角提示、霓虹点光与月光）

看点：湿沥青低粗糙度反出霓虹色块；竖牌 / 横牌自发光 + 同色点光在体积雾里晕开；
 vending 机冷光面、积水镜面板、横跨巷子的电缆。相机在巷口往里看。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (box, camera, cone, cylinder, emission_strength, export_glb, mat,
                        parse_args, plane, point_light, render, render_animation,
                        reset_scene, sun, volume_density_socket, volume_scatter,
                        world_background)

NAME = "neon"

W, L, H = 9.0, 9.0, 6.5  # 巷宽 / 巷长（y 向）/ 墙高；2026-12-26 用户口径：太长 → 平面改正方形

# animate(frame) 要碰的东西在 build() 里登记进来（插槽引用 / 灯对象）。
_refs: dict = {}


def animate(f):
    """霓虹夜的动力学：品红牌跳闸式闪烁、青牌慢呼吸、橙牌偶发闪断、雾密度慢漂移。
    全部是 frame 的确定性函数（无随机），重渲同帧同像。"""
    t = f / 12.0
    drop = 1.0 if math.sin(t * 19.0) * math.sin(t * 5.3) > -0.85 else 0.15
    _refs["sigM"].default_value = 0.9 * drop
    _refs["glowM"].data.energy = 80.0 * drop
    pulse = 0.8 + 0.2 * math.sin(t * 2.2)
    _refs["sigC"].default_value = 0.9 * pulse
    _refs["glowC"].data.energy = 80.0 * pulse
    drop2 = 1.0 if math.sin(t * 11.0 + 2.0) > -0.9 else 0.2
    _refs["sigO"].default_value = 0.9 * drop2
    _refs["glowO"].data.energy = 100.0 * drop2
    if _refs.get("mist") is not None:
        _refs["mist"].default_value = 0.03 * (1.0 + 0.15 * math.sin(t * 0.9))


def build():
    reset_scene()
    asphalt = mat("asphalt", (0.055, 0.055, 0.075), roughness=0.16)
    brick_l = mat("brick_l", (0.24, 0.17, 0.15), roughness=0.85)
    brick_r = mat("brick_r", (0.15, 0.17, 0.21), roughness=0.85)
    brick_end = mat("brick_end", (0.12, 0.12, 0.16), roughness=0.9)
    puddle = mat("puddle", (0.09, 0.09, 0.13), roughness=0.04)
    metal = mat("metal", (0.30, 0.30, 0.34), roughness=0.4, metallic=1.0)
    crate = mat("crate", (0.34, 0.24, 0.14), roughness=0.8)
    cable = mat("cable", (0.05, 0.05, 0.06), roughness=0.7)

    neon_magenta = mat("neon_magenta", (0.9, 0.1, 0.5), roughness=0.4, emission=(1.0, 0.12, 0.45), emission_strength=0.9)
    neon_cyan = mat("neon_cyan", (0.1, 0.7, 0.85), roughness=0.4, emission=(0.15, 0.8, 1.0), emission_strength=0.9)
    neon_orange = mat("neon_orange", (0.9, 0.45, 0.1), roughness=0.4, emission=(1.0, 0.45, 0.10), emission_strength=0.9)
    neon_green = mat("neon_green", (0.2, 0.8, 0.3), roughness=0.4, emission=(0.25, 0.9, 0.35), emission_strength=0.8)
    vend_face = mat("vend_face", (0.7, 0.85, 1.0), roughness=0.3, emission=(0.75, 0.88, 1.0), emission_strength=1.2)
    _refs["sigM"] = emission_strength(neon_magenta)
    _refs["sigC"] = emission_strength(neon_cyan)
    _refs["sigO"] = emission_strength(neon_orange)

    # ── 巷子：湿沥青地面 + 两侧砖墙 + 尽头墙 ──
    plane("WetAsphalt", (W + 1.0, L + 2.0), (0, 0, 0), asphalt)
    box("WallL", (0.3, L, H), (-W / 2 - 0.15, 0, H / 2), brick_l)
    box("WallR", (0.3, L, H), (W / 2 + 0.15, 0, H / 2), brick_r)
    box("WallEnd", (W + 0.6, 0.3, H), (0, L / 2 + 0.15, H / 2), brick_end)

    # ── 霓虹招牌（自发光牌 + 同色点光；牌贴墙、光离墙一点才晕得开）──
    box("SignMagenta", (0.1, 0.6, 2.4), (-W / 2 + 0.06, 0.5, 2.8), neon_magenta)
    _refs["glowM"] = point_light("GlowMagenta", (-W / 2 + 0.5, 0.5, 2.6), energy=80.0, color=(1.0, 0.2, 0.55), radius=0.2)
    box("SignCyan", (0.1, 0.6, 2.0), (W / 2 - 0.06, 1.8, 2.4), neon_cyan)
    _refs["glowC"] = point_light("GlowCyan", (W / 2 - 0.5, 1.8, 2.2), energy=80.0, color=(0.25, 0.85, 1.0), radius=0.2)
    box("SignOrange", (2.2, 0.1, 0.7), (0, L / 2 - 0.16, 3.0), neon_orange)
    _refs["glowO"] = point_light("GlowOrange", (0, L / 2 - 0.6, 2.8), energy=100.0, color=(1.0, 0.55, 0.15), radius=0.25)
    box("SignGreen", (0.1, 0.4, 0.9), (-W / 2 + 0.06, 2.5, 1.8), neon_green)
    point_light("GlowGreen", (-W / 2 + 0.5, 2.5, 1.7), energy=40.0, color=(0.35, 1.0, 0.45), radius=0.15)

    # ── vending 机：深色机身 + 冷光面板 + 面板前点光（方形平面下贴左墙靠里，别顶到尽头墙）──
    box("Vending", (0.9, 0.8, 1.9), (-W / 2 + 0.5, 3.4, 0.95), mat("vend_body", (0.12, 0.10, 0.13), roughness=0.5))
    box("VendFace", (0.03, 0.6, 1.4), (-W / 2 + 0.96, 3.4, 1.0), vend_face)
    point_light("GlowVend", (-W / 2 + 1.4, 3.4, 1.2), energy=60.0, color=(0.75, 0.88, 1.0), radius=0.2)

    # ── 木箱堆 / 系缆桩 / 积水 / 横跨电缆 ──
    box("Crate1", (0.6, 0.6, 0.6), (1.9, -2.5, 0.3), crate)
    box("Crate2", (0.5, 0.5, 0.5), (1.9, -2.5, 0.9), crate, rot=(0, 0, 0.4))
    box("Crate3", (0.55, 0.55, 0.55), (1.45, -1.85, 0.28), crate, rot=(0, 0, 0.2))
    for by in (-4.0, -3.0, -2.0):
        cylinder("Bollard", 0.08, 0.7, (-1.6, by, 0.35), metal, verts=16)
    for i, (px, py, r) in enumerate(((0.3, -3.5, 0.7), (-0.8, 0.5, 0.5), (0.9, 2.6, 0.9))):
        cylinder("Puddle%d" % i, r, 0.012, (px, py, 0.006), puddle, verts=32)
    for cy, cz in ((-1.0, 4.6), (2.0, 4.9), (4.5, 4.4)):
        cylinder("Cable", 0.015, W, (0, cy, cz), cable, rot=(0, math.pi / 2, 0), verts=8)

    # ── 体积雾：霓虹在雾里晕开（Vol* = 视口专用，不进 glb）──
    fog_mat = volume_scatter("fog", density=0.03, color=(0.6, 0.75, 0.95), anisotropy=0.5)
    box("VolFog", (W + 0.4, L, 5.5), (0, 0, 2.75), fog_mat)
    _refs["mist"] = volume_density_socket(fog_mat)

    # ── 月光 + 环境 ──
    sun("Moon", (0.25, 0.4, -0.88), energy=1.4, angle=math.radians(3.0), color=(0.7, 0.8, 1.0))
    world_background((0.015, 0.02, 0.045), strength=1.0)
    # 默认 AgX 会把高亮自发光去饱和成粉彩；霓虹夜要牌面纯色 —— 切 Standard（硬裁但饱和）。
    # 雾里的光晕来自同色点光，与 view transform 无关。
    bpy.context.scene.view_settings.view_transform = "Standard"

    # ── 相机：门口广角斜看（方形房间四面牌同框；进 glb 后兼作导演台的视角提示）──
    camera("Cam", (1.0, -4.3, 2.8), (-0.2, 2.0, 1.2), lens=16)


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


