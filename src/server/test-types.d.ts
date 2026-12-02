// 为测试提供 cloudflare:test 模块类型（@cloudflare/vitest-plugin）
/// <reference types="@cloudflare/vitest-plugin/types" />


declare namespace Cloudflare {
  interface Env { TEST_MIGRATIONS: import("cloudflare:test").D1Migration[] }
}
