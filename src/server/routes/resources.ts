import { Hono } from "hono";
import { ConfigError, getAuthConfig } from "../auth/config";
import { authenticateRequest, readBearerToken, serviceErrorResponse, unauthenticated } from "../auth/middleware";
import { authorizeDownload } from "../download/access";
import { getPublicResource } from "../resources/public";
import { getResourceBySlug } from "../resources/service";
import { parseObjectETag } from "../s3/client";
import { isBackendEnabled } from "../s3/service";
import type { AppEnv } from "../types";

export const publicResourceRoute = new Hono<AppEnv>();

publicResourceRoute.use("*", async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  await next();
});

publicResourceRoute.get("/:slug", async (c) => {
  const result = await getPublicResource(c.env.DB, c.req.param("slug"),
    () => authenticateRequest(c.env, c.req.raw),
    // authenticateRequest 成功时配置已验证；详情接口的跨 appid 判定需要本平台应用标识
    () => getAuthConfig(c.env).clientId,
  ).catch((error: unknown) => {
    if (!(error instanceof ConfigError)) console.error("resource detail error:", error);
    return { status: "unavailable" } as const;
  });
  if (result.status === "not_found") {
    return c.json({ error: { code: "not_found", message: "资源不存在" } }, 404);
  }
  if (result.status === "forbidden") {
    return c.json({ error: { code: "forbidden", message: "无权访问该资源" } }, 403);
  }
  if (result.status === "unavailable") {
    return c.json({ error: { code: "service_unavailable", message: "资源暂时不可用" } }, 503);
  }
  return c.json({ resource: result.info, access: result.access });
});

/** 验证 Bearer 并返回 Worker 永久地址。访问地址时重新授权。 */
publicResourceRoute.post("/:slug/download", async (c) => {
  if (!readBearerToken(c.req.raw)) return unauthenticated(c, true);
  const record = await getResourceBySlug(c.env.DB, c.req.param("slug"));
  let access;
  try {
    access = await authorizeDownload(c.env, c.req.raw, record?.published ? record : null);
  } catch (error) {
    return serviceErrorResponse(c, error);
  }
  if (access.kind === "unauthenticated") return unauthenticated(c, true);
  if (!record?.published) {
    return c.json({ error: { code: "not_found", message: "资源不存在" } }, 404);
  }
  if (!access.allowed) {
    return c.json({ error: { code: "forbidden", message: "无权访问该资源" } }, 403);
  }
  if (!parseObjectETag(record.objectVersion) || !(await isBackendEnabled(c.env.DB, record.backendId))) {
    return c.json({ error: { code: "service_unavailable", message: "资源暂时不可用" } }, 503);
  }
  return c.json({
    slug: record.slug,
    name: record.displayName,
    fileName: record.fileName,
    fileSize: record.fileSize,
    ...(record.versionLabel ? { version: record.versionLabel } : {}),
    ...(record.sha256 ? { sha256: record.sha256 } : {}),
    downloadUrl: `${getAuthConfig(c.env).siteUrl}/d/${record.slug}`,
    authRequired: record.accessMode === "restricted",
  });
});
