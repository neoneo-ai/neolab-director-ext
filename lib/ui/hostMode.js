/**
 * 宿主模式 —— 本页被 Neo Studio 装进 iframe、控件由宿主自建时，页面只留画布。
 *
 * demo 工具栏（六行）、rigData 面板、右侧各 aside 面板、hint 是「单机全集 demo」的控件。
 * Neo Studio 的「3D 姿势」页有自己的原生面板：两块面板同时出现 = 两份控件抢同一块画布，
 * 右侧那 391px 面板还是 100vw 定位（right 锚在 iframe 自己的视口），会盖住宿主面板。
 * 开关唯一来源是宿主的 caps.hostUi（pose:theme 下发，见 src/neoBridge.js）；
 * 单机部署 parent === window，桥不存在，本模块不跑 —— demo 页面行为逐字不变。
 * 真正干活的是 styles/main.css 里的 html[data-host-ui] 规则，这里只落属性。
 */

/** <html> 上的宿主模式标记 */
export const HOST_UI_ATTR = 'data-host-ui';

/**
 * 落 / 撤宿主模式标记。
 * @param {Document} doc 页面文档
 * @param {boolean} on 宿主是否自建控件
 */
export function applyHostUi(doc, on) {
  if (!doc?.documentElement) return false;
  if (on) doc.documentElement.setAttribute(HOST_UI_ATTR, '1');
  else doc.documentElement.removeAttribute(HOST_UI_ATTR);
  return !!on;
}
