// 认证相关配置解析与校验；环境变量清单见 docs/CONFIGURATION.md
import type { Env } from "../types";

export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConfigError";
  }
}

export interface AuthConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  audience: string;
  resource: string;
  scopes: string;
  rolesClaim: string;
  scopeRoles: string[];
  adminRoles: string[];
  allowedAlgorithms: string[];
  clockTolerance: number;
  sessionTtl: number;
  siteUrl: string;
}

function splitList(value: string | undefined): string[] {
  return (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

function toInt(value: string | undefined, fallback: number): number {
  const n = Number.parseInt(value ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** SITE_URL 使用站点的唯一公开 Origin，开发环境允许本机 HTTP。 */
export function getSiteOrigin(value?: string): string {
  const url = URL.parse(value?.trim() ?? "");
  const localHttp = url?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (!url || (url.protocol !== "https:" && !localHttp) || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new ConfigError("SITE_URL 必须是站点的绝对 Origin");
  }
  return url.origin;
}

/** 校验部署者为 Bearer JWT 指定的 JWKS 地址。空值继续使用 Discovery。 */
export function getBearerJwksUri(value?: string): string | undefined {
  const uri = value?.trim();
  if (!uri) return undefined;
  const url = URL.parse(uri);
  if (!url || !/^https:\/\//i.test(uri) || url.username || url.password || uri.includes("#")) {
    throw new ConfigError("OIDC_JWKS_URI 必须是无凭据和片段的绝对 HTTPS 地址");
  }
  return url.href;
}

/**
 * 解析并校验 OIDC 与会话配置。
 * 缺少必需变量时抛出 ConfigError（明确指出缺失字段），调用方必须按 503 拒绝服务（fail closed）。
 */
export function getAuthConfig(env: Env): AuthConfig {
  const required: Array<[string, string | undefined]> = [
    ["SITE_URL", env.SITE_URL],
    ["OIDC_ISSUER", env.OIDC_ISSUER],
    ["OIDC_CLIENT_ID", env.OIDC_CLIENT_ID],
    ["OIDC_CLIENT_SECRET", env.OIDC_CLIENT_SECRET],
    ["OIDC_AUDIENCE", env.OIDC_AUDIENCE],
    ["OIDC_ADMIN_ROLES", env.OIDC_ADMIN_ROLES],
    ["SESSION_SECRET", env.SESSION_SECRET],
  ];
  const missing = required.filter(([, v]) => !v).map(([k]) => k);
  if (missing.length > 0) {
    throw new ConfigError(`认证配置缺失: ${missing.join(", ")}`);
  }

  const issuer = env.OIDC_ISSUER!.trim();
  const issuerUrl = URL.parse(issuer);
  if (issuerUrl?.protocol !== "https:" || issuerUrl.username || issuerUrl.password || issuerUrl.search || issuerUrl.hash) {
    throw new ConfigError("OIDC_ISSUER 必须是 https 地址");
  }

  if (env.OIDC_AUDIENCE === env.OIDC_CLIENT_ID) {
    throw new ConfigError("OIDC_AUDIENCE 必须是独立的 API Resource 标识");
  }

  const adminRoles = splitList(env.OIDC_ADMIN_ROLES);
  if (adminRoles.length === 0) {
    throw new ConfigError("OIDC_ADMIN_ROLES 至少需要一个角色");
  }

  const allowedAlgorithms = splitList(env.OIDC_ALLOWED_ALGORITHMS);
  const forbidden = allowedAlgorithms.filter((a) => /^(none|HS)/i.test(a));
  if (forbidden.length > 0) {
    throw new ConfigError(`OIDC_ALLOWED_ALGORITHMS 禁止包含 ${forbidden.join(", ")}`);
  }

  return {
    issuer,
    clientId: env.OIDC_CLIENT_ID!,
    clientSecret: env.OIDC_CLIENT_SECRET!,
    audience: env.OIDC_AUDIENCE!,
    resource: env.OIDC_RESOURCE?.trim() || env.OIDC_AUDIENCE!,
    scopes: env.OIDC_SCOPES?.trim() || "openid profile roles",
    rolesClaim: env.OIDC_ROLES_CLAIM?.trim() || "roles",
    scopeRoles: splitList(env.OIDC_SCOPE_ROLES),
    adminRoles,
    allowedAlgorithms: allowedAlgorithms.length > 0 ? allowedAlgorithms : ["RS256", "ES256", "ES384"],
    clockTolerance: toInt(env.OIDC_CLOCK_TOLERANCE, 60),
    sessionTtl: toInt(env.SESSION_TTL, 86400),
    siteUrl: getSiteOrigin(env.SITE_URL),
  };
}
