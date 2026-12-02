// Bearer Access Token 边缘验证：jose createRemoteJWKSet + jwtVerify
import { createRemoteJWKSet, jwtVerify, customFetch as joseCustomFetch, type JWTPayload } from "jose";
import type { AuthConfig } from "./config";
import { parseRoles } from "./roles";

export class TokenVerifyError extends Error {
  /** jose 错误码（如 ERR_JWT_EXPIRED），用于区分可刷新的过期与硬拒绝 */
  code: string;

  constructor(message: string, code = "JWT_VERIFY_FAILED") {
    super(message);
    this.name = "TokenVerifyError";
    this.code = code;
  }
}

export interface VerifiedIdentity {
  payload: JWTPayload;
  /** issuer|subject 形式的用户唯一身份 */
  subPair: string;
  /** 从可信令牌实时解析的角色（缺失/格式错误为空数组，上层按无角色拒绝） */
  roles: string[];
}

/**
 * 创建 Access Token 验签器。fetchImpl 仅测试使用（注入本地 JWKS）。
 * 验证：算法白名单、Issuer、Audience、exp/nbf、Subject；不透明/alg 不符/未知 kid 一律拒绝。
 */
export function createTokenVerifier(jwksUri: string, fetchImpl?: (url: string, options: RequestInit) => Promise<Response>) {
  const options = fetchImpl ? { [joseCustomFetch]: fetchImpl } : undefined;
  const jwks = createRemoteJWKSet(new URL(jwksUri), options);

  return async function verifyAccessToken(token: string, cfg: AuthConfig): Promise<VerifiedIdentity> {
    let payload: JWTPayload;
    try {
      ({ payload } = await jwtVerify(token, jwks, {
        issuer: cfg.issuer,
        audience: cfg.audience,
        algorithms: cfg.allowedAlgorithms,
        clockTolerance: cfg.clockTolerance,
      }));
    } catch (e) {
      const code = typeof e === "object" && e !== null && "code" in e ? String((e as { code: unknown }).code) : "";
      if (code === "ERR_JWT_EXPIRED") {
        throw new TokenVerifyError("令牌已过期", "JWT_EXPIRED");
      }
      throw new TokenVerifyError("令牌验证失败");
    }
    if (!payload.sub) {
      throw new TokenVerifyError("令牌缺少 sub");
    }
    return {
      payload,
      subPair: `${cfg.issuer}|${payload.sub}`,
      roles: parseRoles(payload as Record<string, unknown>, cfg.rolesClaim),
    };
  };
}
