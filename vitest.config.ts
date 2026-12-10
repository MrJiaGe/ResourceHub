import { defineConfig } from "vitest/config";
import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";

export default defineConfig({
  test: { include: ["src/**/*.test.ts"] },
  plugins: [
    cloudflareTest({
      wrangler: { configPath: "./wrangler.jsonc" },
      miniflare: {
        bindings: {
          TEST_MIGRATIONS: await readD1Migrations("./migrations"),
          SITE_URL: "https://example.com",
          // 测试绑定优先级高于 .dev.vars；固定为空使测试环境始终处于
          // “OIDC 未配置”状态，避免本地真实联调配置（.dev.vars）泄漏
          // 破坏 fail closed 场景测试（/login 503、登出本地重定向）
          OIDC_ISSUER: "",
          // ctx.exports 的命名入口与联合测试使用同一套隔离凭据。
          ENCRYPTION_KEY: "test-storage-key",
        },
      },
    }),
  ],
});
