// 资源相关类型定义
export interface ResourceInput {
  slug: string;
  displayName: string;
  description?: string;
  backendId: string;
  objectKey: string;
  versionLabel?: string;
  sha256?: string;
  /** 受限资源要求的角色集合；空数组 = 公开资源（全量替换语义） */
  permissions?: string[];
  published?: boolean;
  /** 公开资源的 HTTP 缓存策略：public（默认）/ no-store / private-no-store（存量兼容，按禁缓存处理） */
  cachePolicy?: string;
}

export interface ResourceRecord {
  id: string;
  slug: string;
  displayName: string;
  fileName: string;
  fileSize: number;
  contentType: string;
  description: string;
  backendId: string;
  objectKey: string;
  objectVersion: string;
  versionLabel: string | null;
  sha256: string | null;
  published: boolean;
  cachePolicy: string;
  createdAt: string;
  updatedAt: string;
}

/** 管理端资源摘要：含权限角色，含 backend/object_key（仅管理员可见） */
export interface ResourceSummary extends ResourceRecord {
  permissions: string[];
}

/** 公开端详情 DTO：不含 backend/object_key（防 S3 信息泄露） */
export interface PublicResourceInfo {
  slug: string;
  displayName: string;
  fileName: string;
  fileSize: number;
  contentType: string;
  description: string;
  versionLabel: string | null;
  sha256: string | null;
  updatedAt: string;
}

export type AccessKind = "public" | "granted" | "forbidden" | "unauthenticated";

export interface AccessDecision {
  /** 是否允许访问资源（下载或查看详情） */
  allowed: boolean;
  /** 判定结果类别 */
  kind: AccessKind;
}

/** 程序化下载 API 响应（需求第 13 节） */
export interface DownloadApiResponse {
  slug: string;
  name: string;
  fileName: string;
  fileSize: number;
  version?: string;
  sha256?: string;
  downloadUrl: string;
  authRequired: boolean;
}
