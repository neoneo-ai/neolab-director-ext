"""corr_test —— 矫正 shape key 实验：Blender 里套库姿势 + 肘/膝/腕/踝矫正键，渲 corr off/on 对比。

用法：blender -b -P corr_test.py -- --glb <模型.glb> --scene <scene.json> --out <目录> [--amp 0.015]
套姿势口径与运行时一致：record.q = 绝对局部四元数（xyzw），record.p 为绝对局部位置（只 Hips 有）。
"""
import bpy
import json
import math
import re
import sys
from mathutils import Euler, Matrix, Quaternion, Vector

def arg(name, dflt):
    key = '--' + name
    return sys.argv[sys.argv.index(key) + 1] if key in sys.argv else dflt

GLB = arg('glb', 'public/models/bodyFemale.glb')
SCENE = arg('scene', 'pose-lib/poses/sit/sweetan008-sitting-pose.scene.json')
OUT = arg('out', 'scripts/blender/out')
AMP = float(arg('amp', 0.015))
SIZE = int(arg('size', 640))

# 矫正关节：骨短名 → (球半径 m, 说明)；轴 = 该骨指向子骨的方向（绑定位）
CORR = {
    'LeftForeArm': (0.07, 'elbowL'), 'RightForeArm': (0.07, 'elbowR'),
    'LeftLeg': (0.09, 'kneeL'), 'RightLeg': (0.09, 'kneeR'),
    'LeftHand': (0.05, 'wristL'), 'RightHand': (0.05, 'wristR'),
    'LeftFoot': (0.05, 'ankleL'), 'RightFoot': (0.05, 'ankleR'),
}

def short(name):
    return re.sub(r'^mixamorig\d*[:._\-]*', '', name)

bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=GLB)
arm = next(o for o in bpy.data.objects if o.type == 'ARMATURE')
mesh = next(o for o in bpy.data.objects if o.type == 'MESH')
doc = json.load(open(SCENE, encoding='utf-8'))
subj = doc['subjects'][0]
root = subj.get('root') or {}
rest_off = Vector(root.get('position') or [0, 0, 0])

rest_bones = {short(b.name): b for b in arm.data.bones}
pose_bones = {short(b.name): b for b in arm.pose.bones}

_rwc = {}
def _rest_world(b):
    if b.name not in _rwc:
        m = b.matrix_local
        _rwc[b.name] = (_rest_world(b.parent) if b.parent else Matrix.Identity(4)) @ m
    return _rwc[b.name]

# ── 中点骨（--mid）：前臂/小腿中段各插一根，子骨改挂中点 → 弯折摊到两节；
#    权重手工移交中点带（bone heat 全量重算在这副资产上炸 Loop in parents）。
if arg('mid', ''):
  import traceback as _tb
  try:
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode='EDIT')
    eb = arm.data.edit_bones
    byshort = {short(b.name): b for b in eb}
    for pk, ck in (('LeftForeArm', 'LeftHand'), ('RightForeArm', 'RightHand'),
                   ('LeftLeg', 'LeftFoot'), ('RightLeg', 'RightFoot')):
        pb, cb = byshort[pk], byshort[ck]
        d = pb.tail - pb.head
        L = d.length
        Lc = (cb.tail - cb.head).length
        mid = eb.new(short(pb.name) + 'Mid')
        mid.parent = pb
        mid.use_connect = False
        mid.head = Vector((0, 0.5 * L, 0))
        mid.tail = Vector((0, L, 0))
        mid.roll = pb.roll
        pb.tail = pb.head + d * 0.5
        cb.parent = mid
        cb.use_connect = True
        cb.tail = Vector((0, Lc, 0))
    bpy.ops.object.mode_set(mode='OBJECT')
    bpy.ops.object.select_all(action='DESELECT')
    mesh.select_set(True)
    arm.select_set(True)
    bpy.context.view_layer.objects.active = mesh
    # 手工混合权重：原骨中段带 [0.4,0.8] 内的权重按平滑 bump 移交中点骨
    # （bone heat 全量重算在这副资产上会炸「Loop in parents」，只动该动的顶点）。
    mw = {}
    for pk, ck in (('LeftForeArm', 'LeftHand'), ('RightForeArm', 'RightHand'),
                   ('LeftLeg', 'LeftFoot'), ('RightLeg', 'RightFoot')):
        pbn = short(pk)
        pbw = mesh.vertex_groups.get(pbn) or mesh.vertex_groups.new(name=pbn)
        mvg = mesh.vertex_groups.get(pbn + 'Mid') or mesh.vertex_groups.new(name=pbn + 'Mid')
        rb = rest_bones[pk]
        hw = _rest_world(rb).to_translation()
        u = (_rest_world(rb).to_3x3() @ Vector((0, 1, 0))).normalized()
        # 插中点后原骨 tail 已被截到半段 → 还原全长做参数化
        L = (rb.tail_local - rb.head_local).length * 2 if hasattr(rb, 'tail_local') else 0.4
        mw[pbn] = (pbw, mvg, hw, u, L)
    for v in mesh.data.vertices:
        p = mesh.matrix_world @ v.co
        for pbn, (pbw, mvg, hw, u, L) in mw.items():
            w0 = next((g.weight for g in v.groups if g.group == pbw.index), 0)
            if w0 <= 1e-4:
                continue
            t = (p - hw).dot(u) / L
            if not (0.4 <= t <= 0.8):
                continue
            bump = math.sin(math.pi * (t - 0.4) / 0.4)
            mvg.add(w0 * bump, v.index, 'REPLACE')
            pbw.add(w0 * (1 - bump), v.index, 'REPLACE')
  except Exception:
    print('MID FAIL\n' + _tb.format_exc())
    raise SystemExit(1)

