"""
build_living.py — 经典场景：客厅（程序化壳体 + BlenderKit 真实素材家具）。

用法：
    blender -b -P build_living.py -- --out <dir> [--engine CYCLES] [--samples N] [--resx W --resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --scene living

产物（落 --out，默认 scripts/blender/scenes/out/）：
    living.png  预览帧
    living.glb  导演台布景（地面 z=0；含相机=视角提示）

看点：沙发 / 茶几 / 电视 / 书架 / 落地灯 / 植物全换 BlenderKit 素材（scene_bk 搜索
+ 落场）；壳体 / 窗 + 窗帘 / 点光（电视冷光、灯暖光、窗光）仍程序化。素材下载走
BlenderKit client（headless 自动拉起）；落场后与程序化件同权：soften / render /
glb 导出全走既有路径。搜不到或落场失败的件打 BK_FAIL、程序化兜底或留空。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene_bk
from scene_util import (box, camera, curtain, export_glb, mat, parse_args,
                        plane, point_light, render, reset_scene, seat, world_background,
                        write_seats)

NAME = "living"

W, D, H = 6.0, 5.0, 2.8  # 房宽 / 房深（y 向）/ 层高


def build():
    reset_scene()
    plaster = mat("plaster", (0.74, 0.7, 0.64), roughness=0.9)
    wood = mat("wood", (0.4, 0.28, 0.17), roughness=0.6)
    rug = mat("rug", (0.36, 0.3, 0.26), roughness=0.98)
    screen = mat("screen", (0.5, 0.65, 0.85), roughness=0.2,
                 emission=(0.55, 0.7, 0.95), emission_strength=1.3)
    window_mat = mat("window", (0.8, 0.88, 1.0), roughness=0.2,
                     emission=(0.75, 0.85, 1.0), emission_strength=0.8)
    curtain_mat = mat("curtain", (0.6, 0.56, 0.5), roughness=0.95)

    # ── 壳体：地板 + 地毯 + 四面墙 ──
    plane("Floor", (W, D), (0, 0, 0), wood)
    plane("Rug", (2.6, 1.8), (0, 0.2, 0.005), rug)
    box("WallBack", (W, 0.12, H), (0, D / 2 + 0.06, H / 2), plaster)
    box("WallFront", (W, 0.12, H), (0, -D / 2 - 0.06, H / 2), plaster)
    box("WallL", (0.12, D, H), (-W / 2 - 0.06, 0, H / 2), plaster)
    box("WallR", (0.12, D, H), (W / 2 + 0.06, 0, H / 2), plaster)

    # ── 家具：BlenderKit 真实素材（搜不到打 BK_FAIL，能兜底的兜底）──
    if not scene_bk.ensure_client():
        raise RuntimeError("living: BlenderKit client unreachable")

    # 沙发靠后墙、面朝前墙电视（素材默认正面朝 -y）。用户指款：Furninova sofa Chess
    # （gallery slug 52193ec5… → 资产 id d9f03de2…；20 万面 / 68.8MiB，decimate 0.4
    # 后 ~8 万面）；Peru 那款材质节点导出全踩坑（Mix 链 base color + 高度图当法线），
    # 换这款看导出干不干净；拿不到回 teak。
    sofa = scene_bk.get_asset("d9f03de2-75c9-443d-b0fa-53b0b4e1862d")
    if sofa is None or not scene_bk.place(sofa, (0.0, D / 2 - 0.75, 0.0)):
        scene_bk.place_first("Teak Sofa by Arne Wahl Iversen", (0.0, D / 2 - 0.75, 0.0))
    flat_fabric()
    # 座位锚点：沙发靠后墙（y=1.75）、正面朝 -y 对电视 → 人朝 -y，three rotY=0
    # （blender -y → three +z）。锚点 = 座面中心（holder≈髋，不要再加偏移）；
    # x 均分沙发两翼。
    for sx in (-0.55, 0.55):
        seat(sx, -1.75, 0.0, label="living-sofa")
    # 茶几换程序化简单款（替 BlenderKit 素材）：台面 + 四腿，落在沙发前地毯上。
    tx, ty = 0.0, 0.75
    box("CoffeeTop", (1.1, 0.6, 0.05), (tx, ty, 0.42), wood)
    for i, (lx, ly) in enumerate(((tx - 0.48, ty - 0.24), (tx + 0.48, ty - 0.24),
                                  (tx - 0.48, ty + 0.24), (tx + 0.48, ty + 0.24))):
        box("CoffeeLeg%d" % i, (0.05, 0.05, 0.40), (lx, ly, 0.20), wood)
    # 电视墙：柜留程序化盒，"tv" 搜出来是电视柜素材落柜顶；屏试真素材 smart tv
    # （Sony X950G 55"——television 搜出来是台小 CRT，太玩具；落场就撤自发光板，
    # 冷光靠 TvGlow 点光撑）。素材 origin 不在几何中心（实测偏柜左）：落场后
    # bbox 中心对齐柜心；屏朝向实测反（背朝沙发）→ rot π。
    box("TvStand", (1.6, 0.4, 0.5), (0, -D / 2 + 0.3, 0.25), wood)
    scene_bk.place_first("tv", (0.0, -D / 2 + 0.35, 0.52))
    tv = scene_bk.place_first("smart tv", (0.0, -D / 2 + 0.42, 1.02),
                              rotation=(0, 0, math.pi))
    if tv is not None:
        scene_bk.recenter_xy("Sony", 0.0, -D / 2 + 0.3)
    else:
        box("TvScreen", (1.4, 0.04, 0.8), (0, -D / 2 + 0.35, 1.35), screen)
    point_light("TvGlow", (0, -D / 2 + 0.7, 1.25), energy=30.0,
                color=(0.55, 0.7, 0.95), radius=0.3)
    # 书架靠左墙前段（背贴墙）；bookshelf 那批素材 append 全炸，bookcase 是活的。
    # y=-1.2 避开相机（机位在左后角 (-2.5, 2.0)）。2026-12-26 用户：书柜去掉。
    # 落地灯右前角；暖光点光留程序化（glb punctual 带得走）
    scene_bk.place_first("floor lamp", (W / 2 - 0.5, -D / 2 + 0.6, 0.0))
    point_light("LampGlow", (W / 2 - 0.5, -D / 2 + 0.6, 1.5), energy=28.0,
                color=(1.0, 0.8, 0.55), radius=0.08)
    # 植物右后角（左前角与书架挤）
    scene_bk.place_first("plant", (W / 2 - 0.7, D / 2 - 0.5, 0.0))
    scene_bk.matte_plant()

    # ── 右墙窗 + 窗帘 ──
    # 假→真：自发光板退成天光，前面加玻璃 + 框 + 十字中梃（程序化、朝向确定）；
    # 窗帘试 BlenderKit 垂坠素材，落不下回程序化褶板。
    win_x = W / 2 - 0.02
    box("WindowSky", (0.02, 1.2, 1.4), (win_x, 0.4, 1.5), window_mat)
    frame_mat = mat("frame", (0.88, 0.87, 0.84), roughness=0.5)
    glass_mat = mat("glass", (0.85, 0.9, 0.95), roughness=0.08)
    box("WindowGlass", (0.01, 1.2, 1.4), (win_x - 0.03, 0.4, 1.5), glass_mat)
    fx = win_x - 0.06
    for nm, dims, loc in (
        ("WinFrameT", (0.1, 1.36, 0.08), (fx, 0.4, 2.24)),
        ("WinFrameB", (0.1, 1.36, 0.08), (fx, 0.4, 0.76)),
        ("WinFrameL", (0.1, 0.08, 1.56), (fx, -0.24, 1.5)),
        ("WinFrameR", (0.1, 0.08, 1.56), (fx, 1.04, 1.5)),
        ("WinMullV", (0.06, 0.05, 1.4), (fx, 0.4, 1.5)),
        ("WinMullH", (0.06, 1.2, 0.05), (fx, 0.4, 1.5)),
    ):
        box(nm, dims, loc, frame_mat)
    point_light("WindowGlow", (W / 2 - 0.5, 0.4, 1.6), energy=35.0,
                color=(0.75, 0.85, 1.0), radius=0.3)
    cur = scene_bk.place_first("curtain", (W / 2 - 0.18, 1.15, 0.0),
                               rotation=(0, 0, math.pi / 2))
    if cur is None:
        curtain("Curtain", 0.5, 1.6, pleats=6, amp=0.06,
                loc=(W / 2 - 0.12, 1.15, 1.5), rot=(0, 0, math.pi / 2),
                material=curtain_mat)
    else:
        scene_bk.recenter_xy("Curtain", None, 0.4)  # 挂中对窗心（实测挂偏）

    # ── 环境 + 相机：对角看沙发与电视墙 ──
    world_background((0.05, 0.05, 0.06), strength=0.25)
    camera("Cam", (-2.5, 2.0, 1.9), (1.4, -1.6, 0.8), lens=20)


def flat_fabric(cream=(0.85, 0.80, 0.72)):
    """Peru 沙发布料压平：Base Color 走 Mix 节点（glTF 导出器跟不动，glb 回落
    Fabric_Mask = 斑驳藏青白）；.blend 里的 Fabric_color.jpg 也进不去 glb。
    Gallery 本就是纯色布——压成奶白常量，织感不丢。
    Normal 槽也断：Fabric_bump 是高度图，three 当切线空间法线图用（R/G = 灰度
    高度）→ 法线歪 = 斑驳；Cycles 靠 Bump 节点才正确。台上纯色布 + sheen 够。"""
    n = 0
    for m in bpy.data.materials:
        if m.name not in ("Sofa", "Sofa Cushion", "Pillow"):
            continue
        if not m.use_nodes:
            continue
        bsdf = next((nd for nd in m.node_tree.nodes if nd.type == "BSDF_PRINCIPLED"), None)
        if bsdf is None:
            continue
        for l in list(bsdf.inputs["Base Color"].links):
            m.node_tree.links.remove(l)
        bsdf.inputs["Base Color"].default_value = (*cream, 1.0)
        for nm in ("Normal", "Normal Map"):
            if nm in bsdf.inputs:
                for l in list(bsdf.inputs[nm].links):
                    m.node_tree.links.remove(l)
        n += 1
    print("BK_FLAT_FABRIC", n)


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"), skip_prefixes=("Vol",))
    write_seats(out, NAME)


main()
