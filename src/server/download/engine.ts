// 下载引擎：严格按 ARCHITECTURE.md 流水线顺序执行；任何异常拒绝（fail closed）
// 阶段 5：Cloudflare Cache API 内部共享缓存（身份解耦键控）+ Range/条件请求
import { ConfigError } from "../auth/config";
import { authenticateRequest } from "../auth/middleware";
import { getBackendRecord } from "../s3/service";
import { decryptSecret } from "../s3/crypto";
import { getObject, headObject } from "../s3/client";
import { getResourceBySlug, getResourcePermissions } from "../resources/service";
import { resolveAccess } from "../resources/access";
import { buildCacheKey, matchCache, matchCacheRange, putCache } from "./cache";
import type { AuthUser, Env } from "../types";

function jsonError(status: number, code: string, message: string): Response {
  return Response.json({ error: { code, message } }, { status });
}

function sanitizeFilename(name: string): string {
  // Content-Disposition 仅使用 RFC 5987 编码，避免路径与编码注入
  return encodeURIComponent(name.replace(/[\r\n"\\]/g, "_"));
}

export async function handleDownload(
  env: Env,
  slug: string,
  request: Request,
  fetchImpl: typeof fetch = fetch,
): Promise<Response> {
  // 请求是否携带 Bearer 头（区分 API 客户端与浏览器，用于受限资源未登录时的响应形态）
  const hasBearerHeader = request.headers.get("Authorization")?.startsWith("Bearer ") ?? false;

  // 1. 查资源记录；未找到/未发布统一 404（防枚举）
  const record = await getResourceBySlug(env.DB, slug);
  if (!record || !record.published) {
    return jsonError(404, "not_found", "资源不存在");
  }

  // 2. 检查存储后端状态
  let backend;
  try {
    backend = await getBackendRecord(env.DB, record.backendId);
  } catch {
    return jsonError(503, "service_unavailable", "存储服务暂时不可用");
  }
  if (!backend.enabled) {
    return jsonError(503, "service_unavailable", "存储服务暂时不可用");
  }

  // 3. 鉴权（仅受限资源需要）
  const permissions = await getResourcePermissions(env.DB, record.id);
  let user: AuthUser | null = null;
  let authFailed = false;
  if (permissions.length > 0) {
    try {
      user = await authenticateRequest(env, request);
    } catch (e) {
      if (e instanceof ConfigError) throw e;
      // 认证过程服务异常按未认证处理（不泄露细节）
      console.error("download auth error:", e);
      user = null;
    }
    // API 客户端（显式携带 Bearer）认证失败 → 401；浏览器 → 302 引导登录
    if (hasBearerHeader && !user) {
      authFailed = true;
    }
  }

  // 4. 权限判定（无权限行=公开；任意角色 OR；管理员自动放行）
  const isRestricted = permissions.length > 0;
  const access = resolveAccess(permissions, user);
  if (!access.allowed) {
    if (access.kind === "forbidden") {
      return jsonError(403, "forbidden", "无权访问该资源");
    }
    if (authFailed) {
      return jsonError(401, "unauthenticated", "认证失败：请提供有效的 Access Token");
    }
    // 浏览器未登录：302 引导登录（相对路径 + return_to，登录路由内有白名单校验）
    return new Response(null, {
      status: 302,
      headers: {
        Location: `/api/v1/auth/login?return_to=${encodeURIComponent(`/d/${slug}`)}`,
      },
    });
  }

  // 5. 解密凭据并签名访问 S3
  let secretAccessKey: string;
  try {
    secretAccessKey = await decryptSecret(env, backend.secretEncrypted);
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    console.error("download credential error:", e);
    return jsonError(503, "service_unavailable", "存储服务暂时不可用");
  }
  const credentials = {
    endpoint: backend.endpoint,
    region: backend.region,
    bucket: backend.bucket,
    pathStyle: backend.pathStyle,
    accessKeyId: backend.accessKeyId,
    secretAccessKey,
  };

  // 客户端 Cache-Control 策略：受限资源恒定禁缓存（需求 14.2）；公开资源按 cache_policy
  const clientCacheControl = isRestricted
    ? "private, no-store"
    : clientCacheControlFor(record.cachePolicy);
  const disposition = `attachment; filename*=UTF-8''${sanitizeFilename(record.fileName)}`;

  /** 从上游/缓存头构造客户端响应头：白名单透传 + 固定覆写 */
  const wrapHeaders = (source: Headers): Headers => {
    const h = new Headers();
    for (const name of ["content-type", "content-length", "etag", "last-modified", "content-range", "accept-ranges"]) {
      const v = source.get(name);
      if (v) h.set(name, v);
    }
    h.set("Content-Disposition", disposition);
    h.set("Cache-Control", clientCacheControl);
    return h;
  };

  // HEAD：仅返回元数据头，不传输 body
  if (request.method === "HEAD") {
    const meta = await headObject(credentials, record.objectKey, fetchImpl);
    if (!meta.ok) {
      return jsonError(503, "service_unavailable", "存储服务暂时不可用");
    }
    const headers = new Headers();
    if (meta.contentType) headers.set("Content-Type", meta.contentType);
    if (meta.size !== undefined) headers.set("Content-Length", String(meta.size));
    if (meta.etag) headers.set("ETag", `"${meta.etag}"`);
    if (meta.lastModified) headers.set("Last-Modified", meta.lastModified);
    return new Response(null, { status: 200, headers: wrapHeaders(headers) });
  }

  // 条件请求头（仅全量请求参与缓存条件匹配；直通时透传上游）
  const conditional: Record<string, string> = {};
  for (const name of ["if-none-match", "if-modified-since"]) {
    const v = request.headers.get(name);
    if (v) conditional[name] = v;
  }
  const hasConditional = Object.keys(conditional).length > 0;

  // 5-6. 内部缓存与 SigV4 直通（键与用户身份解耦；仅完整 200 入缓存）
  const cacheKey = buildCacheKey(backend.id, record.objectKey, record.objectVersion);
  const rangeHeader = request.headers.get("Range");

  if (!rangeHeader) {
    // 全量请求：先查内部缓存（If-* 由 Cache API 原生处理 → 304）
    const cached = await matchCache(cacheKey, hasConditional ? conditional : undefined);
    if (cached) {
      return new Response(cached.body, { status: cached.status, headers: wrapHeaders(cached.headers) });
    }

    // 未命中：SigV4 直通（条件头透传上游）
    const upstream = await getObject(credentials, record.objectKey, fetchImpl, hasConditional ? conditional : undefined);
    if (upstream.status === 304) {
      await upstream.body?.cancel().catch(() => undefined);
      return new Response(null, { status: 304, headers: wrapHeaders(upstream.headers) });
    }
    if (!(upstream.status >= 200 && upstream.status < 300)) {
      // 剥离 S3 错误体，避免泄露存储信息（需求第 11 节）
      await upstream.body?.cancel().catch(() => undefined);
      return jsonError(503, "service_unavailable", "存储服务暂时不可用");
    }

    // tee：一份给客户端，一份写缓存（>512MB 或无 Content-Length 时 putCache 内部跳过）
    let clientBody: ReadableStream<Uint8Array> | null = upstream.body;
    if (upstream.body) {
      const [toClient, toCache] = upstream.body.tee();
      clientBody = toClient;
      await putCache(cacheKey, new Response(toCache, { status: 200, headers: upstream.headers }), env);
    }
    return new Response(clientBody, { status: 200, headers: wrapHeaders(upstream.headers) });
  }

  // Range 请求：优先由缓存转换 206（官方支持），未命中直通上游
  const cachedRange = await matchCacheRange(cacheKey, rangeHeader);
  if (cachedRange) {
    return new Response(cachedRange.body, { status: cachedRange.status, headers: wrapHeaders(cachedRange.headers) });
  }

  const upstream = await getObject(credentials, record.objectKey, fetchImpl, { Range: rangeHeader });
  if (upstream.status === 416) {
    // Range Not Satisfiable：透传状态与 Content-Range，剥离 S3 XML 错误体
    await upstream.body?.cancel().catch(() => undefined);
    return new Response(null, { status: 416, headers: wrapHeaders(upstream.headers) });
  }
  if (!(upstream.status >= 200 && upstream.status < 300)) {
    await upstream.body?.cancel().catch(() => undefined);
    return jsonError(503, "service_unavailable", "存储服务暂时不可用");
  }
  // 206（或上游忽略 Range 返回 200 兜底）直通，不写缓存（cache.put 拒绝 206）
  return new Response(upstream.body, { status: upstream.status, headers: wrapHeaders(upstream.headers) });
}

/** 公开资源 cache_policy → 客户端 Cache-Control（受限资源不经过此函数） */
function clientCacheControlFor(policy: string): string {
  if (policy === "public") return "public, max-age=300";
  // no-store / private-no-store（存量值）及其他未知值一律禁缓存（保守）
  return "private, no-store";
}