# ── 手动 FK 姿势（--manual）：bind 旋转全单位 → 骨帧 = 世界轴，FK 直观；
#    目的只是给肘/膝一个足量的弯，看矫正键对折缝的作用，不追求复刻库姿势。
MANUAL = {
    'Hips': {'loc': (0, 0, -0.42), 'rot': (0.22, 0, 0)},
    'Spine': {'rot': (0.15, 0, 0)},
    # 坐：大腿前摆到近水平、小腿折回垂直（膝 90°）；T-pose 手臂沿 ±X → 绕 Y 放下、绕 X 折肘
    'LeftUpLeg': {'rot': (-1.4, 0, 0)}, 'RightUpLeg': {'rot': (-1.4, 0, 0)},
    'LeftLeg': {'rot': (1.4, 0, 0)}, 'RightLeg': {'rot': (1.4, 0, 0)},
    'LeftFoot': {'rot': (1.0, 0, 0)}, 'RightFoot': {'rot': (1.0, 0, 0)},
    'LeftArm': {'rot': (0, 1.15, 0)}, 'RightArm': {'rot': (0, -1.15, 0)},
    'LeftForeArm': {'rot': (-1.2, 0, 0)}, 'RightForeArm': {'rot': (-1.2, 0, 0)},
}

# ── 套姿势（与运行时 applyRecords 同口径：record = 绝对局部变换 T(p)·R(q)，glTF 轴序）──
# glTF(y-up) → Blender(z-up) 是物体级换基 C=Rx(+90°)：在 glTF 空间把「bind 兜底 + record
# 绝对局部变换」累成每根骨的世界矩阵，再整体共轭 C 喂 pb.matrix —— 不赌骨局部轴约定。
C4 = Matrix.Rotation(math.radians(90), 4, 'X')
C4i = C4.inverted()

_raw = open(GLB, 'rb').read()
_jlen = int.from_bytes(_raw[12:16], 'little')
_glb = json.loads(_raw[20:20 + _jlen].decode('utf-8'))
_rest_local = {}
_parent = {}
for i, nd in enumerate(_glb['nodes']):
    t = nd.get('translation') or [0, 0, 0]
    r = nd.get('rotation') or [0, 0, 0, 1]
    _rest_local[i] = Matrix.Translation(Vector(t)) @ Quaternion((r[3], r[0], r[1], r[2])).to_matrix().to_4x4()
    for c in nd.get('children') or []:
        _parent[c] = i
_parents_set = set(_parent.values())
_order = [i for i in range(len(_glb['nodes'])) if i not in _parents_set]
_world = {}
_recipes = {} if arg('nopose', '') else (subj.get('bones') or {})
for i in _order:
    stack = [i]
    while stack:
        n = stack.pop()
        name = _glb['nodes'][n].get('name') or ''
        key = short(name)
        rec = _recipes.get(key)
        M = _rest_local[n]
        if rec and (rec.get('q') or rec.get('p')):
            q, p = rec.get('q'), rec.get('p')
            M = Matrix.Identity(4)
            if q and len(q) == 4:
                M = M @ Quaternion((q[3], q[0], q[1], q[2])).to_matrix().to_4x4()
            if p and len(p) == 3:
                M = Matrix.Translation(Vector(p)) @ M
        pw = _world.get(_parent.get(n)) if _parent.get(n) is not None else None
        _world[n] = (pw or Matrix.Identity(4)) @ M
        pb = pose_bones.get(key)
        if pb and not arg('manual', ''):
            pb.matrix = C4 @ _world[n] @ C4i
        stack.extend(_glb['nodes'][n].get('children') or [])

