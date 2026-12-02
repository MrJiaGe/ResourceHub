// OIDC 发现与流程：openid-client v6；Discovery Issuer 必须与部署配置一致（fail closed）
import * as oidc from "openid-client";
import type { AuthConfig } from "./config";

export class OidcError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OidcError";
  }
}

export interface IdpContext {
  config: oidc.Configuration;
  jwksUri: string;
  resource: string;
  endSessionEndpoint?: string;
}

// 已发现的 IdP 上下文在 isolate 存活期内复用，降低每请求 discovery 的 CPU 与网络开销
const idpCache = new Map<string, Promise<IdpContext>>();

/**
 * 获取（并缓存）IdP 上下文。fetchImpl 仅测试使用；传入时跳过缓存。
 * 校验 Discovery 返回的 Issuer 与部署配置一致，不一致直接抛出 OidcError。
 */
export function getIdpContext(cfg: AuthConfig, fetchImpl?: typeof fetch): Promise<IdpContext> {
  if (fetchImpl) {
    return discoverIdp(cfg, fetchImpl);
  }
  const cacheKey = JSON.stringify([cfg.issuer, cfg.clientId, cfg.resource]);
  let p = idpCache.get(cacheKey);
  if (!p) {
    p = discoverIdp(cfg).catch((e) => {
      idpCache.delete(cacheKey);
      throw e;
    });
    idpCache.set(cacheKey, p);
  }
  return p;
}

async function discoverIdp(cfg: AuthConfig, fetchImpl?: typeof fetch): Promise<IdpContext> {
  const options = fetchImpl ? { [oidc.customFetch]: fetchImpl } : undefined;
  const config = await oidc.discovery(new URL(cfg.issuer), cfg.clientId, cfg.clientSecret, undefined, options);
  const metadata = config.serverMetadata();
  if (metadata.issuer !== cfg.issuer) {
    throw new OidcError("Discovery Issuer 与部署配置不一致");
  }
  if (!metadata.jwks_uri) {
    throw new OidcError("Discovery 未返回 jwks_uri");
  }
  return {
    config,
    jwksUri: metadata.jwks_uri,
    resource: cfg.resource,
    endSessionEndpoint: metadata.end_session_endpoint,
  };
}

export interface LoginState {
  url: URL;
  state: string;
  nonce: string;
  verifier: string;
}

/** 构建授权登录地址：state/nonce/PKCE(S256)，携带 resource indicator（Logto 签发 JWT Access Token 的前提） */
export async function buildLogin(ctx: IdpContext, cfg: AuthConfig): Promise<LoginState> {
  const state = oidc.randomState();
  const nonce = oidc.randomNonce();
  const verifier = oidc.randomPKCECodeVerifier();
  const challenge = await oidc.calculatePKCECodeChallenge(verifier);
  const url = oidc.buildAuthorizationUrl(ctx.config, {
    redirect_uri: `${cfg.siteUrl}/api/v1/auth/callback`,
    scope: cfg.scopes,
    state,
    nonce,
    code_challenge: challenge,
    code_challenge_method: "S256",
    resource: cfg.resource,
  });
  return { url, state, nonce, verifier };
}

export interface ExchangedTokens {
  accessToken: string;
  refreshToken?: string;
  /** ID Token 中的 sub（用户唯一身份的 subject 部分） */
  subject: string;
}

/** 处理授权回调：校验 state/nonce/PKCE 后换取令牌（校验失败由 openid-client 抛出） */
export async function exchangeCode(
  ctx: IdpContext,
  callbackUrl: URL,
  expected: { state: string; nonce: string; verifier: string },
): Promise<ExchangedTokens> {
  const tokens = await oidc.authorizationCodeGrant(ctx.config, callbackUrl, {
    expectedState: expected.state,
    expectedNonce: expected.nonce,
    pkceCodeVerifier: expected.verifier,
  }, { resource: ctx.resource });
  const claims = tokens.claims();
  if (!claims?.sub) {
    throw new OidcError("令牌响应缺少 ID Token sub");
  }
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    subject: claims.sub,
  };
}

export interface RefreshedTokens {
  accessToken: string;
  refreshToken?: string;
}

/** 使用 Refresh Token 换取新的 Access Token（IDP 返回新 refresh_token 时一并旋转） */
export async function refreshTokens(ctx: IdpContext, refreshToken: string): Promise<RefreshedTokens> {
  const tokens = await oidc.refreshTokenGrant(ctx.config, refreshToken, { resource: ctx.resource });
  if (!tokens.access_token) {
    throw new OidcError("刷新响应缺少 access_token");
  }
  return { accessToken: tokens.access_token, refreshToken: tokens.refresh_token };
}

/** 构建登出地址（End Session Endpoint）；IDP 未提供时返回 null，仅本地登出 */
export function buildLogoutUrl(ctx: IdpContext, siteUrl: string): URL | null {
  if (!ctx.endSessionEndpoint) return null;
  return oidc.buildEndSessionUrl(ctx.config, { post_logout_redirect_uri: `${siteUrl}/` });
}
