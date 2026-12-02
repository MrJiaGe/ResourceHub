import { defineConfig } from "vitest/config";
import { cloudflareTest } from "@cloudflare/vitest-plugin";

// 测试在 Workers 运行时（workerd/miniflare）内执行，绑定由 wrangler.jsonc 提供
export default defineConfig({
  test: {
    include: ["src/**/*.test.ts"],
  },
  plugins: [
    cloudflareTest({
      wrangler: {
        configPath: "./wrangler.jsonc",
      },
    }),
  ],
});
