// 资源输入校验
import { ValidationError, validateObjectKey } from "../s3/url";

/** Slug 规则：3-64 字符，小写字母/数字/连字符，首尾为字母或数字（URL 安全，永久链接标识） */
export function isValidSlug(slug: string): boolean {
  return /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(slug);
}

export function validateResourceInput(input: {
  slug: string;
  displayName?: string;
  backendId?: string;
  objectKey: string;
  versionLabel?: string;
  sha256?: string;
  permissions?: unknown;
  cachePolicy?: string;
}): { permissions: string[]; cachePolicy: string | undefined } {
  if (!isValidSlug(input.slug)) {
    throw new ValidationError("slug 不合法（3-64 位小写字母/数字/连字符，首尾为字母或数字）");
  }
  if (!input.displayName?.trim()) {
    throw new ValidationError("displayName 不能为空");
  }
  if (!input.backendId?.trim()) {
    throw new ValidationError("backendId 不能为空");
  }
  validateObjectKey(input.objectKey);
  if (input.versionLabel !== undefined && input.versionLabel !== null && typeof input.versionLabel !== "string") {
    throw new ValidationError("versionLabel 必须为字符串");
  }
  if (input.sha256 !== undefined && input.sha256 !== null && !/^[a-fA-F0-9]{64}$/.test(input.sha256)) {
    throw new ValidationError("sha256 必须为 64 位十六进制字符串");
  }
  const permissions = input.permissions ?? [];
  if (!Array.isArray(permissions) || permissions.some((p) => typeof p !== "string" || p.trim().length === 0)) {
    throw new ValidationError("permissions 必须为非空字符串数组");
  }
  if (
    input.cachePolicy !== undefined &&
    input.cachePolicy !== null &&
    !["public", "no-store", "private-no-store"].includes(input.cachePolicy)
  ) {
    throw new ValidationError("cachePolicy 仅支持 public / no-store / private-no-store");
  }
  return { permissions: (permissions as string[]).map((p) => p.trim()), cachePolicy: input.cachePolicy ?? undefined };
}
