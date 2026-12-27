"""
scene_bk.py — BlenderKit 素材助手（headless）：client 拉起 / 搜索 / 下载落场景。

BlenderKit 插件的任务流靠 UI timer 泵（client_communication_timer 收 client 报告、
分发搜索 / 下载 / append 任务）；headless（-b -P）下 timer 不注册——这里手动泵：
循环里每次调一遍 client_communication_timer，任务随之推进。

搜索走 search.get_search_simple（阻塞 REST，不经 timer）；
下载必须走 download.start_download 且带 model_location / model_rotation——
append_asset 只认 downloaders 或 model_location，否则文件下了、场景里没有。
下载走 start_download 而非 download()：前者自动组 downloaders（落场景的入口）。

用法（build_xxx.py 内）：
    import scene_bk
    if not scene_bk.ensure_client():
        raise RuntimeError("BlenderKit client unreachable")
    assets = scene_bk.search("chair", limit=5)
    scene_bk.place(assets[0], location=(-1, 0.5, 0), rotation=(0, 0, 0.6))
"""
import time

import bpy
from mathutils import Vector

from bl_ext.user_default.blenderkit import client_lib, download, global_vars, timer, utils, paths
from bl_ext.user_default.blenderkit.search import get_search_simple


def ensure_client(timeout: float = 40.0) -> bool:
    """拉起 Blendkit-Client 并泵到可达；False = 不可达（调用方显式失败，不静默）。

    端口被占（用户 Blender 开着、client 已在跑）时：首次 spawn 绑不上端口即死，
    timer 失败路径会 reorder_ports 换端口重拉——泵循环里自然消化。
    """
    if not client_lib.is_client_process_alive():
        client_lib.start_blenderkit_client()
    deadline = time.time() + timeout
    while time.time() < deadline:
        timer.client_communication_timer()
        if global_vars.CLIENT_ACCESSIBLE:
            return True
        time.sleep(0.2)
    return global_vars.CLIENT_ACCESSIBLE


def search(term: str, asset_type: str = "model", limit: int = 10) -> list:
    """阻塞搜索，返回素材 dict 列表（name / id / files / licenseType / …）。

    blocking_request 的读超时只有 1s：client 刚拉起还在初始化时会直接超时抛
    ReadTimeoutError——重试几次（client 起来后就快了），别让整个建景死在第一搜。
    """
    last: Exception | None = None
    for _ in range(6):
        try:
            # 多词搜索词的空格要 %20 编码：query 拼法是裸 f"+name:{v}"，空格直接
            # 进 URL 会让 client 回空响应（coffee table / floor lamp 实测全挂；
            # %20 与 + 实测都通，引号与 %22 不通）。
            name = term.replace(" ", "%20")
            return get_search_simple({"name": name, "asset_type": asset_type},
                                     page_size=limit, max_results=limit)
        except Exception as e:  # client 忙 / 冷启动 / 空响应
            last = e
            time.sleep(1.5)
    raise last  # type: ignore[misc]


def get_asset(asset_id: str):
    """按 BlenderKit 资产 id 直取详情（{BLENDKIT_API}/assets/{id}/）。

    坑：gallery URL（/asset-gallery-detail/<slug>/）里的 id 是页面 slug，
    不是资产 id（Peru 3-Seater：页面 ebc31617… vs 资产 b591e05b…，拿 slug 查
    直接 404）；真 id 在页面「Get this model」链接 / 缩略图路径里。"""
    try:
        last = None
        for _ in range(6):  # 同 search：client 冷启动 1s 读超时重试
            try:
                resp = client_lib.blocking_request(
                    "%s/assets/%s/" % (paths.BLENDKIT_API, asset_id), "GET",
                    utils.get_headers())
                break
            except Exception as e:
                last = e
                time.sleep(1.5)
        else:
            raise last
        j = resp.json()
        if isinstance(j, dict) and j.get("name"):
            return j
        print("BK_GET_ASSET_MISS", asset_id,
              j.get("statusCode") if isinstance(j, dict) else type(j).__name__)
        return None
    except Exception as e:
        print("BK_GET_ASSET_ERR", asset_id, type(e).__name__)
        return None


