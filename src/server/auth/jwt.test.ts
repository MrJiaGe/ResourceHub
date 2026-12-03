import { describe, expect, it } from "vitest";
import { SignJWT } from "jose";
import { createTokenVerifier, TokenVerifyError } from "./jwt";
import type { AuthConfig } from "./config";

const ISSUER = "https://idp.example.com";
const AUDIENCE = "https://api.example.com";

const cfg: AuthConfig = {
  issuer: ISSUER,
  clientId: "test-client",
  clientSecret: "test-secret",
  audience: AUDIENCE,
  resource: AUDIENCE,
  scopes: "openid profile",
  rolesClaim: "roles",
  scopeRoles: [],
  adminRoles: ["admin"],
  allowedAlgorithms: ["RS256", "ES384"],
  clockTolerance: 60,
  sessionTtl: 86400,
  siteUrl: "https://site.example.com",
};

const encoder = new TextEncoder();

async function generateRsaKey(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey(
    { name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" },
    true,
    ["sign", "verify"],
  ) as Promise<CryptoKeyPair>;
}

async function generateEcKey(): Promise<CryptoKeyPair> {
  return crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-384" }, true, [
    "sign",
    "verify",
  ]) as Promise<CryptoKeyPair>;
}

function jwksResponse(keys: JsonWebKey[]): Response {
  return new Response(JSON.stringify({ keys }), { headers: { "content-type": "application/json" } });
}

function makeFetchMock(keys: JsonWebKey[]): (url: string, options: RequestInit) => Promise<Response> {
  return async () => jwksResponse(keys);
}

function base64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function signRsa(payload: Record<string, unknown>, privateKey: CryptoKey, header?: Record<string, unknown>) {
  return new SignJWT({ client_id: cfg.clientId, ...payload })
    .setProtectedHeader({ typ: "at+jwt", alg: "RS256", kid: "rsa-1", ...header })
    .setIssuer(ISSUER)
    .setAudience(AUDIENCE)
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(privateKey);
}

