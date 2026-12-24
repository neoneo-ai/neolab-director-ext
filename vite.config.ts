import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

// 单文件 ESM 页面模块：入口 web/src/page.ts → web/page.js + web/page.css。
// emptyOutDir 必须关：outDir 是 web/，源码（web/src/）住在同一棵树里，清空会删源码。
export default defineConfig({
  build: {
    outDir: "web",
    emptyOutDir: false,
    target: "chrome120",
    lib: {
      entry: fileURLToPath(new URL("web/src/page.ts", import.meta.url)),
      formats: ["es"],
      fileName: () => "page.js",
      cssFileName: "page",
    },
    cssCodeSplit: false,
  },
});
