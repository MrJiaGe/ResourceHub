// 认证中间件：浏览器会话（requireSession）、Bearer 令牌（requireBearer）、管理员（requireAdmin）
// 任何配置、D1、JWKS、解密异常均按拒绝处理，禁止放行（fail closed）
import type { Context, MiddlewareHandler } from "hono";
import { getCookie } from "hono/cookie";
import { ConfigError, getAuthConfig, type AuthConfig } from "./config";
import { deriveKey } from "./crypto";
import { createTokenVerifier, TokenVerifyError, type VerifiedIdentity } from "./jwt";
import { getIdpContext, refreshTokens, type IdpContext } from "./oidc";
import { destroySession, getSession, updateSessionTokens } from "./session";
import { isAdmin } from "./roles";
import type { AppEnv, AuthUser, Env } from "../types";

export const SESSION_COOKIE = "rh_session";

interface AuthContext {
  cfg: AuthConfig;
  idp: IdpContext;
  verify: (token: string) => Promise<VerifiedIdentity>;
}

async function resolveAuthContext(env: Env): Promise<AuthContext> {
  const cfg = getAuthConfig(env);
  const idp = await getIdpContext(cfg);
  const verifyToken = createTokenVerifier(idp.jwksUri);
  return { cfg, idp, verify: (token) => verifyToken(token, cfg) };
}

/** 配置缺失 → 503（部署错误，需部署者修复）；其他异常 → 503 且不泄露内部细节 */
function serviceErrorResponse(c: Context<AppEnv>, e: unknown): Response {
  if (e instanceof ConfigError) {
    return c.json({ error: { code: "config_error", message: e.message } }, 503);
  }
  console.error("auth service error:", e);
  return c.json({ error: { code: "service_unavailable", message: "认证服务暂时不可用" } }, 503);
}

function unauthenticated(c: Context<AppEnv>): Response {
  return c.json({ error: { code: "unauthenticated", message: "未登录或登录已过期" } }, 401);
}

/** 从 Cookie 请求头解析指定 cookie 值（不依赖 Hono Context） */
function getCookieValue(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const trimmed = part.trim();
    const eq = trimmed.indexOf("=");
    if (eq <= 0) continue;
    if (trimmed.slice(0, eq) === name) {
      return trimmed.slice(eq + 1);
    }
  }
  return null;
}

/** 由会话 ID 解析用户（含令牌过期时的一次性刷新）；失败一律 null */
async function sessionAuthUser(env: Env, ctx: AuthContext, sessionId: string): Promise<AuthUser | null> {
  const key = await deriveKey(env.SESSION_SECRET!, "session");
  const record = await getSession(env.DB, key, sessionId);
  if (!record) return null;

  let identity: VerifiedIdentity;
  try {
    identity = await ctx.verify(record.tokens.accessToken);
  } catch (e) {
    // 仅当令牌确因过期失效时尝试刷新一次；刷新失败或仍无效一律拒绝
    if (e instanceof TokenVerifyError && e.code === "JWT_EXPIRED" && record.tokens.refreshToken) {
      const refreshed = await refreshTokens(ctx.idp, record.tokens.refreshToken);
      identity = await ctx.verify(refreshed.accessToken);
      await updateSessionTokens(env.DB, key, record.id, {
        accessToken: refreshed.accessToken,
        refreshToken: refreshed.refreshToken ?? record.tokens.refreshToken,
      });
    } else {
      throw e;
    }
  }
  return {
    subPair: identity.subPair,
    roles: identity.roles,
    isAdmin: isAdmin(identity.roles, ctx.cfg.adminRoles),
  };
}

/**
 * 请求级身份解析（供下载引擎/公开接口复用，不依赖 Hono Context）：
 * Bearer 头优先（程序化客户端），否则会话 Cookie（浏览器）。
 * 身份无效返回 null；配置/服务异常向上抛出由调用方按 503 处理（fail closed）。
 */
export async function authenticateRequest(env: Env, request: Request): Promise<AuthUser | null> {
  const ctx = await resolveAuthContext(env);
  const authz = request.headers.get("Authorization");
  if (authz?.startsWith("Bearer ")) {
    const token = authz.slice(7).trim();
    if (!token) return null;
    try {
      const identity = await ctx.verify(token);
      return {
        subPair: identity.subPair,
        roles: identity.roles,
        isAdmin: isAdmin(identity.roles, ctx.cfg.adminRoles),
      };
    } catch {
      return null;
    }
  }
  const sessionId = getCookieValue(request.headers.get("Cookie"), SESSION_COOKIE);
  if (!sessionId) return null;
  try {
    return await sessionAuthUser(env, ctx, sessionId);
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    console.error("session auth error:", e);
    return null;
  }
}

/** 浏览器会话认证：Cookie → D1 会话 → 解密 Access Token → 验签 → 角色；过期时尝试刷新一次 */
export function requireSession(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    let ctx: AuthContext;
    try {
      ctx = await resolveAuthContext(c.env);
    } catch (e) {
      return serviceErrorResponse(c, e);
    }

    const sessionId = getCookie(c, SESSION_COOKIE);
    if (!sessionId) return unauthenticated(c);

    let user: AuthUser;
    try {
      user = (await sessionAuthUser(c.env, ctx, sessionId)) ?? (() => {
        throw new Error("session not found");
      })();
    } catch (e) {
      if (e instanceof ConfigError) return serviceErrorResponse(c, e);
      console.error("session auth error:", e);
      return unauthenticated(c);
    }

    c.set("user", user);
    await next();
  };
}

/** 程序化 API 认证：Authorization: Bearer <JWT>，边缘验签，不走会话 */
export function requireBearer(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    let ctx: AuthContext;
    try {
      ctx = await resolveAuthContext(c.env);
    } catch (e) {
      return serviceErrorResponse(c, e);
    }

    const header = c.req.header("Authorization");
    if (!header?.startsWith("Bearer ")) return unauthenticated(c);
    const token = header.slice(7).trim();
    if (!token) return unauthenticated(c);

    let user: AuthUser;
    try {
      const identity = await ctx.verify(token);
      user = {
        subPair: identity.subPair,
        roles: identity.roles,
        isAdmin: isAdmin(identity.roles, ctx.cfg.adminRoles),
      };
    } catch (e) {
      if (e instanceof ConfigError) return serviceErrorResponse(c, e);
      console.error("bearer auth error:", e);
      return unauthenticated(c);
    }

    c.set("user", user);
    await next();
  };
}

/** 管理接口守卫：必须先经 requireSession/requireBearer 注入用户，再校验管理员角色 */
export function requireAdmin(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get("user");
    if (!user?.isAdmin) {
      return c.json({ error: { code: "forbidden", message: "需要管理员角色" } }, 403);
    }
    await next();
  };
}

/**
 * 复合认证：携带 Bearer 头走程序化验签，否则走浏览器会话。
 * 之后仍需 requireAdmin 独立校验管理员角色（前端隐藏入口不是安全机制）。
 */
export function requireAnyAuth(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const header = c.req.header("Authorization");
    if (header?.startsWith("Bearer ")) {
      return requireBearer()(c, next);
    }
    return requireSession()(c, next);
  };
}

/** 登出时清理会话记录；会话 Cookie 缺失或会话无效不视为错误 */
export async function destroySessionIfExists(env: Env, sessionId: string | undefined): Promise<void> {
  if (!sessionId) return;
  try {
    await destroySession(env.DB, sessionId);
  } catch (e) {
    console.error("logout cleanup error:", e);
  }
}
