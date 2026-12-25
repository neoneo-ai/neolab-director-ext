import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

/* 库已内联进本仓库 lib/（不再是 git 依赖 / 兄弟仓库）。把包名指到 lib/stage.js，
   消费方照旧写 import … from "3d-pose-art" 不变；库内部 import three 从本仓库
   node_modules 解析，全链仍是单份 three。改库即改本仓库 lib/，改完 npm run build 生效。 */
const LIB_STAGE = fileURLToPath(new URL("./lib/stage.js", import.meta.url));
const libAlias: Record<string, string> = { "3d-pose-art": LIB_STAGE };

// 单文件 ESM 页面模块：入口 web/src/page.ts → web/page.js + web/page.css。
// emptyOutDir 必须关：outDir 是 web/，源码（web/src/）住在同一棵树里，清空会删源码。
export default defineConfig({
  resolve: { alias: libAlias },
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