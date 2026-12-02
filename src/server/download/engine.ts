// 下载引擎：严格按 ARCHITECTURE.md 流水线顺序执行；任何异常拒绝（fail closed）
// 阶段 4 实现到 SigV4 直通流式代理；缓存与 Range/206/416 由阶段 5 引入
import { ConfigError } from "../auth/config";
import { authenticateRequest } from "../auth/middleware";
import { getBackendRecord } from "../s3/service";
import { decryptSecret } from "../s3/crypto";
import { getObject, headObject } from "../s3/client";
import { getResourceBySlug, getResourcePermissions } from "../resources/service";
import { resolveAccess } from "../resources/access";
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

  const baseHeaders = new Headers();
  baseHeaders.set("Content-Disposition", `attachment; filename*=UTF-8''${sanitizeFilename(record.fileName)}`);
  // 阶段 5 引入缓存策略字段；在此之前统一 private, no-store 防止中间层缓存绕过鉴权
  baseHeaders.set("Cache-Control", "private, no-store");

  // HEAD：仅返回元数据头，不传输 body
  if (request.method === "HEAD") {
    const meta = await headObject(credentials, record.objectKey, fetchImpl);
    if (!meta.ok) {
      return jsonError(503, "service_unavailable", "存储服务暂时不可用");
    }
    if (meta.contentType) baseHeaders.set("Content-Type", meta.contentType);
    if (meta.size !== undefined) baseHeaders.set("Content-Length", String(meta.size));
    if (meta.etag) baseHeaders.set("ETag", `"${meta.etag}"`);
    if (meta.lastModified) baseHeaders.set("Last-Modified", meta.lastModified);
    return new Response(null, { status: 200, headers: baseHeaders });
  }

  // 6. 流式透传（不整读入内存）
  const upstream = await getObject(credentials, record.objectKey, fetchImpl);
  if (!(upstream.status >= 200 && upstream.status < 300)) {
    // 剥离 S3 错误体，避免泄露存储信息（需求第 11 节）
    await upstream.body?.cancel().catch(() => undefined);
    return jsonError(503, "service_unavailable", "存储服务暂时不可用");
  }
  const contentType = upstream.headers.get("content-type");
  const contentLength = upstream.headers.get("content-length");
  const etag = upstream.headers.get("etag");
  const lastModified = upstream.headers.get("last-modified");
  if (contentType) baseHeaders.set("Content-Type", contentType);
  if (contentLength) baseHeaders.set("Content-Length", contentLength);
  if (etag) baseHeaders.set("ETag", etag);
  if (lastModified) baseHeaders.set("Last-Modified", lastModified);

  return new Response(upstream.body, { status: 200, headers: baseHeaders });
}
