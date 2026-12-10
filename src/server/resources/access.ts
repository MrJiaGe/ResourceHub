// 详情、下载授权和文件传输共用同一套访问规则。
import type { AccessDecision, ResourceSummary } from "./types";
import type { AuthUser } from "../types";

type AccessResource = Pick<ResourceSummary, "accessMode" | "permissions"> & {
  /** 缺省（undefined）视为未勾选，与 null 同义 */
  allowedClientIds?: string[] | null;
  externalAccess?: ResourceSummary["externalAccess"];
};

/**
 * 跨 appid 校验：令牌签发应用是否被允许。
 * 平台自身应用（OIDC_CLIENT_ID）始终通过应用维度，角色仍由 resolveAccess 校验。
 * allowedClientIds 三态见 migrations/0005_cross_app_access.sql：null 仅本 app、[] 通配、数组白名单。
 */
export function clientAllowed(
  clientId: string | undefined,
  allowedClientIds: string[] | null,
  ownClientId?: string,
): boolean {
  if (!clientId) return false;
  if (ownClientId && clientId === ownClientId) return true;
  if (!allowedClientIds) return false;
  if (allowedClientIds.length === 0) return true;
  return allowedClientIds.includes(clientId);
}

export function resolveAccess(
  resource: AccessResource,
  user?: AuthUser | null,
  ownClientId?: string,
): AccessDecision {
  if (resource.accessMode === "public" && resource.permissions.length === 0) {
    return { allowed: true, kind: "public" };
  }
  if (resource.accessMode !== "restricted" || (!resource.permissions.length && !resource.externalAccess)) {
    return { allowed: false, kind: "forbidden" };
  }
  if (!user) return { allowed: false, kind: "unauthenticated" };
  if (user.kind !== "user") return { allowed: false, kind: "forbidden" };
  if (!clientAllowed(user.clientId, resource.allowedClientIds ?? null, ownClientId)) {
    return { allowed: false, kind: "forbidden" };
  }
  if (user.isAdmin || resource.permissions.some((role) => user.roles.includes(role))) {
    return { allowed: true, kind: "granted" };
  }
  return { allowed: false, kind: "forbidden" };
}
