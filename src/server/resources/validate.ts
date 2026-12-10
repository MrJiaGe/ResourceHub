// 资源输入校验
import { ValidationError, validateObjectKey } from "../s3/url";
import type { AccessMode, ExternalApiAccess, ResourceInput } from "./types";

/** Slug 是对外永久链接标识。 */
export function isValidSlug(slug: unknown): slug is string {
  return typeof slug === "string" && /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/.test(slug);
}

export function isValidClientId(value: unknown): value is string {
  return typeof value === "string" && /^[\w-]{3,64}$/.test(value);
}

export function isValidExternalApiAccess(input: unknown): input is ExternalApiAccess {
  if (!input || typeof input !== "object" || Array.isArray(input)) return false;
  const { audience, clientId, scope } = input as Record<string, unknown>;
  if (typeof audience !== "string" || audience.length > 2048 || /[^!-~]/.test(audience)) return false;
  const url = URL.parse(audience);
  return url?.protocol === "https:" && !url.username && !url.password && !audience.includes("#") &&
    isValidClientId(clientId) && typeof scope === "string" && /^[\x21\x23-\x5b\x5d-\x7e]{1,128}$/.test(scope);
}

/** 验证并提取可持久化字段，排除额外属性。 */
export function parseExternalApiAccess(input: unknown, ownAudience?: string): ExternalApiAccess {
  if (!isValidExternalApiAccess(input) || input.audience === ownAudience) {
    throw new ValidationError("应用 API 授权需要独立的 HTTPS API Resource、有效的 appid 和单个 scope");
  }
  return { audience: input.audience, clientId: input.clientId, scope: input.scope };
}

function requiredText(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || !value.trim()) throw new ValidationError(`${field} 不能为空`);
}

export function validateResourceInput(
  input: Omit<ResourceInput, "permissions"> & { permissions?: unknown },
  ownAudience?: string,
): {
  permissions: string[];
  accessMode: AccessMode;
  cachePolicy: string | undefined;
  allowedClientIds: string[] | null;
  externalAccess: ExternalApiAccess | null;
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
    throw new ValidationError("permissions 必须显式提供字符串数组");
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

  // 跨 appid 白名单：null = 未勾选（仅本平台应用）；[] = 通配；非空数组 = 白名单（"*" 规范化为通配）
  let allowedClientIds: string[] | null = null;
  if (input.allowedClientIds != null) {
    if (!Array.isArray(input.allowedClientIds)) throw new ValidationError("allowedClientIds 必须为字符串数组或 null");
    const entries = input.allowedClientIds.map((id) => (typeof id === "string" ? id.trim() : ""));
    if (entries.some((id) => !id)) throw new ValidationError("跨 appid 白名单每项须为非空 appid");
    const wildcardCount = entries.filter((id) => id === "*").length;
    if (wildcardCount > 1 || (wildcardCount === 1 && entries.length > 1)) {
      throw new ValidationError("* 通配符只能单独填写");
    }
    if (wildcardCount === 0 && entries.some((id) => !isValidClientId(id))) {
      throw new ValidationError("appid 需为 3-64 位字母、数字、下划线或连字符，或填 * 表示通配");
    }
    allowedClientIds = wildcardCount === 1 || entries.length === 0 ? [] : [...new Set(entries)];
  }

  const externalAccess = input.externalAccess == null ? null : parseExternalApiAccess(input.externalAccess, ownAudience);
  const accessMode: AccessMode = permissions.length > 0 || externalAccess ? "restricted" : "public";
  if (accessMode === "public" && allowedClientIds !== null) {
    throw new ValidationError("公开资源不支持跨 appid 配置");
  }
  return { permissions, accessMode, cachePolicy: input.cachePolicy ?? undefined, allowedClientIds, externalAccess };
}
