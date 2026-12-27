"""
build_meeting.py — 会议室布景（程序化搭建，零外部资产）。

用法：
    blender -b -P build_meeting.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W] [--resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene meeting

产物（落 --out，默认 scripts/blender/scenes/out/）：
    meeting.png  预览帧
    meeting.glb  导演台布景（表演地面 z=0；含相机=视角提示）

看点：长条会议桌居中 + 两侧椅子围坐（椅背朝外、人朝桌）、后墙大屏投影（自发光屏面）、
左墙百叶窗透冷色日光、白板与挂钟表述「开会中」、吸顶灯条打室内基础照明。
相机在前左角斜看——桌轴正机位会把椅子朝向读反。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (box, camera, cylinder, export_glb, mat, parse_args, plane,
                        point_light, render, reset_scene, seat, sphere, world_background, write_seats)

NAME = "meeting"

W, D, H = 8.0, 6.0, 3.0  # 房间宽（x）/ 深（y）/ 层高
TW, TL = 1.6, 3.6        # 会议桌宽 / 长


def build():
    reset_scene()
    carpet = mat("carpet", (0.28, 0.30, 0.36), roughness=1.0)
    wall = mat("wall", (0.82, 0.82, 0.80), roughness=0.9)
    desk_top = mat("desk_top", (0.42, 0.32, 0.22), roughness=0.45)
    desk_edge = mat("desk_edge", (0.20, 0.20, 0.23), roughness=0.4, metallic=0.6)
    chair_fab = mat("chair_fab", (0.16, 0.18, 0.24), roughness=0.9, sheen=0.3)
    chair_met = mat("chair_met", (0.35, 0.36, 0.40), roughness=0.35, metallic=1.0)
    wheel = mat("wheel", (0.08, 0.08, 0.09), roughness=0.5)
    screen = mat("screen", (0.9, 0.95, 1.0), roughness=0.3,
                 emission=(0.85, 0.92, 1.0), emission_strength=1.4)
    frame_dark = mat("frame_dark", (0.08, 0.08, 0.10), roughness=0.4)
    white = mat("white", (0.94, 0.94, 0.94), roughness=0.5)
    blinds = mat("blinds", (0.75, 0.82, 0.92), roughness=0.3,
                 emission=(0.78, 0.86, 1.0), emission_strength=0.7)
    ceil_panel = mat("ceil_panel", (1.0, 0.97, 0.88), roughness=0.5,
                     emission=(1.0, 0.96, 0.86), emission_strength=0.9)

    # ── 壳体：地毯 + 四面墙 + 天花板 ──
    plane("Floor", (W, D), (0, 0, 0), carpet)
    box("Ceiling", (W, D, 0.08), (0, 0, H + 0.04), white)
    box("WallBack", (W, 0.12, H), (0, D / 2 + 0.06, H / 2), wall)
    box("WallFront", (W, 0.12, H), (0, -D / 2 - 0.06, H / 2), wall)
    box("WallL", (0.12, D, H), (-W / 2 - 0.06, 0, H / 2), wall)
    box("WallR", (0.12, D, H), (W / 2 + 0.06, 0, H / 2), wall)

    # ── 吸顶灯条 ×3（自发光面板 + 同色点光）──
    for i, ly in enumerate((-1.6, 0.0, 1.6)):
        box("CeilPanel%d" % i, (2.4, 0.35, 0.03), (0, ly, H - 0.02), ceil_panel)
        point_light("CeilGlow%d" % i, (0, ly, H - 0.25), energy=35.0,
                    color=(1.0, 0.97, 0.88), radius=0.3)

    # ── 长条会议桌（桌心偏后，留桌尾走位空间）+ 桌面小物 ──
    ty = 0.5  # 桌中心 y
    box("DeskTop", (TW, TL, 0.06), (0, ty, 0.74), desk_top)
    box("DeskTrim", (TW + 0.04, TL + 0.04, 0.02), (0, ty, 0.71), desk_edge)
    for lx in (-TW / 2 + 0.15, TW / 2 - 0.15):
        for ly in (ty - TL / 2 + 0.25, ty + TL / 2 - 0.25):
            box("DeskLeg", (0.08, 0.08, 0.71), (lx, ly, 0.355), desk_edge)
    # 桌面：笔记本 ×2、水杯、话筒座（开会中的痕迹）
    for i, (mx, my) in enumerate(((-0.4, ty - 0.9), (0.4, ty + 0.9))):
        box("Laptop%d" % i, (0.34, 0.24, 0.02), (mx, my, 0.78), frame_dark)
        box("LaptopLid%d" % i, (0.34, 0.02, 0.22), (mx, my + (0.12 if i == 0 else -0.12), 0.89),
            mat("lid%d" % i, (0.10, 0.12, 0.16), roughness=0.4,
                emission=(0.5, 0.65, 0.9), emission_strength=0.5))
    for gx, gy in ((-0.55, ty - 0.2), (0.55, ty + 0.2)):
        cylinder("Cup", 0.035, 0.09, (gx, gy, 0.815), white, verts=16)
    cylinder("MicBase", 0.09, 0.03, (0, ty, 0.785), frame_dark, verts=24)
    cylinder("MicStem", 0.008, 0.22, (0, ty, 0.9), chair_met, verts=8)

    # ── 椅子 ×8：长边两侧各三 + 两端各一（转椅：五爪 + 脚轮 + 气压杆）──
    def chair(cx, cy, back_dy=0.0, back_dx=0.0):
        """椅背偏移 (back_dx, back_dy) 相对座心：长边两侧椅子面向桌心 → 椅背在 ±x
        （back_dx=∓0.20）；桌头桌尾椅子面向 ±y → 椅背在 ±y（back_dy=∓0.20）。
        椅脚 = 五根辐射爪：Z 转到幅向再抬头尾俯仰，爪尖挂脚轮（轮轴沿幅向）。"""
        box("ChairSeat", (0.46, 0.44, 0.06), (cx, cy, 0.46), chair_fab)
        if back_dx:
            box("ChairBack", (0.06, 0.44, 0.5), (cx + back_dx, cy, 0.74), chair_fab)
        else:
            box("ChairBack", (0.46, 0.06, 0.5), (cx, cy + back_dy, 0.74), chair_fab)
        # 气压杆立在五爪中心枢纽（爪 z 带 0.061..0.089）之上，杆底别插穿爪片；杆顶藏进座垫。
        cylinder("ChairPost", 0.026, 0.36, (cx, cy, 0.27), chair_met, verts=12)
        for a in range(5):
            th = a / 5 * 2 * math.pi
            tilt = math.radians(9)   # 爪尾高爪尖低，落地点才在地板上
            L = 0.30
            box("ChairLeg", (L, 0.035, 0.028),
                (cx + math.cos(th) * (L / 2 - 0.03), cy + math.sin(th) * (L / 2 - 0.03), 0.075),
                chair_met, rot=(0, tilt, th))
            sphere("Caster%d" % a, 0.026,
                   (cx + math.cos(th) * (L - 0.035), cy + math.sin(th) * (L - 0.035), 0.026),
                   wheel, subdiv=1)

    for i in range(3):
        cy = ty - 1.2 + i * 1.2
        chair(-1.25, cy, back_dx=-0.20)  # 长边左侧：椅背靠外侧墙方向，人朝桌
        chair(1.25, cy, back_dx=0.20)    # 长边右侧
    chair(0, ty - TL / 2 - 0.55, back_dy=-0.20)  # 桌尾（背对外）
    chair(0, ty + TL / 2 + 0.55, back_dy=0.20)   # 桌头靠大屏（主持位，朝桌）

    # ── 座位锚点（three 口径：z = -blender_y；锚点 = 椅座中心，holder≈髋）──
    # 朝向按椅子朝哪：两侧朝桌心（±x），桌尾朝 +y（rotY=π），桌头朝 -y（rotY=0）。
    for i in range(3):
        cy = ty - 1.2 + i * 1.2
        # 长边两侧椅子朝桌心（±x）：左列朝 +x → rotY=π/2；右列朝 -x → rotY=-π/2
        seat(-1.25, -cy, math.pi / 2, label="meeting-left")
        seat(1.25, -cy, -math.pi / 2, label="meeting-right")
    seat(0, -(ty - TL / 2 - 0.55), math.pi, label="meeting-foot")   # 桌尾：椅背 -y → 朝 +y
    seat(0, -(ty + TL / 2 + 0.55), 0.0, label="meeting-host")       # 桌头大屏位：朝 -y

    # ── 大屏投影（后墙中线）：黑框 + 自发光屏面 + 屏前补光 ──
    box("ScreenFrame", (3.4, 0.08, 1.9), (0, D / 2 - 0.02, 1.7), frame_dark)
    box("ScreenFace", (3.2, 0.02, 1.7), (0, D / 2 - 0.08, 1.7), screen)
    point_light("ScreenGlow", (0, D / 2 - 0.8, 1.7), energy=45.0,
                color=(0.82, 0.90, 1.0), radius=0.4)

    # ── 白板（右墙）+ 笔槽 ──
    box("Whiteboard", (0.03, 2.0, 1.2), (W / 2 - 0.02, 0.6, 1.55), white)
    box("BoardTray", (0.10, 1.2, 0.04), (W / 2 - 0.08, 0.6, 0.9), desk_edge)
    for k, c in enumerate(((0.75, 0.15, 0.15), (0.15, 0.35, 0.70), (0.20, 0.55, 0.25))):
        box("Marker%d" % k, (0.03, 0.12, 0.03),
            (W / 2 - 0.1, 0.3 + k * 0.18, 0.935), mat("mk%d" % k, c, roughness=0.6))

    # ── 左墙两扇百叶窗（日光从侧墙进来）+ 时钟（后墙左角）──
    for wy in (-1.0, 1.0):
        box("Blinds", (0.02, 1.2, 1.5), (-W / 2 + 0.02, wy, 1.65), blinds)
        box("BlindsFrame", (0.06, 1.3, 1.6), (-W / 2 + 0.03, wy, 1.65), white)
        point_light("DayGlow", (-W / 2 + 0.6, wy, 1.8), energy=30.0,
                    color=(0.80, 0.88, 1.0), radius=0.35)
    cylinder("Clock", 0.16, 0.04, (-W / 2 + 1.2, D / 2 - 0.04, 2.35), frame_dark,
             rot=(math.pi / 2, 0, 0), verts=32)

    # ── 会议室门（右墙前段、白板之外）：门框 + 门板 + 金属把手 ──
    box("DoorFrame", (0.08, 1.02, 2.10), (W / 2 - 0.04, -1.6, 1.05), frame_dark)
    box("DoorSlab", (0.05, 0.88, 1.98), (W / 2 - 0.06, -1.6, 0.99),
        mat("door", (0.32, 0.24, 0.17), roughness=0.5))
    sphere("DoorKnob", 0.028, (W / 2 - 0.10, -1.94, 1.0), chair_met)

    # ── 环境 + 相机：前左角斜看——正对桌轴的机位会把「椅背朝外」读成方向反 ──
    world_background((0.35, 0.42, 0.55), strength=0.25)
    camera("Cam", (-2.9, -2.3, 1.9), (0.9, 1.6, 0.9), lens=20)


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"), skip_prefixes=("Vol",))
    write_seats(out, NAME)


main()
