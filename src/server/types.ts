// Worker 环境绑定定义；环境变量清单见 docs/CONFIGURATION.md
export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  [key: string]: unknown;
}
