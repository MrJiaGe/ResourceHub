// 资源相关类型定义
export type AccessMode = "public" | "restricted";

/** 同一 OIDC Issuer 下，用应用自己的 API Access Token 授权下载。 */
export interface ExternalApiAccess {
  audience: string;
  clientId: string;
  scope: string;
}

export interface ExternalApiAccessTemplate extends ExternalApiAccess {
  id: string;
  name: string;
}

export interface ResourceInput {
  slug: string;
  displayName: string;
  fileName?: string;
  description?: string;
  backendId: string;
  objectKey: string;
  versionLabel?: string;
  sha256?: string;
  /** 必须显式提交角色数组，仅在角色为空且未绑定应用 API 时公开。 */
  permissions: string[];
  /** 跨 appid 白名单：null = 仅本平台应用；[] = 本租户任何应用（通配）；非空数组 = 在平台自身应用之外追加允许的 appid。角色校验始终要求。 */
  allowedClientIds?: string[] | null;
  externalAccess?: ExternalApiAccess | null;
  published?: boolean;
  /** Worker 内部缓存策略。旧值 private-no-store 与 no-store 等效。 */
  cachePolicy?: string;
  /** 后台编辑时传入读到的版本，以检测并发改动。 */
  revision?: number;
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
  publishedAt: string | null;
  accessMode: AccessMode;
  allowedClientIds: string[] | null;
  externalAccess: ExternalApiAccess | null;
  cachePolicy: string;
  revision: number;
  createdAt: string;
  updatedAt: string;
}

/** 管理端资源摘要，含对象定位和角色配置。 */
export interface ResourceSummary extends ResourceRecord {
  permissions: string[];
}

/** 对外详情，避免透传后端配置和存储对象标识。 */
export interface PublicResourceInfo {
  slug: string;
  displayName: string;
  fileName: string;
  fileSize: number;
  contentType: string;
  description: string;
  versionLabel: string | null;
  sha256: string | null;
  publishedAt: string | null;
  updatedAt: string;
}

export type AccessKind = "public" | "granted" | "forbidden" | "unauthenticated";

export interface AccessDecision {
  allowed: boolean;
  kind: AccessKind;
}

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