describe("createTokenVerifier", () => {
  it("接受签名、Issuer、Audience、有效期全部正确的 RS256 令牌并解析角色", async () => {
    const { privateKey, publicKey } = await generateRsaKey();
    const jwk = {
      ...((await crypto.subtle.exportKey("jwk", publicKey)) as JsonWebKey),
      kid: "rsa-1",
    } as JsonWebKey & { kid: string };
    const verify = createTokenVerifier("https://idp.example.com/jwks", makeFetchMock([jwk]));

    const token = await signRsa({ sub: "user-1", roles: ["admin", "editor"] }, privateKey);
    const identity = await verify(token, cfg);
    expect(identity.subPair).toBe(`${ISSUER}|user-1`);
    expect(identity.roles).toEqual(["admin", "editor"]);
    expect(identity.payload.sub).toBe("user-1");
  });

  it("按 rolesClaim 配置解析嵌套 Claim", async () => {
    const { privateKey, publicKey } = await generateRsaKey();
    const jwk = {
      ...((await crypto.subtle.exportKey("jwk", publicKey)) as JsonWebKey),
      kid: "rsa-1",
    } as JsonWebKey & { kid: string };
    const verify = createTokenVerifier("https://idp.example.com/jwks", makeFetchMock([jwk]));
    const nestedCfg = { ...cfg, rolesClaim: "realm_access.roles" };

    const token = await signRsa({ sub: "user-2", realm_access: { roles: ["viewer"] } }, privateKey);
    const identity = await verify(token, nestedCfg);
    expect(identity.roles).toEqual(["viewer"]);
  });

  it("拒绝已过期令牌（JWT_EXPIRED）", async () => {
    const { privateKey, publicKey } = await generateRsaKey();
    const jwk = {
      ...((await crypto.subtle.exportKey("jwk", publicKey)) as JsonWebKey),
      kid: "rsa-1",
    } as JsonWebKey & { kid: string };
    const verify = createTokenVerifier("https://idp.example.com/jwks", makeFetchMock([jwk]));

    const token = await new SignJWT({ client_id: cfg.clientId, sub: "user-1" })
      .setProtectedHeader({ typ: "at+jwt", alg: "RS256", kid: "rsa-1" })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setIssuedAt(Math.floor(Date.now() / 1000) - 7200)
      .setExpirationTime(Math.floor(Date.now() / 1000) - 3600)
      .sign(privateKey);

    await expect(verify(token, cfg)).rejects.toMatchObject({ name: "TokenVerifyError", code: "JWT_EXPIRED" });
  });

  it("拒绝错误 Issuer 与错误 Audience", async () => {
    const { privateKey, publicKey } = await generateRsaKey();
    const jwk = {
      ...((await crypto.subtle.exportKey("jwk", publicKey)) as JsonWebKey),
      kid: "rsa-1",
    } as JsonWebKey & { kid: string };
    const verify = createTokenVerifier("https://idp.example.com/jwks", makeFetchMock([jwk]));

    const wrongIss = await new SignJWT({ client_id: cfg.clientId, sub: "u" })
      .setProtectedHeader({ typ: "at+jwt", alg: "RS256", kid: "rsa-1" })
      .setIssuer("https://evil.example.com")
      .setAudience(AUDIENCE)
      .setExpirationTime("1h")
      .sign(privateKey);
    await expect(verify(wrongIss, cfg)).rejects.toBeInstanceOf(TokenVerifyError);

    const wrongAud = await new SignJWT({ client_id: cfg.clientId, sub: "u" })
      .setProtectedHeader({ typ: "at+jwt", alg: "RS256", kid: "rsa-1" })
      .setIssuer(ISSUER)
      .setAudience("https://other.example.com")
      .setExpirationTime("1h")
      .sign(privateKey);
    await expect(verify(wrongAud, cfg)).rejects.toBeInstanceOf(TokenVerifyError);
  });

  it("拒绝缺少 sub 的令牌", async () => {
    const { privateKey, publicKey } = await generateRsaKey();
    const jwk = {
      ...((await crypto.subtle.exportKey("jwk", publicKey)) as JsonWebKey),
      kid: "rsa-1",
    } as JsonWebKey & { kid: string };
    const verify = createTokenVerifier("https://idp.example.com/jwks", makeFetchMock([jwk]));

    const token = await new SignJWT({ client_id: cfg.clientId, roles: ["admin"] })
      .setProtectedHeader({ typ: "at+jwt", alg: "RS256", kid: "rsa-1" })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setExpirationTime("1h")
      .sign(privateKey);
    await expect(verify(token, cfg)).rejects.toMatchObject({ name: "TokenVerifyError" });
  });

  it("拒绝算法白名单之外的 HS256 令牌（算法混淆攻击）", async () => {
    const { privateKey, publicKey } = await generateRsaKey();
    const jwk = {
      ...((await crypto.subtle.exportKey("jwk", publicKey)) as JsonWebKey),
      kid: "rsa-1",
    } as JsonWebKey & { kid: string };
    const verify = createTokenVerifier("https://idp.example.com/jwks", makeFetchMock([jwk]));

    const hmacKey = await crypto.subtle.importKey(
      "raw",
      encoder.encode("attacker-chosen-secret"),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const token = await new SignJWT({ client_id: cfg.clientId, sub: "user-1", roles: ["admin"] })
      .setProtectedHeader({ typ: "at+jwt", alg: "HS256", kid: "rsa-1" })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setExpirationTime("1h")
      .sign(hmacKey);
    await expect(verify(token, cfg)).rejects.toBeInstanceOf(TokenVerifyError);
  });

  it("拒绝 alg=none 的未签名令牌", async () => {
    const verify = createTokenVerifier("https://idp.example.com/jwks", makeFetchMock([]));
    const header = base64Url(encoder.encode(JSON.stringify({ alg: "none" })));
    const payload = base64Url(encoder.encode(JSON.stringify({ sub: "user-1", iss: ISSUER, aud: AUDIENCE })));
    const unsigned = `${header}.${payload}.`;
    await expect(verify(unsigned, cfg)).rejects.toBeInstanceOf(TokenVerifyError);
  });

  it("拒绝 nbf 在未来的令牌", async () => {
    const { privateKey, publicKey } = await generateRsaKey();
    const jwk = {
      ...((await crypto.subtle.exportKey("jwk", publicKey)) as JsonWebKey),
      kid: "rsa-1",
    } as JsonWebKey & { kid: string };
    const verify = createTokenVerifier("https://idp.example.com/jwks", makeFetchMock([jwk]));

    const token = await new SignJWT({ client_id: cfg.clientId, sub: "user-1" })
      .setProtectedHeader({ typ: "at+jwt", alg: "RS256", kid: "rsa-1" })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setExpirationTime("2h")
      .setNotBefore(Math.floor(Date.now() / 1000) + 3600)
      .sign(privateKey);
    await expect(verify(token, cfg)).rejects.toBeInstanceOf(TokenVerifyError);
  });

  it("拒绝 JWKS 中不存在的 kid（密钥轮换场景）", async () => {
    const { privateKey, publicKey } = await generateRsaKey();
    const jwk = {
      ...((await crypto.subtle.exportKey("jwk", publicKey)) as JsonWebKey),
      kid: "rsa-1",
    } as JsonWebKey & { kid: string };
    // JWKS 中只有 unknown-kid
    const otherJwk = { ...jwk, kid: "unknown-kid" };
    const verify = createTokenVerifier("https://idp.example.com/jwks", makeFetchMock([otherJwk]));

    const token = await signRsa({ sub: "user-1" }, privateKey);
    await expect(verify(token, cfg)).rejects.toBeInstanceOf(TokenVerifyError);
  });

  it("接受白名单内的 ES384 令牌", async () => {
    const { privateKey, publicKey } = await generateEcKey();
    const jwk = {
      ...((await crypto.subtle.exportKey("jwk", publicKey)) as JsonWebKey),
      kid: "ec-1",
    } as JsonWebKey & { kid: string };
    const verify = createTokenVerifier("https://idp.example.com/jwks", makeFetchMock([jwk]));

    const token = await new SignJWT({ client_id: cfg.clientId, sub: "user-3", roles: ["viewer"] })
      .setProtectedHeader({ typ: "at+jwt", alg: "ES384", kid: "ec-1" })
      .setIssuer(ISSUER)
      .setAudience(AUDIENCE)
      .setExpirationTime("1h")
      .sign(privateKey);
    const identity = await verify(token, cfg);
    expect(identity.roles).toEqual(["viewer"]);
  });
});


describe("Access Token 约束", () => {
  it("要求 Access Token 类型和有效期，并区分机器主体", async () => {
    const { privateKey, publicKey } = await generateRsaKey();
    const jwk = { ...(await crypto.subtle.exportKey("jwk", publicKey) as JsonWebKey), kid: "rsa-1" };
    const verify = createTokenVerifier("https://idp.example.com/jwks", makeFetchMock([jwk]));
    const make = (typ: string) => new SignJWT({ client_id: "machine-app", roles: ["admin"] })
      .setProtectedHeader({ typ, alg: "RS256", kid: "rsa-1" })
      .setIssuer(ISSUER).setAudience(AUDIENCE).setSubject("machine-app");
    await expect(verify(await make("JWT").setExpirationTime("5m").sign(privateKey), cfg)).rejects.toBeInstanceOf(TokenVerifyError);
    await expect(verify(await make("at+jwt").sign(privateKey), cfg)).rejects.toBeInstanceOf(TokenVerifyError);
    const identity = await verify(await make("application/at+jwt").setExpirationTime("5m").sign(privateKey), cfg);
    expect(identity).toMatchObject({ kind: "client", roles: [] });
  });
});
