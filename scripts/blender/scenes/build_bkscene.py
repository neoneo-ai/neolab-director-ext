"""
build_bkscene.py — BlenderKit 场景素材导出/加载验证：整场景落场 → glb → 导演台。

用法：
    node scripts/blender/run_scene.mjs --scene bkscene [--samples N]

看点：scene 类素材（整屋 + 自带灯）走同一条 place() 管线（client 拉起 / 下载 /
append / decimate），glb 导出后 harness 装载验 parse 与观感。相机自配（素材自带
camera 不参与 render——place 不激活它）。
"""
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import scene_bk
from scene_util import camera, export_glb, parse_args, render, reset_scene

NAME = "bkscene"

# Cozy Modern Living Room.（gallery slug 5fa76394… → 资产 id 3ee7163d…）
ASSET_ID = "3ee7163d-f485-4cf5-9766-7a6839b25300"


def build():
    reset_scene()
    if not scene_bk.ensure_client():
        raise RuntimeError("bkscene: BlenderKit client unreachable")
    asset = scene_bk.get_asset(ASSET_ID)
    if asset is None or not scene_bk.place(asset, (0.0, 0.0, 0.0)):
        raise RuntimeError("bkscene: scene asset failed to place")
    # 原点给素体留位：茶几实测压出生点身上——根推离 (0,0) 的实心 mesh 足迹
    roots = [o for o in bpy.data.objects if o.parent is None and o.type == "EMPTY"]
    root = max(roots, key=lambda o: len(o.children_recursive), default=None)
    if root is not None:
        scene_bk.clear_origin(root)
    tris = sum(len(o.data.polygons) for o in bpy.data.objects if o.type == "MESH")
    print("BKSCENE_TRIS", tris)
    # 自配相机：整屋 bbox 自动取景（素材尺寸/朝向不可猜；自带 camera 不激活）
    from mathutils import Vector
    lo = Vector((1e9, 1e9, 1e9))
    hi = Vector((-1e9, -1e9, -1e9))
    for o in bpy.data.objects:
        if o.type != "MESH":
            continue
        for c in o.bound_box:
            w = o.matrix_world @ Vector(c)
            lo = Vector(map(min, lo, w))
            hi = Vector(map(max, hi, w))
    ctr = (lo + hi) / 2
    rad = (hi - lo).length / 2
    print("BKSCENE_BBOX", tuple(round(v, 2) for v in ctr), round(rad, 2))
    # 用户指的第二个人：Rigify 女 mannequin（aa6342be…）——当布景件落场（蒙皮
    # mesh + 自带 armature 照上 glb）；姿势面板绑的是 characterRoot 的骨架，
    # 带不动这具——retarget 是另一档活，先共存。
    chr_ = scene_bk.get_asset("aa6342be-2c93-44cd-92e0-5971e87a0d1e")
    if chr_ is not None:
        scene_bk.place(chr_, (ctr.x + rad * 0.45, ctr.y - rad * 0.45, 0.0),
                       rotation=(0, 0, math.radians(-30)))
    else:
        print("BK_FAIL mannequin")
    # 屋在内角往对角看（外角只会看到墙皮）：bbox 的 25%/25% 处、半高
    dx, dy, dz = hi - lo
    camera("Cam", (lo.x + dx * 0.25, lo.y + dy * 0.25, lo.z + dz * 0.55),
           (ctr.x, ctr.y, ctr.z * 0.75), lens=28)
    # 素材自带 HDRI + 太阳偏猛：压 1.5 档曝光别炸白墙
    bpy.context.scene.view_settings.exposure = -1.5


def main():
    a = parse_args()
    build()
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    render(out, NAME, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 32)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, NAME + ".glb"))


main()