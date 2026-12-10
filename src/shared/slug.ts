export const SLUG_FORMAT_HINT = "Slug 需为 3–64 个字符，只能使用英文字母、数字、连字符、下划线和点，首尾须为字母或数字";

/** 校验资源永久链接的单个路径段，接受大小写字母并保留原值。 */
export function isValidSlug(value: unknown): value is string {
  return typeof value === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{1,62}[A-Za-z0-9]$/.test(value);
}
