// Worker 环境绑定定义；环境变量清单见 docs/CONFIGURATION.md
export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  // 站点
  SITE_NAME?: string;
  SITE_URL?: string;
  // OIDC（部署级配置，敏感项走 Worker Secrets）
  OIDC_ISSUER?: string;
  OIDC_JWKS_URI?: string;
  OIDC_CLIENT_ID?: string;
  OIDC_CLIENT_SECRET?: string;
  OIDC_AUDIENCE?: string;
  OIDC_RESOURCE?: string;
  OIDC_SCOPES?: string;
  OIDC_ROLES_CLAIM?: string;
  OIDC_SCOPE_ROLES?: string;
  OIDC_ADMIN_ROLES?: string;
  OIDC_ALLOWED_ALGORITHMS?: string;
  OIDC_CLOCK_TOLERANCE?: string;
  // 会话
  SESSION_TTL?: string;
  SESSION_SECRET?: string;
  // S3 凭据加密（阶段 3）
  ENCRYPTION_KEY?: string;
  S3_ALLOWED_HOSTS?: string;
  // 内部下载缓存 TTL（秒，阶段 5）
  CACHE_TTL?: string;
  // 可选的 S3 下载失败诊断日志
  DEBUG_MODE?: string | boolean;
  [key: string]: unknown;
}

// 通过身份与权限校验后的用户上下文（由 auth 中间件注入）
export interface AuthUser {
  /** 用户唯一身份：issuer|subject */
  subPair: string;
  kind: "user" | "client";
  /** 令牌签发应用（JWT client_id claim）；跨 appid 校验依据 */
  clientId?: string;
  /** 从可信令牌解析出的角色 */
  roles: string[];
  /** 是否管理员（OIDC_ADMIN_ROLES 匹配） */
  isAdmin: boolean;
}

export type AppEnv = { Bindings: Env; Variables: { user: AuthUser } };
