/**
 * 部署根：public/ 产物（`/models/ybot.glb` 这类站点根相对路径）拼在哪个前缀下。
 *
 * 页面里写死的产物 URL 是站点根相对的。vite 的 `base: './'` 只改写构建期的 chunk 引用，
 * 改写不到这些运行期字符串：站点根部署（GitHub Pages / `npm run dev`）下它们正好对；
 * 一旦被装进一个前缀底下（Neo Studio 把产物挂在 `/pose-dist/`），`/models/...` 就打到了
 * 站点根 —— 素体与 GLB 道具整批 404，页面只剩程序化骨架。产物 URL 一律由本页所在目录拼：
 * 站点根算出 `/`（与旧行为逐字一致），前缀部署算出 `/pose-dist/`。
 *
 * 纯逻辑：href 由调用方给，Node（脚本与单测）没有 location 时按站点根算。
 */

/** 页面地址 → 部署根（末尾恒带 `/`） */
export function deployBase(href) {
  const path = href ? new URL('.', href).pathname : '/';
  return path.endsWith('/') ? path : `${path.slice(0, path.lastIndexOf('/') + 1)}`;
}

/** 本页运行处的部署根 */
export const DEPLOY_BASE = deployBase(typeof location === 'undefined' ? '' : location.href);

/* 资源基（部署根）可被消费方覆盖：iframe-free 扩展的 location.href 是宿主页面，
   DEPLOY_BASE 指不到扩展自带资源；createStage(opts.assetBase) 经此注入（如宿主伺服的模型前缀）。
   默认仍是 DEPLOY_BASE —— 站点根部署 / 前缀部署（单机、pose-ext iframe）逐字不变。 */
let _assetBase = DEPLOY_BASE;
/** 覆盖资源基（末尾恒补 `/`）；传空回落 DEPLOY_BASE。 */
export function setAssetBase(base) {
  const b = String(base ?? '').trim();
  if (!b) {
    _assetBase = DEPLOY_BASE;
    return;
  }
  _assetBase = b.endsWith('/') ? b : `${b}/`;
}
export function getAssetBase() {
  return _assetBase;
}

/**
 * 站点根相对路径 → 资源基相对 URL。
 * 站点根部署逐字不变（`/models/x.glb` 还是它自己）；非 `/` 开头的（相对路径、绝对 URL）原样交回。
 * base 缺省取当前资源基（可被 setAssetBase 覆盖）。
 */
export function assetUrl(path, base = _assetBase) {
  const p = String(path ?? '');
  if (!p.startsWith('/')) return p;
  return `${base}${p.slice(1)}`;
}
