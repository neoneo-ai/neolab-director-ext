import { defineConfig } from "vite";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

/* 开发期直连库源码：兄弟仓库 3d-pose-art 在，就把包指到它的 src/stage.js ——
   改库之后各扩展 npm run build 即生效，不用发版 / push / npm install 那一串。
   仓库不在（CI / 别的机器）回落 node_modules 里的版本化依赖，构建口径不变。
   只有库自己 import three（两个扩展都不直接引 three），指过去仍是单份 three，
   不会出现双实例。发版时照常打 tag；本仓库在与否决定用哪份源码。 */
const LIB_STAGE = fileURLToPath(new URL("../3d-pose-art/src/stage.js", import.meta.url));
const libAlias: Record<string, string> = existsSync(LIB_STAGE) ? { "3d-pose-art": LIB_STAGE } : {};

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