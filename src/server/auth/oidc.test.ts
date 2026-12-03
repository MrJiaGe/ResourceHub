import { beforeAll, describe, expect, it } from "vitest";
import { SignJWT } from "jose";
import {
  buildLogin,
  buildLogoutUrl,
  exchangeCode,
  getIdpContext,
  refreshTokens,
  OidcError,
} from "./oidc";
import type { AuthConfig } from "./config";

const ISSUER = "https://idp.test";
const CLIENT_ID = "test-client";
const CLIENT_SECRET = "test-secret";
const AUDIENCE = "https://api.test";

const cfg: AuthConfig = {
  issuer: ISSUER,
  clientId: CLIENT_ID,
  clientSecret: CLIENT_SECRET,
  audience: AUDIENCE,
  resource: AUDIENCE,
  scopes: "openid profile roles",
  rolesClaim: "roles",
  scopeRoles: [],
  adminRoles: ["admin"],
  allowedAlgorithms: ["RS256"],
  clockTolerance: 60,
  sessionTtl: 86400,
  siteUrl: "https://site.test",
};

let rsaPrivate: CryptoKey;
let rsaPublicJwk: JsonWebKey & { kid?: string; alg?: string };
let idTokenNonce = "nonce-123";
let tokenResponses: Record<string, unknown> = {};
let tokenResource: string | null = null;

const metadata = {
  issuer: ISSUER,
  authorization_endpoint: `${ISSUER}/authorize`,
  token_endpoint: `${ISSUER}/token`,
  jwks_uri: `${ISSUER}/jwks`,
  end_session_endpoint: `${ISSUER}/logout`,
  response_types_supported: ["code"],
  subject_types_supported: ["public"],
  id_token_signing_alg_values_supported: ["RS256"],
  code_challenge_methods_supported: ["S256"],
};

const mockIdpFetch: typeof fetch = async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof Request ? input.url : String(input);
  if (url.startsWith(`${ISSUER}/.well-known/`)) {
    return Response.json(metadata);
  }
  if (url === metadata.jwks_uri) {
    return Response.json({ keys: [rsaPublicJwk] });
  }
  if (url === metadata.token_endpoint) {
    tokenResource = new URLSearchParams(init?.body?.toString()).get("resource");
    if (Object.keys(tokenResponses).length === 0) {
      return new Response("no mock token response", { status: 500 });
    }
    return Response.json(tokenResponses);
  }
  return new Response(`mock idp: unhandled url ${url}`, { status: 404 });
};

async function makeIdToken(sub: string, nonce: string | undefined, overrides: Record<string, unknown> = {}): Promise<string> {
  const claims: Record<string, unknown> = {
    sub,
    iss: ISSUER,
    aud: CLIENT_ID,
    exp: Math.floor(Date.now() / 1000) + 3600,
    iat: Math.floor(Date.now() / 1000),
    ...(nonce !== undefined ? { nonce } : {}),
    ...overrides,
  };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: "RS256", kid: "rsa-1" })
    .sign(rsaPrivate);
}

