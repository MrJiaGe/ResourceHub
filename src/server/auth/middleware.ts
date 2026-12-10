// 统一解析 Bearer 和浏览器会话，管理角色从服务端已验证的用户身份派生。
import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { ConfigError, getAuthConfig, type AuthConfig } from "./config";
import { deriveKey } from "./crypto";
import { getTokenVerifier, TokenVerifyError, type VerifiedIdentity } from "./jwt";
import { getIdpContext, refreshTokens, type IdpContext } from "./oidc";
import { getSession, updateSessionTokens } from "./session";
import { isAdmin } from "./roles";
import type { ExternalApiAccess } from "../resources/types";
import type { AppEnv, AuthUser, Env } from "../types";

export const SESSION_COOKIE = "rh_session";

interface AuthContext {
  cfg: AuthConfig;
  idp: IdpContext;
  verify: (token: string, audience?: string | string[]) => Promise<VerifiedIdentity>;
}

async function resolveAuthContext(env: Env): Promise<AuthContext> {
  const cfg = getAuthConfig(env);
  const idp = await getIdpContext(cfg);
  const verifier = getTokenVerifier(idp.jwksUri);
  return { cfg, idp, verify: (token, audience) => verifier(token, cfg, audience) };
}

export function readBearerToken(request: Request): string | null {
  const header = request.headers.get("Authorization");
  return header?.match(/^Bearer +([^\s,]+)$/i)?.[1] ?? null;
}

function authenticatedIdentity(identity: VerifiedIdentity, cfg: AuthConfig): AuthUser {
  // verifyAccessToken 已强制 client_id 为非空字符串（requiredClaims 校验）
  const clientId = typeof identity.payload.client_id === "string" ? identity.payload.client_id : undefined;
  return {
    subPair: identity.subPair,
    kind: identity.kind,
    clientId,
    roles: identity.roles,
    isAdmin: identity.kind === "user" && isAdmin(identity.roles, cfg.adminRoles),
  };
}

function assertSessionIdentity(identity: VerifiedIdentity, subPair: string, clientId: string): void {
  if (identity.kind !== "user" || identity.subPair !== subPair || identity.payload.client_id !== clientId) {
    throw new TokenVerifyError("令牌主体与会话不匹配");
  }
}

async function sessionAuthUser(env: Env, ctx: AuthContext, sessionId: string): Promise<AuthUser | null> {
  const key = await deriveKey(env.SESSION_SECRET!, "session");
  const record = await getSession(env.DB, key, sessionId);
  if (!record) return null;

  let identity: VerifiedIdentity;
  try {
    identity = await ctx.verify(record.tokens.accessToken);
  } catch (error) {
    if (!(error instanceof TokenVerifyError) || error.code !== "JWT_EXPIRED" || !record.tokens.refreshToken) throw error;
    const refreshed = await refreshTokens(ctx.idp, record.tokens.refreshToken);
    identity = await ctx.verify(refreshed.accessToken);
    assertSessionIdentity(identity, record.subPair, ctx.cfg.clientId);
    await updateSessionTokens(env.DB, key, record.id, {
      accessToken: refreshed.accessToken,
      refreshToken: refreshed.refreshToken ?? record.tokens.refreshToken,
    });
  }
  assertSessionIdentity(identity, record.subPair, ctx.cfg.clientId);
  return authenticatedIdentity(identity, ctx.cfg);
}

function getSessionId(request: Request): string | undefined {
  const value = request.headers.get("Cookie")?.split(";")
    .map((entry) => entry.trim()).find((entry) => entry.startsWith(`${SESSION_COOKIE}=`))
    ?.slice(SESSION_COOKIE.length + 1);
  return value && /^[\w-]{43}$/.test(value) ? value : undefined;
}

/** Authorization 一旦出现就只走 Bearer，不回落到 Cookie。 */
export async function authenticateRequest(env: Env, request: Request): Promise<AuthUser | null> {
  const hasAuthorization = request.headers.has("Authorization");
  const token = readBearerToken(request);
  const sessionId = hasAuthorization ? undefined : getSessionId(request);
  if (!token && !sessionId) return null;
  const ctx = await resolveAuthContext(env);
  try {
    if (token) return authenticatedIdentity(await ctx.verify(token), ctx.cfg);
    return await sessionAuthUser(env, ctx, sessionId!);
  } catch (error) {
    if (!(error instanceof TokenVerifyError)) throw error;
    console.warn("auth token rejected", error.code);
    return null;
  }
}

/** 只在取下载地址和传输文件时使用。应用 API 令牌不生成 RH 用户或管理员身份。 */
export async function authenticateDownloadBearer(env: Env, token: string, rule: ExternalApiAccess) {
  const { cfg, verify } = await resolveAuthContext(env);
  try {
    const identity = await verify(token, [cfg.audience, rule.audience]);
    const { aud, client_id, scope } = identity.payload;
    const audiences = Array.isArray(aud) ? aud : [aud];
    if (audiences.includes(cfg.audience)) {
      return { kind: "local", user: authenticatedIdentity(identity, cfg) } as const;
    }
    const allowed = audiences.length === 1 && audiences[0] === rule.audience &&
      identity.kind === "user" && client_id === rule.clientId &&
      typeof scope === "string" && scope.split(" ").includes(rule.scope);
    return { kind: "external", allowed } as const;
  } catch (error) {
    if (!(error instanceof TokenVerifyError)) throw error;
    console.warn("auth token rejected", error.code);
    return null;
  }
}

export function serviceErrorResponse(c: Context<AppEnv>, error: unknown): Response {
  if (error instanceof ConfigError) {
    return c.json({ error: { code: "config_error", message: error.message } }, 503);
  }
  console.error("auth service error", error);
  return c.json({ error: { code: "service_unavailable", message: "认证服务暂时不可用" } }, 503);
}

export function unauthenticated(c: Context<AppEnv>, bearer: boolean): Response {
  if (bearer) c.header("WWW-Authenticate", "Bearer");
  return c.json({ error: { code: "unauthenticated", message: "认证无效或已过期" } }, 401);
}

function requireIdentity(mode: "session" | "either"): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const useBearer = mode === "either" && c.req.raw.headers.has("Authorization");
    const credential = useBearer ? readBearerToken(c.req.raw) : getCookie(c, SESSION_COOKIE);
    if (!credential) return unauthenticated(c, useBearer);
    let user: AuthUser | null;
    try {
      const ctx = await resolveAuthContext(c.env);
      user = useBearer ? authenticatedIdentity(await ctx.verify(credential), ctx.cfg)
        : await sessionAuthUser(c.env, ctx, credential);
    } catch (error) {
      if (error instanceof TokenVerifyError) {
        console.warn("auth token rejected", error.code);
        return unauthenticated(c, useBearer);
      }
      return serviceErrorResponse(c, error);
    }
    if (!user) return unauthenticated(c, useBearer);
    c.set("user", user);
    await next();
  };
}

export function requireSession(): MiddlewareHandler<AppEnv> {
  return requireIdentity("session");
}

export function requireAnyAuth(): MiddlewareHandler<AppEnv> {
  return requireIdentity("either");
}

export function requireAdmin(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get("user");
    if (user?.kind !== "user" || !user.isAdmin) {
      return c.json({ error: { code: "forbidden", message: "需要管理员用户身份" } }, 403);
    }
    await next();
  };
}
