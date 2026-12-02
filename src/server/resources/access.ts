// 资源访问权限判定（纯函数，无 IO）：唯一实现点，详情接口与下载引擎共用
// 规则（已确认）：无权限行=公开；多角色任意匹配 OR；管理员自动放行；受限未登录=unauthenticated
import type { AccessDecision, AccessKind } from "./types";
import type { AuthUser } from "../types";

export function resolveAccess(permissions: string[], user?: AuthUser | null): AccessDecision {
  // 公开资源：无需任何身份
  if (permissions.length === 0) {
    return { allowed: true, kind: "public" as AccessKind };
  }
  // 受限资源：管理员自动放行（已确认 #9）
  if (user?.isAdmin) {
    return { allowed: true, kind: "granted" as AccessKind };
  }
  // 已认证用户：任意角色匹配即放行（已确认 #11）
  if (user) {
    const matched = permissions.some((role) => user.roles.includes(role));
    return matched
      ? { allowed: true, kind: "granted" as AccessKind }
      : { allowed: false, kind: "forbidden" as AccessKind };
  }
  // 未登录：需要认证（下载引擎区分浏览器/ API 引导；详情接口按 404 语义处理，已确认 #8）
  return { allowed: false, kind: "unauthenticated" as AccessKind };
}
