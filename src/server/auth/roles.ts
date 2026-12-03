/**
 * 从已验证令牌的点号路径解析角色，`*` 匹配任意子键。
 * 仅在该路径缺失时，将 OIDC_SCOPE_ROLES 列出的已授权 scope 映射为同名角色。
 */
export function resolveRoles(
  payload: Record<string, unknown>,
  claimPath: string,
  scopeRoles: readonly string[] = [],
): string[] {
  const claims = resolvePath(payload, claimPath.split("."));
  if (claims.length === 0 && scopeRoles.length > 0 && typeof payload.scope === "string") {
    return [...new Set(payload.scope.split(" ").filter((scope) => scopeRoles.includes(scope)))];
  }
  const roles = new Set<string>();
  for (const value of claims) {
    if (Array.isArray(value)) {
      for (const role of value) {
        if (typeof role === "string" && role.length > 0) roles.add(role);
      }
    }
  }
  return [...roles];
}

function resolvePath(obj: unknown, segments: string[]): unknown[] {
  if (segments.length === 0) return [obj];
  // 已存在的路径段格式错误时，保留该状态，避免误判为路径缺失。
  if (obj === null || typeof obj !== "object") return [undefined];
  const [head, ...rest] = segments;
  const record = obj as Record<string, unknown>;
  if (head === "*") {
    const out: unknown[] = [];
    for (const value of Object.values(record)) {
      out.push(...resolvePath(value, rest));
    }
    return out;
  }
  return Object.hasOwn(record, head) ? resolvePath(record[head], rest) : [];
}

/** 管理员判定：角色与 OIDC_ADMIN_ROLES 存在交集即视为管理员（任意匹配） */
export function isAdmin(roles: string[], adminRoles: string[]): boolean {
  return roles.some((role) => adminRoles.includes(role));
}
