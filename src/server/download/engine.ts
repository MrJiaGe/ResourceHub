// 访问控制完成后才检查内部缓存，回源使用同次发布记录中的对象版本。
import { getBackendRecord, getS3Credentials, NotFoundError } from "../s3/service";
import { headObject, parseObjectETag } from "../s3/client";
import { getResourceBySlug } from "../resources/service";
import { authorizeDownload } from "./access";
import type { Env } from "../types";
import { DOWNLOAD_CACHE_URL, isCacheableSize, type FetchCachedDownload } from "./cache";
import { withS3DownloadDiagnostics } from "./diagnostics";
import {
  fetchPublishedObject, hasObjectCondition, isPublishedResponse, NO_STORE, objectRequestHeaders, objectResponseHeaders,
} from "./object";

type DownloadCacheStatus = "HIT" | "MISS" | "BYPASS";

function jsonError(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status, headers: { "Cache-Control": NO_STORE } });
}

function storageUnavailable(): Response {
  return jsonError(503, "service_unavailable", "存储服务暂时不可用");
}

function contentDisposition(name: string): string {
  const encoded = encodeURIComponent(name.replace(/[\r\n"\\]/g, "_")).replace(/['()*]/g, (c) =>
    `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
  return `attachment; filename*=UTF-8''${encoded}`;
}

function downloadResponse(source: Response, name: string, cacheStatus: DownloadCacheStatus): Response {
  const headers = objectResponseHeaders(source.headers, source.status);
  headers.set("Content-Disposition", contentDisposition(name));
  headers.set("Cache-Control", NO_STORE);
  headers.set("X-ResourceHub-Cache", cacheStatus);
  // 直接复用源流，避免外层逐块转发。条件响应和无效 Range 不返回响应体。
  const body = source.status === 304 || source.status === 416 ? null : source.body;
  return new Response(body, { status: source.status, headers, encodeBody: "manual" });
}

export async function handleDownload(
  env: Env,
  slug: string,
  request: Request,
  fetchImpl: typeof fetch = fetch,
  fetchCached?: FetchCachedDownload,
): Promise<Response> {
  const record = await getResourceBySlug(env.DB, slug);
  if (!record?.published) return jsonError(404, "not_found", "资源不存在");

  const access = await authorizeDownload(env, request, record);
  if (!access.allowed) {
    if (access.kind === "forbidden") return jsonError(403, "forbidden", "无权访问该资源");
    if (request.headers.has("Authorization")) {
      return jsonError(401, "unauthenticated", "请提供有效的 Access Token");
    }
    return new Response(null, {
      status: 302,
      headers: { Location: `/api/v1/auth/login?return_to=${encodeURIComponent(`/d/${slug}`)}`, "Cache-Control": NO_STORE },
    });
  }

  let backend;
  try {
    backend = await getBackendRecord(env.DB, record.backendId);
  } catch (error) {
    if (error instanceof NotFoundError) return storageUnavailable();
    throw error;
  }
  if (!backend.enabled) return storageUnavailable();

  const objectVersion = parseObjectETag(record.objectVersion);
  if (!objectVersion) return storageUnavailable();
  if (request.method === "HEAD") {
    const diagnosticFetch = withS3DownloadDiagnostics(env.DEBUG_MODE, fetchImpl);
    const meta = await headObject(await getS3Credentials(env, backend), record.objectKey, diagnosticFetch, {
      "If-Match": `"${objectVersion}"`,
    });
    if (!meta.ok || objectVersion !== meta.etag) return storageUnavailable();
    const headers = new Headers();
    if (meta.contentType) headers.set("Content-Type", meta.contentType);
    if (meta.size !== undefined) headers.set("Content-Length", String(meta.size));
    if (meta.etag) headers.set("ETag", `"${meta.etag}"`);
    if (meta.lastModified) headers.set("Last-Modified", meta.lastModified);
    return downloadResponse(new Response(null, { headers }), record.fileName, "BYPASS");
  }

  const headers = objectRequestHeaders(request.headers, objectVersion);
  const range = headers.has("Range");
  const origin = () => fetchPublishedObject(env, backend, record.objectKey, objectVersion, headers, fetchImpl);
  let upstream: Response;
  let cacheStatus: DownloadCacheStatus = "BYPASS";
  // 多个 HTTP 前置条件同时存在时，保留由 S3 判定条件与 Range 顺序的行为。
  if (fetchCached && record.cachePolicy === "public" && isCacheableSize(record.fileSize) &&
      !(range && hasObjectCondition(headers))) {
    upstream = await fetchCached({
      slug: record.slug,
      resourceId: record.id,
      resourceRevision: record.revision,
      objectVersion,
      backendId: backend.id,
      backendRevision: backend.revision,
    }, new Request(DOWNLOAD_CACHE_URL, { headers }));
    cacheStatus = upstream.headers.get("CF-Cache-Status") === "HIT" ? "HIT" : "MISS";
    // 冷缓存可能已移除 Range。若回源响应无法缓存，则用原 Range 直读。
    if (range && upstream.status === 200 && upstream.headers.get("Cache-Control") === NO_STORE) {
      await upstream.body?.cancel().catch(() => undefined);
      upstream = await origin();
    }
  } else {
    upstream = await origin();
  }

  if (!isPublishedResponse(upstream, objectVersion, headers)) {
    await upstream.body?.cancel().catch(() => undefined);
    return storageUnavailable();
  }
  if (upstream.status === 416) await upstream.body?.cancel().catch(() => undefined);
  return downloadResponse(upstream, record.fileName, cacheStatus);
}
