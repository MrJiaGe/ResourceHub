import { parseObjectETag } from "../s3/client";
import { isBackendEnabled } from "../s3/service";
import { resolveAccess } from "./access";
import { getResourceBySlug } from "./service";
import type { PublicResourceInfo } from "./types";
import type { AuthUser } from "../types";

export interface PublicResourceResult {
  status: "found" | "not_found" | "forbidden" | "unavailable";
  info?: PublicResourceInfo;
  access?: "public" | "granted";
}

/** 受限资源的未登录访问采用 404，鉴权后才报告存储状态。 */
export async function getPublicResource(
  db: D1Database,
  slug: string,
  userResolver?: () => Promise<AuthUser | null>,
  ownClientIdResolver?: () => string,
): Promise<PublicResourceResult> {
  const record = await getResourceBySlug(db, slug);
  if (!record?.published) return { status: "not_found" };
  const user = record.accessMode === "restricted" ? await userResolver?.() : null;
  const access = resolveAccess(record, user, user ? ownClientIdResolver?.() : undefined);
  if (access.kind === "public" || access.kind === "granted") {
    if (!parseObjectETag(record.objectVersion) || !(await isBackendEnabled(db, record.backendId))) return { status: "unavailable" };
    return {
      status: "found",
      access: access.kind,
      info: {
        slug: record.slug,
        displayName: record.displayName,
        fileName: record.fileName,
        fileSize: record.fileSize,
        contentType: record.contentType,
        description: record.description,
        versionLabel: record.versionLabel,
        sha256: record.sha256,
        publishedAt: record.publishedAt,
        updatedAt: record.updatedAt,
      },
    };
  }
  return { status: access.kind === "unauthenticated" ? "not_found" : "forbidden" };
}
