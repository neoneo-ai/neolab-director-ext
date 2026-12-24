/**
 * ext.ts — __NEO_EXT__ 注入面的唯一出口：各模块从这里拿 el/toast/t/tf/icons/弹窗/onPageLeave/engine，
 * 不直接碰 window。类型（LibraryModal 等）是 ext-api.d.ts 的全局声明，不用 import。
 */

export const EXT = window.__NEO_EXT__;
export const { el, toast, t, tf, icon, setIconLabel, createLibraryModal, onPageLeave } = EXT;
export const engine = EXT.engine;
