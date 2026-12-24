/**
 * models.ts — 素体模型伺服：解析 3d-pose-art 库的 public/ 目录（素体/道具在那），
 * 在 /director-models/ 前缀下伺服，供舞台 createStage(opts.assetBase) 取数。
 *
 * 库的 assetUrl 默认用 DEPLOY_BASE（部署根）；iframe-free 扩展的 location.href 是宿主页面，
 * 部署根指不到扩展自带资源——createStage(opts.assetBase) 把资源基覆盖成这个前缀。
 * assetUrl('/models/x.glb') → '<prefix>models/x.glb'，宿主把 public/ 伺服在该前缀下即对上。
 *
 * node_modules 未装（扩展被拷进安装目录、依赖没跟过去）时解析失败 → 返回 null，
 * 路由优雅 503，舞台回落程序化骨架（不崩）。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
/** 伺服前缀：createStage(opts.assetBase) 用它（末尾恒带 `/`）。 */
export const MODELS_PREFIX = '/director-models/';
/** 解析库的 public/ 目录；解析不到或缺件返回 null。 */
export function modelsRoot() {
    try {
        const entry = require.resolve('3d-pose-art'); // exports "." → src/stage.js
        const pkgRoot = path.resolve(path.dirname(entry), '..');
        const pub = path.join(pkgRoot, 'public');
        return fs.existsSync(pub) ? pub : null;
    }
    catch {
        return null;
    }
}
const TYPES = {
    '.glb': 'model/gltf-binary',
    '.gltf': 'model/gltf+json',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.hdr': 'image/vnd.radiance',
    '.exr': 'image/x-exr',
};
/** 伺服 public/ 下单个文件（越界与缺件显式错误，不回空白）。 */
export function serveModel(rel) {
    const root = modelsRoot();
    if (!root)
        throw new Error('models_unavailable');
    const target = path.resolve(path.join(root, rel));
    if (!target.startsWith(root + path.sep))
        throw new Error('path_forbidden');
    if (!fs.existsSync(target) || !fs.statSync(target).isFile())
        throw new Error('not_found');
    const type = TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream';
    return { body: fs.readFileSync(target), type };
}
