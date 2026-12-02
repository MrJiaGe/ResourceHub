// 内部下载缓存：Cloudflare Cache API
// 键与用户身份解耦（backendId + objectVersion + objectKey）；仅缓存完整 200；
// Range/条件请求由 cache.match 原生转换；put/match 失败一律降级直通（权限检查已通过为前提）
export const CACHE_INTERNAL_HOST = "cache.resourcehub.internal";
const MAX_CACHEABLE_BYTES = 512 * 1024 * 1024; // 免费套餐单对象缓存上限（TECH-VERIFICATION #8）
const DEFAULT_CACHE_TTL_SECONDS = 86400;

/** 内部缓存键：外部不可达的保留主机名；objectVersion 缺失时用 nover 回退 */
export function buildCacheKey(backendId: string, objectKey: string, objectVersion: string): Request {
  const version = objectVersion && objectVersion.length > 0 ? objectVersion : "nover";
  const url = `https://${CACHE_INTERNAL_HOST}/v1/${backendId}/${version}/${encodeURIComponent(objectKey)}`;
  return new Request(url, { method: "GET" });
}

function cacheTtl(env: { CACHE_TTL?: string }): number {
  const n = Number.parseInt(env.CACHE_TTL ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_CACHE_TTL_SECONDS;
}

/** 完整 200 命中；extraHeaders（如 If-None-Match）由 Cache API 原生处理条件请求；失败降级返回 null */
export async function matchCache(cacheKey: Request, extraHeaders?: Record<string, string>): Promise<Response | null> {
  try {
    const req =
      extraHeaders && Object.keys(extraHeaders).length > 0
        ? new Request(cacheKey.url, { method: "GET", headers: extraHeaders })
        : cacheKey;
    return (await caches.default.match(req)) ?? null;
  } catch {
    return null;
  }
}

/** Range 请求命中：由 Cache API 原生把缓存的完整响应转换为 206 */
export async function matchCacheRange(cacheKey: Request, rangeHeader: string): Promise<Response | null> {
  try {
    const req = new Request(cacheKey.url, { method: "GET", headers: { Range: rangeHeader } });
    return (await caches.default.match(req)) ?? null;
  } catch {
    return null;
  }
}

/**
 * 写入缓存：上游完整 200 且大小 ≤512MB（以 Content-Length 为准，缺失视为不可缓存）时，
 * tee 一份 body 构造"干净"存储副本（仅元数据头 + 存储级 TTL）；put 失败静默忽略。
 * 返回值供调用方决定客户端响应流（tee 的另一份）。
 */
export async function putCache(
  cacheKey: Request,
  upstream: Response,
  env: { CACHE_TTL?: string },
): Promise<void> {
  try {
    const contentLength = upstream.headers.get("content-length");
    const size = contentLength ? Number.parseInt(contentLength, 10) : NaN;
    if (!Number.isFinite(size) || size < 0 || size > MAX_CACHEABLE_BYTES || !upstream.body) {
      return;
    }
    const stored = new Response(upstream.body, {
      status: 200,
      headers: {
        ...(upstream.headers.get("content-type") ? { "Content-Type": upstream.headers.get("content-type")! } : {}),
        "Content-Length": String(size),
        ...(upstream.headers.get("etag") ? { ETag: upstream.headers.get("etag")! } : {}),
        ...(upstream.headers.get("last-modified") ? { "Last-Modified": upstream.headers.get("last-modified")! } : {}),
        "Cache-Control": `public, max-age=${cacheTtl(env)}`,
      },
    });
    await caches.default.put(cacheKey, stored);
  } catch {
    // 缓存写入失败：客户端流已在调用方 tee，直通不受影响
  }
}