def clear_origin(root, margin: float = 0.6, flat: float = 0.15, iters: int = 4) -> int:
    """原点给素体留位：实心 mesh 的足迹（bbox 的 x-y）占住 (0,0) 就把 root 沿
    最小穿透轴推出去，迭代几轮直到没人占。导演台素体出生在 (0,0)，布景直接落
    原点会跟桌子/沙发穿模（bkscene 的茶几实测压身上）。平片（z 向 ≤ flat 的
    地毯/地板）不算——素体站地毯上不叫穿模；茶几 0.4 高算（腿会穿它）。
    返回推的次数。"""
    meshes = [o for o in root.children_recursive if o.type == "MESH"]
    pushes = 0
    for _ in range(iters):
        best = None  # (dist, dx, dy)
        for o in meshes:
            d = o.dimensions
            if d.z <= flat:
                continue
            bb = [o.matrix_world @ Vector(c) for c in o.bound_box]
            x0, x1 = min(v.x for v in bb), max(v.x for v in bb)
            y0, y1 = min(v.y for v in bb), max(v.y for v in bb)
            if not (x0 <= 0 <= x1 and y0 <= 0 <= y1):
                continue
            # 沿 x 或 y 逃出足迹：取两轴里逃逸距离小的那个轴推
            dx_p, dx_n = margin - x0, -(x1 + margin)
            dy_p, dy_n = margin - y0, -(y1 + margin)
            ex = min(abs(dx_p), abs(dx_n))
            ey = min(abs(dy_p), abs(dy_n))
            if ex <= ey:
                cand = (ex, dx_p if abs(dx_p) <= abs(dx_n) else dx_n, 0.0)
            else:
                cand = (ey, 0.0, dy_p if abs(dy_p) <= abs(dy_n) else dy_n)
            if best is None or cand[0] < best[0]:
                best = cand
        if best is None:
            break
        root.location.x += best[1]
        root.location.y += best[2]
        pushes += 1
    print("BK_CLEAR_ORIGIN", pushes)
    return pushes


def recenter_xy(root_prefix: str, tx=None, ty=None):
    """把 root 下 mesh 的 bbox 中心水平对齐到 (tx, ty)（None = 该轴不动）：
    素材 origin 常不在几何中心（Sony TV 偏 0.4m、窗帘实测挂偏），落场后按
    bbox 校正。返回 root（没找到打 RECENTER_MISS）。"""
    root = next((o for o in bpy.data.objects if o.name.startswith(root_prefix)), None)
    if root is None:
        print("RECENTER_MISS", root_prefix)
        return None
    lo = Vector((1e9, 1e9, 1e9))
    hi = Vector((-1e9, -1e9, -1e9))
    for o in root.children_recursive:
        if o.type != "MESH":
            continue
        for c in o.bound_box:
            w = o.matrix_world @ Vector(c)
            lo = Vector(map(min, lo, w))
            hi = Vector(map(max, hi, w))
    ctr = (lo + hi) / 2
    if tx is not None:
        root.location.x += tx - ctr.x
    if ty is not None:
        root.location.y += ty - ctr.y
    print("RECENTER", root_prefix, tuple(round(v, 3) for v in (ctr.x, ctr.y)))
    return root


def decimate_new(before_names: set, ratio: float = 0.3, min_tris: int = 5000) -> int:
    """落场的新 mesh 里超 min_tris 面的加 Decimate（ratio）——几何是 glb 的大头
    （living 23MB / bkdemo 47MB 都是 mesh 字节），舞台几米外看 40% 面足够。
    export_apply 会把修改器烘进 glb；Cycles 出帧同吃（叶略简，距离上看不出）。
    返回加了修改器的对象数。

    2026-12-26 调档：导演台的布景喂视频生成，不追求高清——0.4/2 万 → 0.3/5 千，
    bkscene 212MB 还太大；中等 mesh 才是面数大头（250 万面里 7 个过 2 万的减完仍 250 万）。"""
    n = 0
    for o in bpy.data.objects:
        if o.name in before_names or o.type != "MESH":
            continue
        if len(o.data.polygons) <= min_tris:
            continue
        mod = o.modifiers.new("bkdec", "DECIMATE")
        mod.ratio = ratio
        n += 1
    print("BK_DECIMATED", n)
    return n


def place(asset: dict, location=(0.0, 0.0, 0.0), rotation=(0.0, 0.0, 0.0),
          resolution: str = "blend", timeout: float = 300.0) -> bool:
    """下载素材并落场景；泵到任务出队。True = 场景里出现了新对象。

    任务出队 = 成功（append 完）或报错（_report_download_error 也 pop）——
    以场景对象增量定成败，不猜。
    """
    n_before = len(bpy.data.objects)
    names_before = {o.name for o in bpy.data.objects}
    last: Exception | None = None
    for _ in range(4):  # 同 search：client 冷启动 1s 读超时重试
        try:
            download.start_download(asset, model_location=tuple(location),
                                    model_rotation=tuple(rotation),
                                    resolution=resolution)
            break
        except Exception as e:
            last = e
            time.sleep(1.0)
    else:
        raise last  # type: ignore[misc]
    had_task = bool(download.download_tasks)
    if not had_task and len(bpy.data.objects) > n_before:
        decimate_new(names_before)  # start_download 的同步 append 路径（盘上已有、场景重复用）
        return True
    deadline = time.time() + timeout
    while time.time() < deadline:
        timer.client_communication_timer()
        if had_task and not download.download_tasks:
            ok = len(bpy.data.objects) > n_before
            if ok:
                decimate_new(names_before)
            return ok
        time.sleep(0.3)
    ok = len(bpy.data.objects) > n_before
    if ok:
        decimate_new(names_before)
    return ok


