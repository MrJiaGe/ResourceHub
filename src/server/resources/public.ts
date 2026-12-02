// 公开端业务：资源详情与下载授权（不暴露 backend/object_key）
import { resolveAccess } from "./access";
import { getResourceBySlug, getResourcePermissions } from "./service";
import type { AuthUser } from "../types";

export interface PublicResourceResult {
  status: "found" | "not_found" | "forbidden";
  info?: {
    slug: string;
    displayName: string;
    fileName: string;
    fileSize: number;
    contentType: string;
    description: string;
    versionLabel: string | null;
    sha256: string | null;
    updatedAt: string;
  };
  access?: "public" | "granted";
}

type PublicResourceInfo = NonNullable<PublicResourceResult["info"]>;

/**
 * 获取公开资源详情（已确认规则）：
 * - 不存在/未发布 → not_found（统一 404 语义，防枚举）
 * - 受限且未登录 → not_found（元数据不可见，已确认 #8）
 * - 受限且无权限 → forbidden（明确拒绝）
 * userResolver 延迟调用：仅当资源为受限时才解析身份（公开资源不受 OIDC 配置影响）；
 * 解析器抛出的配置异常向上传播，由路由层按 503 处理（fail closed）。
 */
export async function getPublicResource(
  db: D1Database,
  slug: string,
  userResolver?: () => Promise<AuthUser | null>,
): Promise<PublicResourceResult> {
  const record = await getResourceBySlug(db, slug);
  if (!record || !record.published) {
    return { status: "not_found" };
  }
  const permissions = await getResourcePermissions(db, record.id);
  if (permissions.length === 0) {
    return { status: "found", access: "public", info: toInfo(record) };
  }
  const user = (await userResolver?.()) ?? null;
  const access = resolveAccess(permissions, user);
  if (!access.allowed) {
    if (access.kind === "unauthenticated") {
      return { status: "not_found" };
    }
    return { status: "forbidden" };
  }
  return { status: "found", access: "granted", info: toInfo(record) };
}

function toInfo(record: NonNullable<Awaited<ReturnType<typeof getResourceBySlug>>>): PublicResourceInfo {
  return {
    slug: record.slug,
    displayName: record.displayName,
    fileName: record.fileName,
    fileSize: record.fileSize,
    contentType: record.contentType,
    description: record.description,
    versionLabel: record.versionLabel,
    sha256: record.sha256,
    updatedAt: record.updatedAt,
  };
}
