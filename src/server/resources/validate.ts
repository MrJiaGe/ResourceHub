// 资源输入校验
import { ValidationError, validateObjectKey } from "../s3/url";
import type { AccessMode, ResourceInput } from "./types";

/** Slug 是对外永久链接标识。 */
export function isValidSlug(slug: unknown): slug is string {
  return typeof slug === "string" && /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(slug);
}

function requiredText(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || !value.trim()) throw new ValidationError(`${field} 不能为空`);
}

export function validateResourceInput(input: Omit<ResourceInput, "permissions"> & { permissions?: unknown }): {
  permissions: string[];
  accessMode: AccessMode;
  cachePolicy: string | undefined;
} {
  if (!isValidSlug(input.slug)) throw new ValidationError("slug 不合法（3-64 位小写字母/数字/连字符，首尾为字母或数字）");
  requiredText(input.displayName, "displayName");
  requiredText(input.backendId, "backendId");
  validateObjectKey(input.objectKey);
  if (input.fileName !== undefined) {
    requiredText(input.fileName, "fileName");
    if (input.fileName.length > 255 || /[\x00-\x1f\x7f/\\\uD800-\uDFFF]/u.test(input.fileName) || /^\.{1,2}$/.test(input.fileName.trim())) {
      throw new ValidationError("fileName 不合法");
    }
  }
  if (input.description !== undefined && typeof input.description !== "string") {
    throw new ValidationError("description 必须为字符串");
  }
  if (input.versionLabel !== undefined && input.versionLabel !== null && typeof input.versionLabel !== "string") {
    throw new ValidationError("versionLabel 必须为字符串");
  }
  if (input.sha256 != null && (typeof input.sha256 !== "string" || !/^[a-fA-F0-9]{64}$/.test(input.sha256))) {
    throw new ValidationError("sha256 必须为 64 位十六进制字符串");
  }
  if (!Array.isArray(input.permissions) || input.permissions.some((role) => typeof role !== "string" || !role.trim())) {
    throw new ValidationError("permissions 必须显式提供字符串数组，空数组表示公开");
  }
  if (input.published !== undefined && typeof input.published !== "boolean") {
    throw new ValidationError("published 必须为布尔值");
  }
  if (input.revision !== undefined && (!Number.isSafeInteger(input.revision) || input.revision < 1)) {
    throw new ValidationError("revision 必须为正整数");
  }
  if (input.cachePolicy != null && !["public", "no-store", "private-no-store"].includes(input.cachePolicy)) {
    throw new ValidationError("cachePolicy 仅支持 public / no-store / private-no-store");
  }
  const permissions = [...new Set<string>(input.permissions)];
  return { permissions, accessMode: permissions.length === 0 ? "public" : "restricted", cachePolicy: input.cachePolicy ?? undefined };
}