def place_first(term: str, location=(0.0, 0.0, 0.0), rotation=(0.0, 0.0, 0.0),
                timeout: float = 300.0):
    """搜 <term> 落第一个结果；失败打 BK_FAIL 不炸场（布景可缺件，壳体仍在）。

    返回落场的 asset dict（None = 没落）；调用方据此决定程序化兜底。
    搜索最终失败也不抛：布景宁可缺件不能死场。
    """
    try:
        results = search(term, limit=5)
    except Exception as e:
        print("BK_FAIL", term, "search error:", type(e).__name__)
        return None
    if not results:
        print("BK_FAIL", term, "no results")
        return None
    # 逐个试：第一个结果可能下载/append 炸（实测有 blend 版本坏的素材）
    for asset in results:
        try:
            ok = place(asset, location=location, rotation=rotation, timeout=timeout)
        except Exception as e:
            print("BK_PLACE", "ERR", term, "|", asset.get("name"), type(e).__name__)
            continue
        if ok:
            print("BK_PLACE", "OK", term, "|", asset.get("name"))
            return asset
        print("BK_PLACE", "FAIL", term, "|", asset.get("name"))
    print("BK_FAIL", term, "all results failed")
    return None


def matte_plant():
    """植物材质转哑光常量（上台前清洗，props 清理路径的同款思路）：
    叶片 metallic 0.118 + roughness 接 ColorRamp、茎 transmission+coat——进 glb 后
    three 没有 env 可反射，方向光打光面 = 银白边；transmission 被 sets.ts 降级成
    玻璃态（transparent 0.28 + rough 0.15 + coat 残留）= 白玻璃茎。
    断 gloss 输入给常量、留 base color 链（叶脉还在）；Cycles 出帧同吃这档哑光。

    针对 BlenderKit 那株热带盆栽（材质名 Daun*/Batang*）：
      · 全量 Principled 洗（叶是双 Principled 透背混树，洗一个不够）；
      · Normal（叶脉浮雕）也断——台上与 baseColor 叠出条纹着色；
      · 茎 base color 接 Hue/Sat 节点链，glTF 导出器不认 → 回落默认白，换常量浅灰绿；
      · 叶贴图 margin = 白 RGB + alpha 0：alpha 链过 MIX 导出器跟不动 → alphaMode
        OPAQUE → three 无视 alpha，叶卷边曝白边；image Alpha 直连 Principled Alpha
        逼导出器写 alphaMode。
    """
    n = 0
    for m in bpy.data.materials:
        if not (m.name.startswith("Daun") or m.name.startswith("Batang")):
            continue
        nt = m.node_tree
        for bsdf in (nd for nd in nt.nodes if nd.type == "BSDF_PRINCIPLED"):
            for nm in ("Roughness", "Metallic", "Transmission Weight", "Transmission",
                       "Coat Weight", "Clearcoat", "Sheen Weight", "Sheen",
                       "Specular IOR Level", "Specular", "Normal", "Normal Map"):
                if nm in bsdf.inputs:
                    for l in list(bsdf.inputs[nm].links):
                        nt.links.remove(l)
            for nm, val in (("Roughness", 0.45), ("Metallic", 0.0),
                            ("Transmission Weight", 0.0), ("Transmission", 0.0),
                            ("Coat Weight", 0.0), ("Clearcoat", 0.0),
                            ("Sheen Weight", 0.0), ("Sheen", 0.0),
                            ("Specular IOR Level", 0.2), ("Specular", 0.2)):
                if nm in bsdf.inputs:
                    bsdf.inputs[nm].default_value = val
            if m.name.startswith("Batang"):
                for l in list(bsdf.inputs["Base Color"].links):
                    nt.links.remove(l)
                bsdf.inputs["Base Color"].default_value = (0.58, 0.65, 0.55, 1.0)
        if m.name.startswith("Daun"):
            src = next((nd for nd in nt.nodes if nd.type == "TEX_IMAGE" and
                        (nd.image.name if nd.image else "").startswith(("1.1", "2.2"))),
                       None)
            if src is not None:
                for bsdf in (nd for nd in nt.nodes if nd.type == "BSDF_PRINCIPLED"):
                    if not bsdf.inputs["Alpha"].is_linked:
                        nt.links.new(src.outputs["Alpha"], bsdf.inputs["Alpha"])
        n += 1
    print("BK_MATTED", n)