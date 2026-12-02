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

/** 逗号分隔角色字符串 → 去重去空数组（用于表单提交） */
export function parseRoleList(value: string): string[] {
  const roles = value
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return [...new Set(roles)];
}

/** 角色数组 → 逗号分隔字符串（用于表单回显） */
export function joinRoleList(roles: string[]): string {
  return roles.join(", ");
}