# 手动 FK：只写 MANUAL 里的骨（其余保持 bind），FK 链自然继承父骨。
if arg('manual', ''):
    for key, spec in MANUAL.items():
        pb = pose_bones.get(key)
        if not pb:
            continue
        pb.rotation_mode = 'XYZ'
        pb.rotation_euler = Euler(spec.get('rot') or (0, 0, 0))
        if spec.get('loc'):
            pb.location = Vector(spec['loc'])
    # 中点骨模式：同一条弯对半分给原骨与中点骨 —— 总弯不变，折缝摊到两节
    if arg('mid', ''):
        for pk in ('LeftForeArm', 'RightForeArm', 'LeftLeg', 'RightLeg'):
            po, pm = pose_bones.get(pk), pose_bones.get(pk + 'Mid')
            if po and pm:
                po.rotation_euler = Euler(tuple(e * 0.5 for e in po.rotation_euler))
                pm.rotation_euler = po.rotation_euler
bpy.context.view_layer.update()

for key in ('Hips', 'Spine2', 'Head', 'LeftForeArm', 'LeftHand', 'LeftFoot'):
    print('REST', key, tuple(round(v, 3) for v in _rest_world(rest_bones[key]).to_translation()))
_dg = bpy.context.evaluated_depsgraph_get()
_ev = mesh.evaluated_get(_dg)
_zmin = min((_ev.matrix_world @ Vector(c)).z for c in _ev.bound_box)
arm.location.z -= _zmin
mesh.location.z -= _zmin
bpy.context.view_layer.update()

# ── 矫正 shape key：关节邻域顶点沿「离骨轴径向」外扩，补 LBS 捏缩 ──
# 弯侧加权（--k）：flex = 子段方向去掉父段方向分量 = 弯折时肉挤过去的那一侧；
# 折侧多补、伸侧少补（a ∈ [0.15, 2.4]），治各向同性外扩的「充气感」。
mesh.shape_key_add(name='Basis', from_mix=False)
to_mesh = mesh.matrix_world.inverted() @ arm.matrix_world
K = float(arg('k', 0.9))
joint_pts = {}
for key, (radius, label) in CORR.items():
    rb = rest_bones.get(key)
    if not rb:
        continue
    center = to_mesh @ _rest_world(rb).to_translation()
    child = next((c for c in rb.children if short(c.name) in rest_bones), None)
    childC = (to_mesh @ _rest_world(child).to_translation()) if child else None
    axis = ((childC - center).normalized() if childC else Vector((0, 0, 1)))
    flex = Vector((0, 0, 1))
    if childC and rb.parent:
        pc = to_mesh @ _rest_world(rb.parent).to_translation()
        dirP = center - pc
        dirP = dirP.normalized() if dirP.length > 1e-6 else dirP
        dirC = (childC - center).normalized()
        f = dirC - dirP * dirP.dot(dirC)
        if f.length > 1e-6:
            flex = f.normalized()
    joint_pts[label] = (center, axis, radius, flex)

sk_basis = mesh.data.shape_keys.key_blocks['Basis']
keys = {}
for label, (center, axis, radius, flex) in joint_pts.items():
    sk = mesh.shape_key_add(name='corr_' + label, from_mix=False)
    for i, v in enumerate(mesh.data.vertices):
        d = v.co - center
        dist = d.length
        if dist > radius * 2.5:
            continue
        radial = d - axis * d.dot(axis)
        rl = radial.length
        if rl < 1e-6:
            continue
        w = math.exp(-(dist / radius) ** 2)
        rd = radial / rl
        a = min(2.4, max(0.15, 1 + K * rd.dot(flex)))
        sk.data[i].co = sk_basis.data[i].co + rd * (AMP * w * a)
    keys[label] = sk

