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
import bmesh
import math
import os
import sys

import bpy
from mathutils import Euler, Vector

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (box, camera, cone, cylinder, emission_strength, export_glb, mat,
                        parse_args, plane, point_light, render, reset_scene, seat, sphere,
                        world_background, write_seats)


def l_prism(name, pts, z0, z1, material, bevel=0.06):
    """单件多边形座箱：footprint 拉成棱柱再整体倒角。分段 box 拼接会在接缝处留缝，
    单棱柱的圆角连续，转角沙发才读成一体。"""
    n = len(pts)
    verts = [(x, y, z0) for x, y in pts] + [(x, y, z1) for x, y in pts]
    faces = [tuple(range(n)), tuple(range(2 * n - 1, n - 1, -1))]
    for i in range(n):
        j = (i + 1) % n
        faces.append((i, j, n + j, n + i))
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts, [], faces)
    mesh.update()
    bm = bmesh.new()
    bm.from_mesh(mesh)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    obj.data.materials.append(material)
    if bevel > 0:
        b = obj.modifiers.new("Bevel", "BEVEL")
        b.width = bevel
        b.segments = 3
    return obj

NAME = "ktv"

W, D, H = 7.0, 6.0, 2.9  # 包厢宽（x）/ 深（y）/ 层高

_refs: dict = {}


