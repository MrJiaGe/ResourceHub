import { NO_STORE, objectResponseBody, objectResponseHeaders } from "./object";

// Worker 内部请求的 URL 与绑定属性共同构成 Cloudflare 缓存键。
export const DOWNLOAD_CACHE_URL = "https://download.resourcehub.internal/v1/file";
const MAX_CACHEABLE_BYTES = 512 * 1024 * 1024;
const DEFAULT_CACHE_TTL_SECONDS = 86_400;

/** 绑定属性只能由通过鉴权的主入口构造，不携带请求凭据或真实存储位置。 */
export interface DownloadCacheSnapshot {
  slug: string;
  resourceId: string;
  resourceRevision: number;
  objectVersion: string;
  backendId: string;
  backendRevision: number;
}

export type FetchCachedDownload = (snapshot: DownloadCacheSnapshot, request: Request) => Promise<Response>;

export function isCacheableSize(size: number): boolean {
  return Number.isSafeInteger(size) && size > 0 && size <= MAX_CACHEABLE_BYTES;
}

/** 只允许 Cloudflare 保存符合条件的完整对象，并重新构造可缓存响应头。 */
export function cacheDownloadResponse(upstream: Response, configuredTtl?: string): Response {
  const length = upstream.headers.get("Content-Length");
  const canStore = upstream.status === 200 && upstream.body && length && /^\d+$/.test(length) &&
    isCacheableSize(Number(length)) && !upstream.headers.has("Content-Encoding") &&
    !upstream.headers.has("Set-Cookie") && !upstream.headers.has("Content-Range");
  const ttl = Number(configuredTtl);
  const headers = objectResponseHeaders(upstream.headers, upstream.status);
  headers.set("Cache-Control", canStore
    ? `public, max-age=${Number.isSafeInteger(ttl) && ttl > 0 ? ttl : DEFAULT_CACHE_TTL_SECONDS}, must-revalidate`
    : NO_STORE);
  return new Response(objectResponseBody(upstream), { status: upstream.status, headers, encodeBody: "manual" });
}
