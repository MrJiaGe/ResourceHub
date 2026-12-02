// 认证路由：登录 / 回调 / 登出 / 当前用户；全部 Fail closed
import { Hono } from "hono";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { ConfigError, getAuthConfig, type AuthConfig } from "../auth/config";
import { decryptJson, deriveKey, encryptJson } from "../auth/crypto";
import { buildLogin, buildLogoutUrl, exchangeCode, getIdpContext, type IdpContext } from "../auth/oidc";
import { createSession } from "../auth/session";
import { requireSession, destroySessionIfExists, SESSION_COOKIE } from "../auth/middleware";
import type { AppEnv } from "../types";

export const AUTH_STATE_COOKIE = "rh_auth_state";
const AUTH_STATE_TTL_SECONDS = 600; // 登录流程状态有效期 10 分钟

interface AuthState {
  state: string;
  nonce: string;
  verifier: string;
  returnTo: string;
  exp: number;
}

/**
 * returnTo 白名单校验：仅允许本站相对路径，防开放重定向。
 * 拒绝 // 开头（协议相对）、反斜杠、包含协议的值。
 */
export function sanitizeReturnTo(value: string | undefined | null): string | null {
  if (!value) return null;
  if (!value.startsWith("/") || value.startsWith("//") || value.includes("\\") || value.includes("://")) {
    return null;
  }
  return value;
}

function serviceErrorResponse(c: Context<AppEnv>, e: unknown): Response {
  if (e instanceof ConfigError) {
    return c.json({ error: { code: "config_error", message: e.message } }, 503);
  }
  console.error("auth route error:", e);
  return c.json({ error: { code: "service_unavailable", message: "认证服务暂时不可用" } }, 503);
}

async function loadAuthContext(env: AppEnv["Bindings"]): Promise<{ cfg: AuthConfig; idp: IdpContext }> {
  const cfg = getAuthConfig(env);
  const idp = await getIdpContext(cfg);
  return { cfg, idp };
}

export const authRoute = new Hono<AppEnv>();

// 发起登录：生成 state/nonce/PKCE 并写入加密 Cookie，重定向至 IDP
authRoute.get("/login", async (c) => {
  let cfg: AuthConfig;
  let idp: IdpContext;
  try {
    ({ cfg, idp } = await loadAuthContext(c.env));
  } catch (e) {
    return serviceErrorResponse(c, e);
  }

  const returnTo = sanitizeReturnTo(c.req.query("return_to")) ?? "/";
  const login = await buildLogin(idp, cfg);

  const key = await deriveKey(c.env.SESSION_SECRET!, "auth-state");
  const stateValue = await encryptJson(
    key,
    {
      state: login.state,
      nonce: login.nonce,
      verifier: login.verifier,
      returnTo,
      exp: Math.floor(Date.now() / 1000) + AUTH_STATE_TTL_SECONDS,
    } satisfies AuthState,
    "auth-state",
  );
  setCookie(c, AUTH_STATE_COOKIE, stateValue, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: AUTH_STATE_TTL_SECONDS,
  });
  return c.redirect(login.url.toString());
});

// 登录回调：校验状态 Cookie 与 state/nonce/PKCE，换取令牌并建立会话
authRoute.get("/callback", async (c) => {
  let cfg: AuthConfig;
  let idp: IdpContext;
  try {
    ({ cfg, idp } = await loadAuthContext(c.env));
  } catch (e) {
    return serviceErrorResponse(c, e);
  }

  const cookieValue = getCookie(c, AUTH_STATE_COOKIE);
  if (!cookieValue) {
    return c.json({ error: { code: "invalid_request", message: "登录状态缺失或已过期，请重新登录" } }, 400);
  }

  let authState: AuthState;
  try {
    const key = await deriveKey(c.env.SESSION_SECRET!, "auth-state");
    authState = await decryptJson<AuthState>(key, cookieValue, "auth-state");
    if (!authState?.state || typeof authState.exp !== "number" || authState.exp < Math.floor(Date.now() / 1000)) {
      throw new Error("登录状态已过期");
    }
  } catch (e) {
    console.error("callback state check failed:", e);
    return c.json({ error: { code: "invalid_request", message: "登录状态无效或已过期，请重新登录" } }, 400);
  }

  const tokens = await exchangeCode(idp, new URL(c.req.url), {
    state: authState.state,
    nonce: authState.nonce,
    verifier: authState.verifier,
  }).catch((e) => {
    console.error("callback code exchange failed:", e);
    return null;
  });
  if (!tokens) {
    return c.json({ error: { code: "invalid_request", message: "登录回调校验失败，请重新登录" } }, 400);
  }

  const sessionKey = await deriveKey(c.env.SESSION_SECRET!, "session");
  const sessionId = await createSession(c.env.DB, sessionKey, {
    subPair: `${cfg.issuer}|${tokens.subject}`,
    tokens: { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken },
    ttlSeconds: cfg.sessionTtl,
  });

  deleteCookie(c, AUTH_STATE_COOKIE, { path: "/" });
  setCookie(c, SESSION_COOKIE, sessionId, {
    httpOnly: true,
    secure: true,
    sameSite: "Lax",
    path: "/",
    maxAge: cfg.sessionTtl,
  });

  // returnTo 再次白名单校验（双保险），默认回首页
  const returnTo = sanitizeReturnTo(authState.returnTo) ?? "/";
  return c.redirect(returnTo);
});

// 登出：销毁本地会话，若 IDP 提供 End Session Endpoint 则一并登出
authRoute.post("/logout", async (c) => {
  let cfg: AuthConfig;
  let idp: IdpContext;
  try {
    ({ cfg, idp } = await loadAuthContext(c.env));
  } catch (e) {
    return serviceErrorResponse(c, e);
  }

  await destroySessionIfExists(c.env, getCookie(c, SESSION_COOKIE));
  deleteCookie(c, SESSION_COOKIE, { path: "/" });
  const logoutUrl = buildLogoutUrl(idp, cfg.siteUrl);
  return c.redirect(logoutUrl ? logoutUrl.toString() : "/");
});

// 当前用户信息（会话认证）
authRoute.get("/me", requireSession(), (c) => {
  const user = c.get("user");
  return c.json({ subject: user.subPair, roles: user.roles, isAdmin: user.isAdmin });
});
