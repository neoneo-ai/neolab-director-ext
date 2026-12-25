import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

/* stage 独立打包：库入口 lib/stage.js → web/stage.js，three 与全库内联（零裸 import）。
   画布姿势节点（canvas/nodes.js 纯 JS 免构建）在浏览器运行时动态 import 这份包拿 createStage ——
   裸模块说明符（three）浏览器解析不了，必须给它一份已打包的 ESM。导演台页仍走 vite.config.ts
   （page.ts → page.js，同一份库源码，两条产物各自内联，互不共享实例）。 */
export default defineConfig({
  build: {
    outDir: "web",
    emptyOutDir: false,
    target: "chrome120",
    lib: {
      entry: fileURLToPath(new URL("lib/stage.js", import.meta.url)),
      formats: ["es"],
      fileName: () => "stage.js",
    },
    cssCodeSplit: false,
  },
});