#!/usr/bin/env node
/**
 * ext-reload.mjs — 导演扩展换账：POST /studio/ext/reload {id}。
 *
 * studio 加载器的 reload = 收旧账、建新账、换表（?gen= 破 ESM 缓存）：
 * 改完 host/*.js / tools.js 跑这个立即生效，不用重启 studio。
 * ext_watch 只盯插件目录级的增 / 删 / 改名（非递归 fs.watch）；嵌套文件改动走这条。
 * STUDIO_HOST 可覆盖地址（默认 http://127.0.0.1:8765）；参数给 id，缺省 director，空串 = 全量重扫。
 */
const host = process.env.STUDIO_HOST || "http://127.0.0.1:8765";
const arg = process.argv[2];
const id = arg === undefined ? "director" : arg;
const res = await fetch(`${host}/studio/ext/reload`, {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(id ? { id } : {}),
});
const body = await res.json();
console.log(JSON.stringify(body));
if (!res.ok || body.success === false) process.exit(1);