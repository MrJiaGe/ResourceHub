// 验签使用独立 API Audience 和 RFC 9068 Access Token 类型。
import { createRemoteJWKSet, jwtVerify, customFetch as joseCustomFetch, type JWTPayload } from "jose";
import type { AuthConfig } from "./config";
import { resolveRoles } from "./roles";

export class TokenVerifyError extends Error {
  constructor(message: string, readonly code = "JWT_VERIFY_FAILED") {
    super(message);
    this.name = "TokenVerifyError";
  }
}

export interface VerifiedIdentity {
  payload: JWTPayload;
  subPair: string;
  kind: "user" | "client";
  roles: string[];
}

/** 为同一 JWKS URI 复用 jose 实例及其密钥缓存。 */
const verifiers = new Map<string, ReturnType<typeof createTokenVerifier>>();

export function getTokenVerifier(jwksUri: string): ReturnType<typeof createTokenVerifier> {
  const existing = verifiers.get(jwksUri);
  if (existing) return existing;
  const verifier = createTokenVerifier(jwksUri);
  verifiers.set(jwksUri, verifier);
  return verifier;
}

export function createTokenVerifier(jwksUri: string, fetchImpl?: (url: string, options: RequestInit) => Promise<Response>) {
  const options = fetchImpl ? { [joseCustomFetch]: fetchImpl } : undefined;
  const jwks = createRemoteJWKSet(new URL(jwksUri), options);

  return async function verifyAccessToken(
    token: string,
    cfg: AuthConfig,
    audience: string | string[] = cfg.audience,
  ): Promise<VerifiedIdentity> {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, jwks, {
        typ: "at+jwt",
        issuer: cfg.issuer,
        audience,
        algorithms: cfg.allowedAlgorithms,
        requiredClaims: ["exp", "sub", "client_id"],
        clockTolerance: cfg.clockTolerance,
      }));
    } catch (error) {
      const reason = typeof error === "object" && error && "code" in error ? error.code : undefined;
      if (reason === "ERR_JWT_EXPIRED") throw new TokenVerifyError("令牌已过期", "JWT_EXPIRED");
      const code = typeof reason === "string" && /^ERR_[A-Z_]+$/.test(reason) ? reason : "JWT_VERIFY_FAILED";
      throw new TokenVerifyError("令牌验证失败", code);
    }
    if (typeof payload.sub !== "string" || !payload.sub.trim() ||
        typeof payload.client_id !== "string" || !payload.client_id.trim()) {
      throw new TokenVerifyError("令牌的主体或客户端标识无效");
    }
    const isClient = payload.sub === payload.client_id || payload.gty === "client-credentials" ||
      payload.grant_type === "client_credentials";
    return {
      payload,
      subPair: `${cfg.issuer}|${payload.sub}`,
      kind: isClient ? "client" : "user",
      roles: isClient ? [] : resolveRoles(payload, cfg.rolesClaim, cfg.scopeRoles),
    };
  };
}
