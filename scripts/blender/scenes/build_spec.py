"""
build_spec.py — 声明式建景器：spec JSON → 场景（词表 = scene_util 助手的超集）。

用法：
    blender -b -P build_spec.py -- --spec <name>.spec.json --out <dir> [--samples N] [--resx W --resy H]
    # 或走 runner：node scripts/blender/run_scene.mjs --spec <dir>/<name>.spec.json
    # agent 工具链：host director.buildScene() → 同名 runner（工具 director_scene_build）

一句话建景 = agent 出这份 JSON，不必每次手写 Python。词表：
    objects[]   box{size[3]} / cylinder{radius,depth} / cone{r1,r2,depth} / sphere{radius} /
                plane{size[2]} / curtain{width,height,pleats?,amp?}
                公共字段  name? pos[3] rot[3]? bevel? color[3]? roughness? metallic?
                          emission[3]? emission_strength? sheen? transmission? alpha? verts?
    lights[]    sun{dir[3],energy?,angle?,color?} / point{pos[3],energy?,color?,radius?} /
                spot{pos[3],target[3],energy?,color?,size?,blend?} /
                area{pos[3],target[3],energy?,size?,color?}
    camera      {pos[3],target[3],lens?}      —— 进 glb 兼作导演台视角提示
    world       {color[3],strength?}
    fog         {density,size?[3],pos?[3],color?}  → Vol* 体积盒（视口专用，不进 glb）

约定与手写建景脚本同：Z-up、米、表演地面 z=0；体积盒 Vol* 前缀不进 glb。
"""
import json
import math
import os
import sys

import bpy

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scene_util import (area_light, box, camera, cone, curtain, cylinder, export_glb, mat,
                        parse_args, plane, point_light, render, reset_scene, sphere, spot,
                        sun, volume_scatter, world_background)


def _vec(v, dflt):
    return list(v) if isinstance(v, (list, tuple)) and len(v) == 3 else list(dflt)


def _rot(v):
    return tuple(v) if isinstance(v, (list, tuple)) and len(v) == 3 else (0.0, 0.0, 0.0)


# agent 猜字段名猜出来的别名口径（shell 关着读不了本文件，工具描述里也印了词表）：
# loc / location / position → pos；scale / dimensions → size；material.baseColor → color。
_POS_KEYS = ("pos", "location", "position", "loc", "center")
_SIZE_KEYS = ("size", "scale", "dimensions", "dims")
_MAT_KEYS = ("material", "mat", "pbr")
_COLOR_KEYS = ("baseColor", "base_color", "color", "diffuse")


def _first(o, keys):
    for k in keys:
        v = o.get(k)
        if v is not None:
            return v
    return None


def _pos(o, dflt=(0, 0, 0)):
    v = _first(o, _POS_KEYS)
    return _vec(v, dflt) if v is not None else list(dflt)


def _mat_of(o):
    """objects[] 的材质字段 → Principled；顶层字段与 material{} 嵌套都认，emission 给不给强度默认 0。"""
    m = _first(o, _MAT_KEYS) or {}
    color = _first(o, ("color",)) or _first(m, _COLOR_KEYS)
    return mat(
        str(o.get("name", "mat")),
        _vec(color, (0.6, 0.6, 0.6)) if color else (0.6, 0.6, 0.6),
        roughness=float(o.get("roughness") if o.get("roughness") is not None else m.get("roughness", m.get("rough", 0.6))),
        metallic=float(o.get("metallic") if o.get("metallic") is not None else m.get("metallic", m.get("metal", 0.0))),
        emission=_vec(o["emission"], (0, 0, 0)) if o.get("emission") else
                 (_vec(m["emission"], (0, 0, 0)) if m.get("emission") else None),
        emission_strength=float(o.get("emission_strength") if o.get("emission_strength") is not None
                                else m.get("emission_strength", m.get("emit_strength", 0.0))),
        transmission=float(o.get("transmission") if o.get("transmission") is not None else m.get("transmission", 0.0)),
        sheen=o.get("sheen") if o.get("sheen") is not None else m.get("sheen"),
        alpha=float(o.get("alpha") if o.get("alpha") is not None else m.get("alpha", 1.0)),
    )