def build():
    reset_scene()
    floor_m = mat("floor", (0.10, 0.09, 0.12), roughness=0.25)
    wall = mat("wall", (0.14, 0.11, 0.16), roughness=0.9)
    wall_ac = mat("wall_ac", (0.20, 0.12, 0.22), roughness=0.85)
    leather = mat("leather", (0.30, 0.10, 0.14), roughness=0.55, sheen=0.5)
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
    # 左墙灯带在门洞处断开两段：整条穿过门时灯带面与门板/门框面共面，门底 z-fighting 闪烁。
    box("NeonStripL1", (0.04, 3.69, 0.06), (-W / 2 + 0.03, -1.155, 0.08), neon_m)
    box("NeonStripL2", (0.04, 1.29, 0.06), (-W / 2 + 0.03, 2.355, 0.08), neon_m)
    box("NeonStripR", (0.04, D, 0.06), (W / 2 - 0.03, 0, 0.08), neon_m)
    box("NeonStripF", (W, 0.04, 0.06), (0, -D / 2 + 0.03, 0.08), neon_c)
    point_light("GlowNeonM", (0, 0, 0.35), energy=25.0, color=(1.0, 0.2, 0.55), radius=0.5)
    point_light("GlowNeonC", (0, -D / 2 + 0.7, 0.3), energy=25.0, color=(0.2, 0.85, 1.0), radius=0.5)

    # ── 包厢门（左墙后段、沙发短座之外）：门框 + 门板 + 金属把手；贴墙沉装、突出量小。
    #    门板面要略出头于门框面（框是整块、不是圈），否则门框把门板盖住读成一块深色板。──
    box("DoorFrame", (0.08, 1.02, 2.10), (-W / 2 + 0.005, 1.2, 1.05),
        mat("door_fr", (0.10, 0.10, 0.12), roughness=0.4))
    box("DoorSlab", (0.05, 0.88, 1.98), (-W / 2 + 0.025, 1.2, 0.99),
        mat("door", (0.30, 0.18, 0.14), roughness=0.5))
    sphere("DoorKnob", 0.028, (-W / 2 + 0.06, 0.86, 1.0), metal)

    # ── 点歌屏 + 电视墙（后墙中线）：黑框 + 自发光屏面 + 冷蓝辉光 ──
    box("TvFrame", (2.8, 0.1, 1.7), (0, D / 2 - 0.02, 1.75), mat("tvf", (0.05, 0.05, 0.07), roughness=0.4))
    box("TvFace", (2.6, 0.02, 1.5), (0, D / 2 - 0.09, 1.75), screen)
    point_light("ScreenGlow", (0, D / 2 - 1.0, 1.8), energy=55.0,
                color=(0.5, 0.72, 1.0), radius=0.5)
    box("SongPanel", (0.5, 0.06, 0.7), (1.85, D / 2 - 0.15, 1.15),
        mat("song", (0.2, 0.5, 0.9), roughness=0.4, emission=(0.4, 0.7, 1.0), emission_strength=1.0))

    # ── 转角沙发（一体 L 型）：主座靠背贴前墙正对屏幕，短座靠背贴左墙；
    #    座箱是一整块 L 棱柱（单件倒角、转角圆角连续），靠背两面在角部重叠，
    #    扶手只留两个外端头——读成一件转角沙发而不是两件拼摆。──
    l_prism("SofaCornerBase", [
        (-3.5, -2.975), (1.15, -2.975), (1.15, -2.025),
        (-2.55, -2.025), (-2.55, -0.775), (-3.5, -0.775),
    ], 0.12, 0.44, leather, bevel=0.06)                                                  # 一体 L 座箱
    box("SofaCornerBackX", (4.65, 0.20, 0.55), (-1.175, -2.875, 0.62), leather, bevel=0.05)  # 前墙靠背
    box("SofaCornerBackY", (0.20, 2.20, 0.55), (-3.40, -1.875, 0.62), leather, bevel=0.05)   # 左墙靠背
    box("SofaCornerArmR", (0.20, 0.95, 0.32), (1.05, -2.5, 0.55), leather, bevel=0.07)       # 主座右端头
    box("SofaCornerArmF", (0.95, 0.20, 0.32), (-3.025, -0.875, 0.55), leather, bevel=0.07)   # 短座远端头

    # ── 座位锚点（three 口径：z = -blender_y；rotY 背对椅背朝屏幕）──
    # 锚点 = 座面中心（holder≈髋，不要再加偏移）。
    # 主座靠背贴前墙（y=-2.875）→ 人朝 +y 唱 k → rotY=π；座箱 y -2.975..-2.025、
    # 避开转角段（x < -2.55）与右端头（x≈1.05），三席均布在可用段上。
    for sx in (-1.9, -0.8, 0.3):
        seat(sx, 2.32, math.pi, label="ktv-sofa")
    # 短座靠背贴左墙（x=-3.40）→ 人朝 +x 看屏幕 → rotY=π/2；座箱 x -3.5..-2.55、
    # y -2.025..-0.775，一席落在中段。
    seat(-2.85, 1.4, math.pi / 2, label="ktv-sofa-wing")

    # ── 茶几（玻璃台面 + 金属脚）+ 果盘 / 话筒 / 杯（落在主座与屏之间）──
    tx, ty = -0.4, -1.0
    box("TableTop", (1.5, 0.8, 0.04), (tx, ty, 0.44), glass_top, bevel=0.01)
    for lx in (tx - 0.62, tx + 0.62):
        for ly in (ty - 0.3, ty + 0.3):
            cylinder("TableLeg", 0.025, 0.42, (lx, ly, 0.21), metal, verts=12)
    cone("FruitBowl", 0.20, 0.12, 0.08, (tx - 0.35, ty + 0.15, 0.50), metal)
    for i, (ox, oy, r) in enumerate(((0.0, 0.0, 0.045), (0.07, 0.03, 0.04), (-0.06, 0.04, 0.04), (0.02, -0.07, 0.038))):
        sphere("Fruit%d" % i, r, (tx - 0.35 + ox, ty + 0.15 + oy, 0.545), fruit)
    # 话筒斜倚在茶几上：杆绕 X/Z 转，头球要沿杆自身的轴落点在杆顶端，否则歪。
    mic_rot = (math.radians(70), 0, 0.4)
    mic_len = 0.20
    cyl_rot = Euler(mic_rot, 'XYZ').to_matrix()
    mic_axis = cyl_rot @ Vector((0, 0, 1))          # Blender 圆柱默认沿 +Z
    mic_base = Vector((tx + 0.3, ty - 0.12, 0.50))  # 底端（倚在桌面）
    mic_top = mic_base + mic_axis * mic_len          # 顶端 = 头球落点
    cylinder("Mic1", 0.018, mic_len, tuple(mic_base + mic_axis * (mic_len / 2)),
             mat("mic", (0.15, 0.15, 0.18), roughness=0.4), rot=mic_rot, verts=12)
    sphere("MicHead1", 0.032, tuple(mic_top), metal)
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
    camera("Cam", (3.1, -2.8, 2.0), (-0.7, 0.4, 0.8), lens=18)


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"), skip_prefixes=("Vol",))
    write_seats(out, NAME)


main()
