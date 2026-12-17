/** @author ahui 固定本地开发端口，避免 Tauri 加载其他服务。 */
/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
export default defineConfig({
  plugins: [react()],
  // Vitest 默认将 CSS 置空。只处理布局测试显式导入的内联样式，以复用 Vite 的 PostCSS 级联。
  test: { css: { include: [/\.css\?inline\b/] } },
  // 桌面 WebView 将共用的 UI 运行时与可编辑提示词数据分包，减少修改模板后的重复打包。
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/") && id.includes("@radix-ui/"))
            return "radix";
          if (id.includes("/src/data/")) return "catalog";
        },
      },
    },
  },
  server: {
    port: 1420,
    strictPort: true,
    // Windows 在复制或启动可执行文件时可能独占文件句柄，发布目录不参与热更新。
    watch: { ignored: ["**/src-tauri/**", "**/release/**"] },
  },
});
