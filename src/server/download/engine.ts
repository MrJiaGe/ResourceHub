// 访问控制完成后才检查内部缓存，回源使用同次发布记录中的对象版本。
import { authenticateRequest, readBearerToken } from "../auth/middleware";
import { getAuthConfig } from "../auth/config";
import { getBackendRecord, getS3Credentials, NotFoundError } from "../s3/service";
import { getObject, headObject, parseObjectETag } from "../s3/client";
import { getResourceBySlug } from "../resources/service";
import { resolveAccess } from "../resources/access";
import type { Env } from "../types";
import { buildCacheKey, matchCache, matchCacheRange, streamWithCache } from "./cache";

const NO_STORE = "private, no-store";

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

function downloadHeaders(source: Headers, name: string, status: number): Headers {
  const headers = new Headers({ "Content-Disposition": contentDisposition(name), "Cache-Control": NO_STORE });
  for (const key of ["content-type", "content-length", "content-encoding", "etag", "last-modified", "content-range", "accept-ranges"]) {
    if ((status === 304 || status === 416) && ["content-length", "content-type", "content-encoding"].includes(key)) continue;
    const value = source.get(key);
    if (value) headers.set(key, value);
  }
  return headers;
}

function downloadResponse(source: Response, name: string, body = source.body): Response {
  return new Response(body, { status: source.status, headers: downloadHeaders(source.headers, name, source.status), encodeBody: "manual" });
}

export async function handleDownload(
  env: Env,
  slug: string,
  request: Request,
  fetchImpl: typeof fetch = fetch,
  waitUntil?: (promise: Promise<unknown>) => void,
): Promise<Response> {
  const record = await getResourceBySlug(env.DB, slug);
  if (!record?.published) return jsonError(404, "not_found", "资源不存在");

  const user = record.accessMode === "restricted" ? await authenticateRequest(env, request) : null;
  // 跨 appid 校验需要本平台应用标识；authenticateRequest 成功即 OIDC 配置已验证
  const ownClientId = user ? getAuthConfig(env).clientId : undefined;
  const access = resolveAccess(record, user, ownClientId);
  if (!access.allowed) {
    if (access.kind === "forbidden") return jsonError(403, "forbidden", "无权访问该资源");
    if (readBearerToken(request) !== null || request.headers.has("Authorization")) {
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
  const validator = `"${objectVersion}"`;
  const constraints = { "If-Match": validator };
  const backToOrigin = () => getS3Credentials(env, backend);
  if (request.method === "HEAD") {
    const meta = await headObject(await backToOrigin(), record.objectKey, fetchImpl, constraints);
    if (!meta.ok || objectVersion !== meta.etag) return storageUnavailable();
    const headers = new Headers();
    if (meta.contentType) headers.set("Content-Type", meta.contentType);
    if (meta.size !== undefined) headers.set("Content-Length", String(meta.size));
    if (meta.etag) headers.set("ETag", `"${meta.etag}"`);
    if (meta.lastModified) headers.set("Last-Modified", meta.lastModified);
    return new Response(null, { headers: downloadHeaders(headers, record.fileName, 200) });
  }

  const ifRange = request.headers.get("If-Range");
  const range = ifRange === null || ifRange === validator ? request.headers.get("Range") : null;
  const conditional: Record<string, string> = {};
  for (const name of ["If-None-Match", "If-Modified-Since"]) {
    const value = request.headers.get(name);
    if (value) conditional[name] = value;
  }
  const hasCondition = Object.keys(conditional).length > 0;
  const key = record.cachePolicy === "public"
    ? buildCacheKey(backend.id, record.objectKey, objectVersion, String(backend.revision)) : null;
  if (key) {
    // Range 与普通条件同时出现时走同一次回源，确保条件先于部分响应处理。
    const cached = range
      ? (hasCondition ? null : await matchCacheRange(key, range))
      : await matchCache(key, hasCondition ? conditional : undefined);
    if (cached) return downloadResponse(cached, record.fileName);
  }

  const upstream = await getObject(await backToOrigin(), record.objectKey, fetchImpl, {
    ...constraints,
    ...conditional,
    ...(range ? { Range: range } : {}),
  });

  if ((hasCondition && upstream.status === 304) || (range && upstream.status === 416)) {
    await upstream.body?.cancel().catch(() => undefined);
    return downloadResponse(upstream, record.fileName, null);
  }
  if ((upstream.status !== 200 && !(range && upstream.status === 206)) ||
      objectVersion !== parseObjectETag(upstream.headers.get("etag"))) {
    await upstream.body?.cancel().catch(() => undefined);
    return storageUnavailable();
  }

  const body = key && waitUntil && !range
    ? streamWithCache(upstream, key, env, waitUntil)
    : upstream.body;
  return downloadResponse(upstream, record.fileName, body);
}
