/**
 * index.ts — 导演台扩展入口：状态 + 截图导出 + 模型伺服兜底。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DirectorError, bindEnv, deleteShot, exportAnimFrames, exportScreenshot, listHdri, listScenes, listShots, readHdri, readScene, readShot, saveScene, saveShot, statusPayload } from './director.js';
import { completeCommand, pollCommands } from './agent.js';
import { API, dataDir, extDir } from './director-consts.js';
import { MODELS_PREFIX, serveModel } from './models.js';
import { POSELIB_PREFIX, servePoseLib } from './poselib.js';
function sendJson(reply, payload, status = 200) {
    reply.status(status).type('application/json').send(payload);
}
function fail(reply, text, status = 400, code = 'director_bad_request') {
    sendJson(reply, { success: false, code, error: text }, status);
}
function jsonBody(req) {
    try {
        const body = req.body;
        const text = Buffer.isBuffer(body) ? body.toString('utf8')
            : body === null || body === undefined ? '' : String(body);
        const data = JSON.parse(text);
        return (data ?? {});
    }
    catch {
        throw new DirectorError('director_bad_request', '请求体不是 JSON');
    }
}
/* ── 布景侧车（seats / cast）自给自足 ──────────────────────────────────────
 * studio 的 ESM 缓存按 URL 认模块：director.js 加了新导出、ext-reload 只破
 * index.js 的缓存，依赖模块还是旧那份 → 新导出读不到。侧车这两族逻辑干脆
 * 落在 index.js 自己（fs/path 直读），不往 director.js 加导出，免重启 studio。 */
function sceneSidecarDirs(extDir) {
    return [path.join(dataDir(), 'director', 'scenes'), path.join(extDir, 'scripts', 'blender', 'scenes', 'out')];
}
function stemOf(name) {
    return path.basename(String(name ?? '')).replace(/[<>:"/\\|?*]/g, '')
        .replace(/\.(glb|seats\.json|cast\.json)$/i, '').replace(/\.+$/, '').trim();
}
function readSidecar(extDir, name, suffix) {
    const stem = stemOf(name);
    if (!stem)
        return null;
    for (const dir of sceneSidecarDirs(extDir)) {
        const dest = path.join(dir, `${stem}${suffix}`);
        if (fs.existsSync(dest)) {
            try {
                return JSON.parse(fs.readFileSync(dest, 'utf8'));
            }
            catch {
                return null;
            }
        }
    }
    return null;
}
function writeSidecar(extDir, name, suffix, file) {
    const stem = stemOf(name) || 'set';
    const dir = sceneSidecarDirs(extDir)[0];
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `${stem}${suffix}`), JSON.stringify(file ?? {}, null, 2));
    return `${stem}${suffix}`;
}
/* ── 姿势库手动质量标侧车（quality-manual.json）────────────────────────────
 * 启发式（scripts/poseQuality.mjs）写 index.json 的 quality 字段，重跑即覆盖；
 * 手动标单独落 <数据根>/pose/lib/quality-manual.json（{ id: 'stiff' }，清标删键），
 * 同步 / 重烘都不碰它。面板读 index 后叠这份。 */
function qualityManualFile() {
    return path.join(dataDir(), 'pose', 'lib', 'quality-manual.json');
}
function readQualityManual() {
    try {
        const data = JSON.parse(fs.readFileSync(qualityManualFile(), 'utf8'));
        return (data && typeof data === 'object' && !Array.isArray(data) ? data : {});
    }
    catch {
        return {};
    }
}
/* ── 实验姿势扫描 ──────────────────────────────────────────────────────────
 * 数据根 poses/ 下没进索引的场景文件（旧库遗留 / 实验产物）：面板勾「实验库」
 * 才显示。只回元数据（id / path / 组=目录名），不读场景内容；索引坏时回空
 * （免得把整目录当实验品倒出来）。 */
