// Cloudflare 内部缓存仅接收已授权、已确认版本的完整 200 响应。
export const CACHE_INTERNAL_HOST = "cache.resourcehub.internal";
const MAX_CACHEABLE_BYTES = 512 * 1024 * 1024;
const MAX_PENDING_CACHE_CHUNK = 1024 * 1024;
const DEFAULT_CACHE_TTL_SECONDS = 86400;

export function buildCacheKey(backendId: string, objectKey: string, objectVersion: string, backendRevision = ""): Request {
  const parts = [backendId, backendRevision, objectVersion, objectKey].map((part) => encodeURIComponent(`:${part}`));
  return new Request(`https://${CACHE_INTERNAL_HOST}/v2/${parts.join("/")}`);
}

function cacheTtl(env: { CACHE_TTL?: string }): number {
  const n = Number(env.CACHE_TTL);
  return Number.isSafeInteger(n) && n > 0 ? n : DEFAULT_CACHE_TTL_SECONDS;
}

export async function matchCache(cacheKey: Request, extraHeaders?: Record<string, string>): Promise<Response | null> {
  try {
    const req = extraHeaders ? new Request(cacheKey.url, { headers: extraHeaders }) : cacheKey;
    return (await caches.default.match(req)) ?? null;
  } catch {
    return null;
  }
}

export function matchCacheRange(cacheKey: Request, rangeHeader: string): Promise<Response | null> {
  return matchCache(cacheKey, { Range: rangeHeader });
}

function cacheableLength(upstream: Response): number | null {
  const header = upstream.headers.get("content-length");
  if (upstream.status !== 200 || !upstream.body || !header || !/^\d+$/.test(header) ||
      upstream.headers.has("content-encoding") || upstream.headers.has("set-cookie")) return null;
  const size = Number(header);
  return Number.isSafeInteger(size) && size <= MAX_CACHEABLE_BYTES ? size : null;
}

export async function putCache(cacheKey: Request, upstream: Response, env: { CACHE_TTL?: string }): Promise<void> {
  const size = cacheableLength(upstream);
  if (size === null) return;
  const headers = new Headers({
    "Content-Length": String(size),
    "Cache-Control": `public, max-age=${cacheTtl(env)}`,
  });
  for (const name of ["content-type", "etag", "last-modified"]) {
    const value = upstream.headers.get(name);
    if (value) headers.set(name, value);
  }
  try {
    await caches.default.put(cacheKey, new Response(upstream.body, { headers }));
  } catch {
    // 缓存不可用时仍继续向客户端传输。
  }
}

/** 限长转发。缓存一路至多等待一个数据块，跟不上时放弃本次写缓存。 */
export function streamWithCache(
  upstream: Response,
  cacheKey: Request,
  env: { CACHE_TTL?: string },
  waitUntil: (promise: Promise<unknown>) => void,
): ReadableStream | null {
  const size = cacheableLength(upstream);
  if (size === null || size === 0 || !upstream.body) return upstream.body;

  const output = new FixedLengthStream(size);
  const mirror = new FixedLengthStream(size);
  const cacheWriter = mirror.writable.getWriter();
  let cacheActive = true;
  let pendingWrite: Promise<void> | undefined;

  const stopCache = () => {
    if (!cacheActive) return;
    cacheActive = false;
    void cacheWriter.abort().catch(() => undefined);
  };

  const caching = putCache(cacheKey, new Response(mirror.readable, { headers: upstream.headers }), env).finally(() => {
    stopCache();
    if (!mirror.readable.locked) void mirror.readable.cancel().catch(() => undefined);
  });

  const reader = upstream.body.getReader();
  const clientWriter = output.writable.getWriter();
  const transfer = (async () => {
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (cacheActive) {
          if (pendingWrite || value.byteLength > MAX_PENDING_CACHE_CHUNK) {
            stopCache();
          } else {
            pendingWrite = cacheWriter.write(value).catch(stopCache).finally(() => { pendingWrite = undefined; });
          }
        }
        await clientWriter.write(value);
      }
      if (cacheActive) void cacheWriter.close().catch(stopCache);
      await clientWriter.close();
    } catch (error) {
      stopCache();
      void reader.cancel(error).catch(() => undefined);
      void clientWriter.abort(error).catch(() => undefined);
    } finally {
      reader.releaseLock();
    }
  })();
  waitUntil(Promise.all([transfer, caching]));
  return output.readable;
}