beforeAll(async () => {
  const pair = (await crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  rsaPrivate = pair.privateKey;
  rsaPublicJwk = (await crypto.subtle.exportKey("jwk", pair.publicKey)) as JsonWebKey;
  rsaPublicJwk.kid = "rsa-1";
  rsaPublicJwk.alg = "RS256";
});

describe("getIdpContext", () => {
  it("发现 IdP 并校验 Issuer 一致", async () => {
    const ctx = await getIdpContext(cfg, mockIdpFetch);
    expect(ctx.jwksUri).toBe(`${ISSUER}/jwks`);
    expect(ctx.endSessionEndpoint).toBe(`${ISSUER}/logout`);
  });

  it("Discovery Issuer 与配置不一致时拒绝", async () => {
    const tamperedCfg = { ...cfg, issuer: "https://other.test" };
    await expect(getIdpContext(tamperedCfg, mockIdpFetch)).rejects.toThrow();
  });
});

describe("buildLogin", () => {
  it("构建包含 PKCE/state/nonce/resource 的授权地址", async () => {
    const ctx = await getIdpContext(cfg, mockIdpFetch);
    const login = await buildLogin(ctx, cfg);
    const url = login.url;
    expect(url.origin + url.pathname).toBe(`${ISSUER}/authorize`);
    const params = url.searchParams;
    expect(params.get("client_id")).toBe(CLIENT_ID);
    expect(params.get("response_type")).toBe("code");
    expect(params.get("scope")).toBe("openid profile roles");
    expect(params.get("redirect_uri")).toBe(`${cfg.siteUrl}/api/v1/auth/callback`);
    expect(params.get("code_challenge_method")).toBe("S256");
    expect(params.get("resource")).toBe(AUDIENCE);
    expect(params.get("state")).toBe(login.state);
    expect(params.get("nonce")).toBe(login.nonce);
    expect(params.get("code_challenge")).toBeTruthy();
    expect(login.verifier.length).toBeGreaterThanOrEqual(43);
  });
});

describe("exchangeCode", () => {
  it("校验 state/nonce/PKCE 成功换取令牌", async () => {
    const ctx = await getIdpContext(cfg, mockIdpFetch);
    const idToken = await makeIdToken("user-1", "nonce-abc");
    tokenResponses = { access_token: "at-1", token_type: "Bearer", refresh_token: "rt-1", id_token: idToken };

    const callbackUrl = new URL(`https://site.test/api/v1/auth/callback?code=auth-code&state=state-xyz`);
    const tokens = await exchangeCode(ctx, callbackUrl, {
      state: "state-xyz",
      nonce: "nonce-abc",
      verifier: "v".repeat(64),
    });
    expect(tokens.accessToken).toBe("at-1");
    expect(tokenResource).toBe(cfg.resource);
    expect(tokens.refreshToken).toBe("rt-1");
    expect(tokens.subject).toBe("user-1");
  });

  it("state 不匹配时拒绝", async () => {
    const ctx = await getIdpContext(cfg, mockIdpFetch);
    const idToken = await makeIdToken("user-1", "nonce-abc");
    tokenResponses = { access_token: "at-1", token_type: "Bearer", id_token: idToken };

    const callbackUrl = new URL(`https://site.test/api/v1/auth/callback?code=auth-code&state=attacked-state`);
    await expect(
      exchangeCode(ctx, callbackUrl, { state: "expected-state", nonce: "nonce-abc", verifier: "v".repeat(64) }),
    ).rejects.toThrow();
  });

  it("ID Token nonce 不匹配时拒绝", async () => {
    const ctx = await getIdpContext(cfg, mockIdpFetch);
    const idToken = await makeIdToken("user-1", "attacker-nonce");
    tokenResponses = { access_token: "at-1", token_type: "Bearer", id_token: idToken };

    const callbackUrl = new URL(`https://site.test/api/v1/auth/callback?code=auth-code&state=state-xyz`);
    await expect(
      exchangeCode(ctx, callbackUrl, { state: "state-xyz", nonce: "nonce-abc", verifier: "v".repeat(64) }),
    ).rejects.toThrow();
  });
});

describe("refreshTokens", () => {
  it("刷新返回新令牌", async () => {
    const ctx = await getIdpContext(cfg, mockIdpFetch);
    tokenResponses = { access_token: "at-new", token_type: "Bearer", refresh_token: "rt-new" };
    const refreshed = await refreshTokens(ctx, "rt-old");
    expect(tokenResource).toBe(cfg.resource);
    expect(refreshed.accessToken).toBe("at-new");
    expect(refreshed.refreshToken).toBe("rt-new");
  });
});

describe("buildLogoutUrl", () => {
  it("构建带 post_logout_redirect_uri 的登出地址", async () => {
    const ctx = await getIdpContext(cfg, mockIdpFetch);
    const url = buildLogoutUrl(ctx, cfg.siteUrl);
    expect(url).not.toBeNull();
    expect(url!.origin + url!.pathname).toBe(`${ISSUER}/logout`);
    expect(url!.searchParams.get("post_logout_redirect_uri")).toBe(`${cfg.siteUrl}/`);
  });

  it("IDP 未提供 End Session Endpoint 时返回 null", async () => {
    const noLogoutCfg = cfg;
    const ctx = await getIdpContext(noLogoutCfg, mockIdpFetch);
    const ctxWithoutLogout: typeof ctx = {
      config: ctx.config,
      jwksUri: ctx.jwksUri,
      resource: ctx.resource,
      endSessionEndpoint: undefined,
    };
    expect(buildLogoutUrl(ctxWithoutLogout, cfg.siteUrl)).toBeNull();
  });
});
