// 前端工具函数（纯函数，workerd 测试环境可执行）
export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return "—";
  if (bytes < 1024) return `${bytes} B`;
  const units = ["KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = -1;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }
  return `${value >= 100 ? Math.round(value) : value.toFixed(1)} ${units[unitIndex]}`;
}

export function formatDate(iso: string): string {
  if (!iso) return "—";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "—";
  return date.toLocaleString("zh-CN", { hour12: false });
}

/**
 * 角色逐行输入 → 去重去空数组（用于表单提交）。
 * 一行一个角色，保留角色名内的逗号等字符，不再按逗号拆分。
 * @param value textarea 原文（换行分隔）
 * @returns 去重后的角色数组；无有效行时返回空数组（表示公开资源）
 */
export function parseRoleLines(value: string): string[] {
  const roles = value
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return [...new Set(roles)];
}

/**
 * 角色数组 → 逐行文本（用于表单回显）。
 * @param roles 角色数组
 * @returns 每行一个角色的字符串
 */
export function joinRoleLines(roles: string[]): string {
  return roles.join("\n");
}

/** @deprecated 逗号分隔会破坏含逗号的角色名，请使用 parseRoleLines */
export function parseRoleList(value: string): string[] {
  const roles = value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return [...new Set(roles)];
}

/** @deprecated 逗号分隔会破坏含逗号的角色名，请使用 joinRoleLines */
export function joinRoleList(roles: string[]): string {
  return roles.join(", ");
}
