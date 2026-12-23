/** @author ahui 固定本地开发端口，避免 Tauri 加载其他服务。 */
/// <reference types="vitest/config" />
import { defineConfig, loadEnv } from "vite";
import react from "@vitejs/plugin-react";
const env = loadEnv("production", ".", [
  "AGENT_TIPS_BUILD_ROOT",
  "AGENT_TIPS_RENDERER_DIST",
]);
const buildRoot = env.AGENT_TIPS_BUILD_ROOT;
const rendererDist = env.AGENT_TIPS_RENDERER_DIST;
export default defineConfig({
  plugins: [react()],
  // Windows 打包与回归共用构建盘，开发时沿用 Vite 默认目录。
  cacheDir: buildRoot ? buildRoot + "/vite-cache" : undefined,
  // Vitest 默认将 CSS 置空。只处理布局测试显式导入的内联样式，以复用 Vite 的 PostCSS 级联。
  test: { css: { include: [/\.css\?inline\b/] } },
  // 桌面 WebView 将共用的 UI 运行时与可编辑提示词数据分包，减少修改模板后的重复打包。
  build: {
    outDir: rendererDist || "dist",
    // 构建盘上的隔离目录不在仓库根目录内，显式清空以免候选程序带入旧哈希资源。
    emptyOutDir: Boolean(rendererDist),
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/") && id.includes("@radix-ui/"))
            return "radix";
          // 目录校验与导入导出共用结构验证库，单独复用产物，避免业务改动重打同一套校验代码。
          if (id.includes("/node_modules/zod/")) return "validation";
          // 拖拽排序在工作台、侧栏和多个管理列表共用，独立于业务界面更新。
          if (id.includes("/node_modules/@dnd-kit/")) return "sorting";
          if (id.includes("/src/data/")) return "catalog";
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    // Windows 可能独占已启动的 EXE。隔离验收与发布目录都不参与热更新，避免监听器因文件占用退出。
    watch: { ignored: ["**/src-tauri/**", "**/release/**", "**/.build/**"] },
  },
});
