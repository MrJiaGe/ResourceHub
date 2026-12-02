import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// 前端构建输出到 dist/client，由 wrangler assets 提供
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
  },
});