# ── 相机 / 光 / 渲染 ──
cam_data = bpy.data.cameras.new('cam')
cam_data.lens = 45
cam = bpy.data.objects.new('cam', cam_data)
_dg2 = bpy.context.evaluated_depsgraph_get()
_ev2 = mesh.evaluated_get(_dg2)
_bb2 = [(_ev2.matrix_world @ Vector(c)) for c in _ev2.bound_box]
_ctr = Vector((
    (min(c.x for c in _bb2) + max(c.x for c in _bb2)) / 2,
    (min(c.y for c in _bb2) + max(c.y for c in _bb2)) / 2,
    (min(c.z for c in _bb2) + max(c.z for c in _bb2)) / 2,
))
cam.location = _ctr + Vector((1.05, -1.5, 0.5))
cam.rotation_euler = (_ctr - Vector(cam.location)).to_track_quat('-Z', 'Y').to_euler()
bpy.context.scene.collection.objects.link(cam)
bpy.context.scene.camera = cam
sun_data = bpy.data.lights.new('sun', 'SUN')
sun_data.energy = 3.0
sun = bpy.data.objects.new('sun', sun_data)
sun.rotation_euler = (math.radians(55), 0, math.radians(35))
bpy.context.scene.collection.objects.link(sun)
world = bpy.data.worlds.new('w')
world.use_nodes = True
world.node_tree.nodes['Background'].inputs[0].default_value = (0.35, 0.35, 0.42, 1)
world.node_tree.nodes['Background'].inputs[1].default_value = 0.6
bpy.context.scene.world = world
scn = bpy.context.scene
scn.render.resolution_x = SIZE
scn.render.resolution_y = SIZE
scn.render.engine = 'BLENDER_WORKBENCH'
scn.display.shading.light = 'STUDIO'
scn.display.shading.color_type = 'MATERIAL'
scn.display.shading.show_cavity = True
scn.display.shading.cavity_type = 'BOTH'
scn.display.shading.cavity_ridge_factor = 1.5
scn.display.shading.cavity_valley_factor = 1.5
for o in bpy.data.objects:
    if o.type == 'MESH' and o is not mesh:
        o.hide_render = True

import os
os.makedirs(OUT, exist_ok=True)

# ── 导出带矫正键的 GLB（--export <路径>）：姿势复位回 bind，键随 glTF morph 出去 ──
_export = arg('export', '')
if _export:
    for pb in arm.pose.bones:
        pb.location = (0, 0, 0)
        pb.rotation_mode = 'QUATERNION'
        pb.rotation_quaternion = (1, 0, 0, 0)
    bpy.context.view_layer.update()
    bpy.ops.object.select_all(action='DESELECT')
    mesh.select_set(True)
    arm.select_set(True)
    bpy.context.view_layer.objects.active = mesh
    bpy.ops.export_scene.gltf(filepath=_export, export_format='GLB', use_selection=True)
    print('✓ export', _export, 'keys', list(keys.keys()))
    sys.exit(0)
print('OBJ', [(o.name, o.type, tuple(round(v, 2) for v in o.location),
               tuple(round(v, 2) for v in o.dimensions), o.hide_render) for o in bpy.data.objects])
dg = bpy.context.evaluated_depsgraph_get()
origin = Vector(cam.location)
direction = (Vector((0, 0, 0.42)) - origin).normalized()
hit, hloc, hnrm, hidx, hobj, hmat = scn.ray_cast(dg, origin, direction)
print('RAY', hit, hobj.name if hobj else None, tuple(round(v, 2) for v in hloc))
ev = mesh.evaluated_get(dg)
bb = [ev.matrix_world @ Vector(c) for c in ev.bound_box]
print('BB', tuple(round(v, 2) for v in (min(c.x for c in bb), min(c.y for c in bb), min(c.z for c in bb))),
      tuple(round(v, 2) for v in (max(c.x for c in bb), max(c.y for c in bb), max(c.z for c in bb))))
print('CAM', tuple(round(v, 2) for v in cam.location), tuple(round(v, 2) for v in cam.rotation_euler))
print('MESH_VERTS', len(mesh.data.vertices), 'MODS', [(m.type) for m in mesh.modifiers])
base = os.path.splitext(os.path.basename(SCENE))[0]
for value, tag in ((0.0, 'off'), (1.0, 'on')):
    for sk in keys.values():
        sk.value = value
    scn.render.filepath = os.path.join(OUT, f'{base}.corr-{tag}.png')
    bpy.ops.render.render(write_still=True)
    print(f'✓ {scn.render.filepath}')
