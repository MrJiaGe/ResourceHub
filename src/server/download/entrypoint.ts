import { WorkerEntrypoint } from "cloudflare:workers";
import { getResourceBySlug } from "../resources/service";
import { parseObjectETag } from "../s3/client";
import { getBackendRecord, NotFoundError } from "../s3/service";
import type { Env } from "../types";
import { cacheDownloadResponse, type DownloadCacheSnapshot } from "./cache";
import { fetchPublishedObject, isPublishedResponse, NO_STORE, objectRequestHeaders } from "./object";

function unavailable(): Response {
  return new Response(null, { status: 503, headers: { "Cache-Control": NO_STORE } });
}

/** 冷缓存回源。再次核对已授权快照，避免并发编辑后的新对象写到旧缓存键。 */
export async function serveCachedDownload(
  env: Env, snapshot: DownloadCacheSnapshot, request: Request, fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  if (!snapshot?.slug || request.method !== "GET") return unavailable();
  const record = await getResourceBySlug(env.DB, snapshot.slug);
  if (!record?.published || record.cachePolicy !== "public" || record.id !== snapshot.resourceId ||
      record.revision !== snapshot.resourceRevision || record.backendId !== snapshot.backendId) return unavailable();

  const version = parseObjectETag(record.objectVersion);
  if (!version || version !== snapshot.objectVersion) return unavailable();
  const backend = await getBackendRecord(env.DB, record.backendId).catch((error: unknown) => {
    if (error instanceof NotFoundError) return null;
    throw error;
  });
  if (!backend?.enabled || backend.revision !== snapshot.backendRevision) return unavailable();

  const headers = objectRequestHeaders(request.headers, version);
  const upstream = await fetchPublishedObject(env, backend, record.objectKey, version, headers, fetchImpl);
  if (!isPublishedResponse(upstream, version, headers)) {
    await upstream.body?.cancel().catch(() => undefined);
    return unavailable();
  }
  if (upstream.status === 416) await upstream.body?.cancel().catch(() => undefined);
  return cacheDownloadResponse(upstream, env.CACHE_TTL);
}

/** 内部文件入口，仅通过主入口的 ctx.exports 服务绑定调用。 */
export class DownloadCache extends WorkerEntrypoint<Env, DownloadCacheSnapshot> {
  fetch(request: Request): Promise<Response> {
    return serveCachedDownload(this.env, this.ctx.props, request);
  }
}