def _object(o):
    kind = str(o.get("kind", "box"))
    m = _mat_of(o)
    pos = _pos(o)
    rot = _rot(o.get("rot") if o.get("rot") is not None else o.get("rotation"))
    name = str(o.get("name", kind))
    if kind == "box":
        return box(name, _vec(_first(o, _SIZE_KEYS), (1, 1, 1)), pos, m,
                   bevel=float(o.get("bevel", 0.0)), rot=rot)
    if kind == "cylinder":
        return cylinder(name, float(o.get("radius", 0.5)), float(o.get("depth", 1.0)), pos, m,
                        rot=rot, verts=int(o.get("verts", 32)))
    if kind == "cone":
        return cone(name, float(o.get("r1", 0.5)), float(o.get("r2", 0.0)), float(o.get("depth", 1.0)),
                    pos, m, rot=rot, verts=int(o.get("verts", 32)))
    if kind == "sphere":
        return sphere(name, float(o.get("radius", 0.5)), pos, m, subdiv=int(o.get("subdiv", 2)))
    if kind == "plane":
        s = _first(o, _SIZE_KEYS)
        sx = float(s[0]) if s and len(s) >= 1 else 2.0
        sy = float(s[1]) if s and len(s) >= 2 else 2.0
        return plane(name, (sx, sy), pos, m, rot=rot)
    if kind == "curtain":
        return curtain(name, float(o.get("width", 2.0)), float(o.get("height", 3.0)),
                       pleats=int(o.get("pleats", 10)), amp=float(o.get("amp", 0.12)),
                       loc=pos, rot=rot, material=m)
    raise ValueError("objects[].kind 不认：%s（可用 box / cylinder / cone / sphere / plane / curtain）" % kind)


def _light(l):
    kind = str(l.get("kind", "point"))
    name = str(l.get("name", kind))
    if kind == "sun":
        return sun(name, _pos(l, (0, 0, -1)), energy=float(l.get("energy", 3.0)),
                   angle=math.radians(float(l.get("angle", 2.0))), color=tuple(_vec(l.get("color"), (1, 0.96, 0.88))))
    if kind == "point":
        return point_light(name, _pos(l, (0, 0, 1)), energy=float(l.get("energy", 40.0)),
                           color=tuple(_vec(l.get("color"), (1, 1, 1))), radius=float(l.get("radius", 0.08)))
    if kind == "spot":
        return spot(name, _pos(l, (0, 0, 3)), _vec(l.get("target"), (0, 0, 0)),
                    energy=float(l.get("energy", 800.0)), color=tuple(_vec(l.get("color"), (1, 1, 1))),
                    size=math.radians(float(l.get("size", 28))), blend=float(l.get("blend", 0.3)),
                    radius=float(l.get("radius", 0.08)))
    if kind == "area":
        return area_light(name, _pos(l, (0, 0, 3)), _vec(l.get("target"), (0, 0, 0)),
                          energy=float(l.get("energy", 100.0)), size=float(l.get("size", 1.0)),
                          color=tuple(_vec(l.get("color"), (1, 1, 1))))
    raise ValueError("lights[].kind 不认：%s（可用 sun / point / spot / area）" % kind)


def build_from_spec(spec):
    reset_scene()
    for o in spec.get("objects", []) or []:
        _object(o)
    for l in spec.get("lights", []) or []:
        _light(l)
    cam = spec.get("camera")
    if cam:
        camera("Cam", _pos(cam, (4, -4, 2)), _vec(cam.get("target"), (0, 0, 0.8)),
               lens=float(cam.get("lens", 35.0)))
    world = spec.get("world")
    if world:
        world_background(_vec(world.get("color"), (0.5, 0.6, 0.75)), float(world.get("strength", 1.0)))
    fog = spec.get("fog")
    if fog:
        size = _vec(fog.get("size"), (20, 20, 6))
        pos = _vec(fog.get("pos"), (0, 0, size[2] / 2))
        box("VolFog", size, pos,
            volume_scatter("fog", density=float(fog.get("density", 0.02)),
                           color=tuple(fog.get("color", (0.8, 0.85, 1.0))), anisotropy=0.4))


def main():
    a = parse_args()
    spec_path = str(a.get("spec", ""))
    if not spec_path:
        print("build_spec: 缺 --spec <name>.spec.json")
        sys.exit(1)
    with open(spec_path, encoding="utf-8") as fh:
        spec = json.load(fh)
    build_from_spec(spec)
    out = str(a.get("out", os.path.join(os.path.dirname(os.path.abspath(__file__)), "out")))
    name = os.path.splitext(os.path.basename(spec_path))[0]
    # 工具链落盘叫 <name>.spec.json —— 产物名回 <name>.glb/.png（与 buildScene 的核对口径一致）。
    if name.endswith(".spec"):
        name = name[: -len(".spec")]
    render(out, name, engine=str(a.get("engine", "CYCLES")), samples=int(a.get("samples", 48)),
           resx=int(a.get("resx", 1280)), resy=int(a.get("resy", 720)), device=str(a.get("device", "auto")))
    export_glb(os.path.join(out, name + ".glb"), skip_prefixes=("Vol",))


main()
