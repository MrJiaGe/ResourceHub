// 详情、下载授权和文件传输共用同一套访问规则。
import type { AccessDecision, ResourceSummary } from "./types";
import type { AuthUser } from "../types";

export function resolveAccess(
  resource: Pick<ResourceSummary, "accessMode" | "permissions">,
  user?: AuthUser | null,
): AccessDecision {
  if (resource.accessMode === "public" && resource.permissions.length === 0) {
    return { allowed: true, kind: "public" };
  }
  if (resource.accessMode !== "restricted" || resource.permissions.length === 0) {
    return { allowed: false, kind: "forbidden" };
  }
  if (!user) return { allowed: false, kind: "unauthenticated" };
  if (user.kind !== "user") return { allowed: false, kind: "forbidden" };
  if (user.isAdmin || resource.permissions.some((role) => user.roles.includes(role))) {
    return { allowed: true, kind: "granted" };
  }
  return { allowed: false, kind: "forbidden" };
}