function scanExperimental() {
    const root = path.join(dataDir(), 'pose', 'lib');
    if (!fs.existsSync(path.join(root, 'poses')))
        return [];
    let indexed = null;
    try {
        const idx = JSON.parse(fs.readFileSync(path.join(root, 'index.json'), 'utf8'));
        indexed = new Set((idx.entries ?? []).map((e) => String(e.path ?? '').replace(/\\/g, '/')));
    }
    catch {
        return [];
    }
    const out = [];
    const walk = (dir) => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
            const p = path.join(dir, ent.name);
            if (ent.isDirectory()) {
                walk(p);
                continue;
            }
            if (!ent.name.endsWith('.scene.json'))
                continue;
            const rel = path.relative(root, p).replace(/\\/g, '/');
            if (indexed.has(rel))
                continue;
            const id = ent.name.replace(/\.scene\.json$/, '');
            out.push({ id, label: id, path: rel, groups: [path.basename(path.dirname(p))] });
        }
    };
    walk(path.join(root, 'poses'));
    return out.sort((a, b) => a.id.localeCompare(b.id));
}
function deletePoseEntries(ids) {
    const clean = ids.filter((id) => id && !/[\\/]/.test(id) && !id.startsWith('.'));
    if (!clean.length)
        throw new DirectorError('director_bad_request', 'ids 为空或含非法字符');
    const want = new Set(clean);
    const removed = [];
    let files = 0;
    const roots = [path.join(extDir(), 'pose-lib'), path.join(dataDir(), 'pose', 'lib')];
    const counts = [0, 0];
    roots.forEach((root, ri) => {
        if (!fs.existsSync(root))
            return;
        const idxPath = path.join(root, 'index.json');
        if (fs.existsSync(idxPath)) {
            const idx = JSON.parse(fs.readFileSync(idxPath, 'utf8'));
            const entries = idx.entries ?? [];
            counts[ri] = entries.length;
            const doomed = entries.filter((e) => want.has(String(e.id)));
            for (const e of doomed) {
                for (const f of [e.path, ...Object.values(e.preview || {})]) {
                    const p = path.join(root, String(f).replace(/^\/+/, ''));
                    if (!p.startsWith(root + path.sep))
                        continue;
                    if (fs.existsSync(p)) {
                        fs.rmSync(p);
                        files++;
                    }
                }
            }
            idx.entries = entries.filter((e) => !want.has(String(e.id)));
            counts[ri] = idx.entries.length;
            if (doomed.length)
                fs.writeFileSync(idxPath, JSON.stringify(idx, null, 2));
            for (const e of doomed)
                removed.push(String(e.id));
        }
        const posesDir = path.join(root, 'poses');
        if (fs.existsSync(posesDir)) {
            for (const g of fs.readdirSync(posesDir, { withFileTypes: true })) {
                if (!g.isDirectory())
                    continue;
                for (const id of want) {
                    if (removed.includes(id))
                        continue;
                    const p = path.join(posesDir, g.name, `${id}.scene.json`);
                    if (fs.existsSync(p)) {
                        fs.rmSync(p);
                        files++;
                        removed.push(id);
                    }
                }
            }
        }
    });
    const manualPath = path.join(roots[1], 'quality-manual.json');
    if (fs.existsSync(manualPath)) {
        const manual = JSON.parse(fs.readFileSync(manualPath, 'utf8'));
        for (const id of removed)
            delete manual[id];
        fs.writeFileSync(manualPath, JSON.stringify(manual, null, 2));
    }
    return { removed, files, repoEntries: counts[0], dataEntries: counts[1] };
}
export default {
    apply(api) {
        bindEnv(api);
        api.log.info(`director extension applied (id=${api.id}, dir=${api.dir})`);
        // 模型伺服兜底：/director-models/* → 3d-pose-art 库 public/（舞台 assetBase 取素体/道具）。
        api.fallback((req, reply) => {
            const url = req.url || '';
            if (!url.startsWith(MODELS_PREFIX))
                return false;
            const rel = decodeURIComponent(url.slice(MODELS_PREFIX.length).split('?')[0]);
            try {
                const { body, type } = serveModel(rel);
                reply.type(type).send(body);
                return true;
            }
            catch (exc) {
                const msg = String(exc instanceof Error ? exc.message : exc);
                if (msg === 'models_unavailable') {
                    fail(reply, '素体模型库未安装（缺 node_modules），舞台回落程序化骨架', 503, 'director_models_unavailable');
                }
                else {
                    fail(reply, msg, 404, 'director_models_missing');
                }
                return true;
            }
        });
        // 姿势库伺服兜底：/pose-lib/* → <数据根>/pose/lib（合并后的只读姿势库）。
        // pose-ext 退役后由本扩展接上；数据根没同步时 503 给指引，姿势面板弹窗同口径。
        api.fallback((req, reply) => {
            const url = req.url || '';
            if (!url.startsWith(POSELIB_PREFIX))
                return false;
            const rel = decodeURIComponent(url.slice(POSELIB_PREFIX.length).split('?')[0]);
            try {
                const { body, type } = servePoseLib(rel);
                reply.type(type).send(body);
                return true;
            }
            catch (exc) {
                const msg = String(exc instanceof Error ? exc.message : exc);
                if (msg === 'poselib_unavailable') {
                    fail(reply, '姿势库未同步（跑同步脚本灌进数据根），姿势面板暂不可用', 503, 'director_poselib_unavailable');
                }
                else {
                    fail(reply, msg, 404, 'director_poselib_missing');
                }
                return true;
            }
        });
        // 姿势库手动质量标：GET 回全表（没标过回 {}）；POST {id, quality} ——
        // quality='stiff' 标低质，其它值清标。回更新后的全表。fs 直读写，自给自足。
        api.http.get(`${API}/pose/quality`, (_req, reply) => {
            respond(reply, () => readQualityManual());
        });
        api.http.post(`${API}/pose/quality`, (req, reply) => {
            const body = jsonBody(req);
            respond(reply, () => {
                const id = String(body.id ?? '').trim();
                if (!id)
                    throw new DirectorError('director_bad_request', 'id 不能为空');
                const map = readQualityManual();
                if (String(body.quality ?? '') === 'stiff')
                    map[id] = 'stiff';
                else
                    delete map[id];
                const file = qualityManualFile();
                fs.mkdirSync(path.dirname(file), { recursive: true });
                fs.writeFileSync(file, JSON.stringify(map, null, 2));
                return map;
            }, 201);
        });
        // 实验姿势（未进索引的遗留场景文件）：面板勾「实验库」才拉，开发期翻看用。
        api.http.get(`${API}/pose/experimental`, (_req, reply) => {
            respond(reply, () => ({ entries: scanExperimental() }));
        });
        // 管理页删除：{ids[]} 仓库 + 数据根同删（索引 + 场景 + 预览；未进索引的按实验库删文件）。
        api.http.post(`${API}/pose/delete`, (req, reply) => {
            const body = jsonBody(req);
            respond(reply, () => deletePoseEntries(Array.isArray(body.ids) ? body.ids.map((v) => String(v)) : []));
        });
        api.http.get(`${API}/status`, (_req, reply) => {
            sendJson(reply, statusPayload());
        });
        api.http.post(`${API}/export-screenshot`, (req, reply) => {
            try {
                const body = jsonBody(req);
                const res = exportScreenshot(String(body.data ?? ''), String(body.name ?? ''));
                sendJson(reply, { success: true, ...res }, 201);
            }
            catch (exc) {
                if (exc instanceof DirectorError) {
                    fail(reply, exc.message, exc.status, exc.code);
                    return;
                }
                throw exc;
            }
        });
        // 动画参考帧导出（anim-ref-loop）：页把 anim/frames 的逐帧 dataURL 整批交来，
        // 落 gallery/Director/<name>/frame_%04d.png（>9 均匀采样含首尾），回媒体坐标。
        api.http.post(`${API}/anim/export`, (req, reply) => {
            try {
                const body = jsonBody(req);
                const frames = (Array.isArray(body.frames) ? body.frames : []).map((f) => {
                    const row = (f ?? {});
                    return { time: Number(row.time), data: String(row.data ?? '') };
                });
                const res = exportAnimFrames(String(body.name ?? ''), Number(body.fps), Number(body.seconds), frames);
                sendJson(reply, { success: true, ...res }, 201);
            }
            catch (exc) {
                if (exc instanceof DirectorError) {
                    fail(reply, exc.message, exc.status, exc.code);
                    return;
                }
                throw exc;
            }
        });
        // 镜头存档：列表 / 存 / 读 / 删。读与删走 POST body —— 路由表不引 path 参数，
        // 与现有几条 POST 同形；错误形状统一 { success:false, code, error }。
        function respond(reply, fn, status = 200) {
            try {
                sendJson(reply, (fn() ?? {}), status);
            }
            catch (exc) {
                if (exc instanceof DirectorError) {
                    fail(reply, exc.message, exc.status, exc.code);
                    return;
                }
                throw exc;
            }
        }
        api.http.get(`${API}/shots`, (_req, reply) => {
            respond(reply, () => listShots());
        });
        // HDRI 库列表（<数据根>/director/hdri 的 symlink 目标）：导演台下拉用；目录不在回空表。
        api.http.get(`${API}/hdri`, (_req, reply) => {
            respond(reply, () => listHdri());
        });
        // HDRI 文件伺服：three.js 侧从这条 URL 载与 Blender 同一份 HDRI（一处选择、两边同光）。
        api.http.get(`${API}/hdri/file`, (req, reply) => {
            const name = String(req.query?.name ?? '');
            try {
                const buf = readHdri(name);
                reply.type(/\.exr$/i.test(name) ? 'image/x-exr' : 'application/octet-stream').send(buf);
            }
            catch (exc) {
                if (exc instanceof DirectorError) {
                    fail(reply, exc.message, exc.status, exc.code);
                    return;
                }
                throw exc;
            }
        });
        // 布景场景库（Blender 布景 → 导演台）：列表 / 文件伺服 / 上传落盘，消费方见 web/src/sets.ts。
        api.http.get(`${API}/scenes`, (_req, reply) => {
            respond(reply, () => listScenes(api.dir));
        });
        api.http.get(`${API}/scenes/file`, (req, reply) => {
            const name = String(req.query?.name ?? '');
            // .seats.json 侧车本地直读（director.js 的 scenePath 只认 .glb，旧缓存里也不认）
            if (name.toLowerCase().endsWith('.seats.json')) {
                const seats = readSidecar(api.dir, name, '.seats.json');
                if (seats == null) {
                    fail(reply, `没有这份侧车：${sceneSidecarDirs(api.dir).join(' | ')}`, 404, 'director_not_found');
                    return;
                }
                reply.header('Cache-Control', 'no-store').type('application/json').send(seats);
                return;
            }
            try {
                // no-store：布景 glb 会被重导（改景 / 改光），页面侧别拿旧缓存挡视线。
                reply.header('Cache-Control', 'no-store').type('model/gltf-binary').send(readScene(name, api.dir));
            }
            catch (exc) {
                if (exc instanceof DirectorError) {
                    fail(reply, exc.message, exc.status, exc.code);
                    return;
                }
                throw exc;
            }
        });
        api.http.post(`${API}/scenes/save`, (req, reply) => {
            const body = jsonBody(req);
            respond(reply, () => saveScene(String(body.name ?? ''), String(body.glb ?? '')), 201);
        });
        // 布景随场人物（cast）：读 / 存 <stem>.cast.json（多人 + 姿势 + 走位）。
        api.http.get(`${API}/scenes/cast`, (req, reply) => {
            const name = String(req.query?.name ?? '');
            const cast = readSidecar(api.dir, name, '.cast.json');
            if (cast == null) {
                reply.status(404).type('application/json').send({ success: false, code: 'director_not_found', error: '没存过人物' });
                return;
            }
            reply.status(200).type('application/json').send(cast);
        });
        api.http.post(`${API}/scenes/cast`, (req, reply) => {
            const body = jsonBody(req);
            respond(reply, () => ({ name: writeSidecar(api.dir, String(body.name ?? ''), '.cast.json', body.file) }), 201);
        });
        api.http.post(`${API}/shots/save`, (req, reply) => {
            const body = jsonBody(req);
            respond(reply, () => saveShot(String(body.label ?? ''), body.file, (body.meta ?? {})), 201);
        });
        api.http.post(`${API}/shots/load`, (req, reply) => {
            const body = jsonBody(req);
            respond(reply, () => readShot(String(body.id ?? '')));
        });
        api.http.post(`${API}/shots/delete`, (req, reply) => {
            const body = jsonBody(req);
            respond(reply, () => deleteShot(String(body.id ?? '')));
        });
        // Agent 命令桥（D3）：页轮询领命令（poll 即心跳，宿主凭它判页存活），结果 POST 回来；
        // 工具侧是 agent.ts 的 requestPage —— 页未打开 / 超时都显式拒，不静默等。
        api.http.get(`${API}/agent/poll`, (_req, reply) => {
            sendJson(reply, pollCommands());
        });
        api.http.post(`${API}/agent/result`, (req, reply) => {
            const body = jsonBody(req);
            const id = String(body.id ?? '');
            const ok = body.ok !== false;
            const matched = completeCommand(id, ok, body.data, ok ? undefined : String(body.error ?? ''));
            sendJson(reply, { success: true, matched });
        });
    },
};
