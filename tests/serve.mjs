#!/usr/bin/env node
/**
 * serve.mjs — harness 静态服务器：仓库根伺服 + /models/ 映射到 lib/public/models。
 * 素体 glb 走 GLTFLoader 的 XHR（拦不到 window.fetch 的 stub），只能靠服务器给真文件。
 * 跑法：node tests/serve.mjs   然后开 http://127.0.0.1:8899/tests/harness.html?scene=neon
 */
import http from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".glb": "model/gltf-binary",
  ".png": "image/png",
  ".hdr": "image/vnd.radiance",
};

http
  .createServer(async (req, res) => {
    const url = String(req.url ?? "/").split("?")[0];
    let rel = url;
    if (url.startsWith("/models/")) rel = "/lib/public" + url;
    else if (url.startsWith("/director-models/")) rel = "/lib/public" + url.slice("/director-models".length);
    const file = path.join(root, rel);
    try {
      const buf = await readFile(file);
      res.setHeader("content-type", TYPES[path.extname(file)] ?? "application/octet-stream");
      res.setHeader("cache-control", "no-store");
      res.end(buf);
    } catch {
      res.statusCode = 404;
      res.end("not found");
    }
  })
  .listen(8899, () => console.log("serve: http://127.0.0.1:8899"));