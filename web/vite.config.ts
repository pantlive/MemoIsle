/// <reference types="vitest/config" />
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 读取启动命令注入的代理地址，端口由 DevDeck 配置控制。
const apiProxy = (
  globalThis as { process?: { env?: Record<string, string | undefined> } }
).process?.env?.MEMOISLE_API_PROXY || "http://127.0.0.1:8000";

export default defineConfig({
  plugins: [react()],
  test: {
    // 测试固定中文界面，见 src/__tests__/setup.ts。
    setupFiles: ["src/__tests__/setup.ts"],
  },
  build: {
    rollupOptions: {
      output: {
        // 把 React 运行时单独拆成 vendor 块：它几乎不变，单独缓存后
        // 业务代码更新时用户不必重新下载这一大块。
        manualChunks(id: string) {
          if (id.includes("node_modules/react-dom/")) {
            return "vendor-react";
          }
          if (id.includes("node_modules/react/") || id.includes("node_modules/scheduler/")) {
            return "vendor-react";
          }
          return undefined;
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: apiProxy,
        changeOrigin: true,
        // 聚类生成最多两次模型请求，合计可能接近 180+80 秒。
        timeout: 400_000,
        proxyTimeout: 400_000,
      },
    },
  },
});
