// 角色解析：从经过验证的可信令牌 Claim 中解析角色；缺失/格式错误一律视为无角色（默认拒绝）

/** 按 OIDC_ROLES_CLAIM 点号路径解析角色；`*` 段通配任意子键（如 resource_access.*.roles） */
export function parseRoles(payload: Record<string, unknown>, claimPath: string): string[] {
  const roles = new Set<string>();
  for (const value of resolvePath(payload, claimPath.split("."))) {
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
  if (obj === null || typeof obj !== "object") return [];
  const [head, ...rest] = segments;
  const record = obj as Record<string, unknown>;
  if (head === "*") {
    const out: unknown[] = [];
    for (const value of Object.values(record)) {
      out.push(...resolvePath(value, rest));
    }
    return out;
  }
  return resolvePath(record[head], rest);
}

/** 管理员判定：角色与 OIDC_ADMIN_ROLES 存在交集即视为管理员（任意匹配） */
export function isAdmin(roles: string[], adminRoles: string[]): boolean {
  return roles.some((role) => adminRoles.includes(role));
}
