// 公开资源路由：详情接口（会话身份尽力解析）与程序化下载 API（Bearer 必需）
import { Hono } from "hono";
import { ConfigError, getAuthConfig } from "../auth/config";
import { authenticateRequest } from "../auth/middleware";
import { getPublicResource } from "../resources/public";
import { getResourceBySlug, getResourcePermissions } from "../resources/service";
import { resolveAccess } from "../resources/access";
import type { AppEnv, AuthUser } from "../types";

export const publicResourceRoute = new Hono<AppEnv>();

// 公开详情接口：公开资源无需身份；受限资源未登录按 404 语义（元数据不可见，已确认 #8）
publicResourceRoute.get("/:slug", async (c) => {
  let result;
  try {
    result = await getPublicResource(c.env.DB, c.req.param("slug"), () => authenticateRequest(c.env, c.req.raw));
  } catch (e) {
    // 配置/服务异常：无法确认身份时不暴露受限资源（fail closed）
    if (e instanceof ConfigError) {
      return c.json({ error: { code: "config_error", message: e.message } }, 503);
    }
    console.error("resource detail auth error:", e);
    return c.json({ error: { code: "service_unavailable", message: "服务暂时不可用" } }, 503);
  }
  if (result.status === "not_found") {
    return c.json({ error: { code: "not_found", message: "资源不存在" } }, 404);
  }
  if (result.status === "forbidden") {
    return c.json({ error: { code: "forbidden", message: "无权访问该资源" } }, 403);
  }
  return c.json({ resource: result.info, access: result.access });
});

// 程序化下载 API（需求第 13 节）：Bearer 验签 + 权限 → 结构化 JSON
publicResourceRoute.post("/:slug/download", async (c) => {
  let cfg;
  try {
    cfg = getAuthConfig(c.env);
  } catch (e) {
    if (e instanceof ConfigError) {
      return c.json({ error: { code: "config_error", message: e.message } }, 503);
    }
    console.error("download api error:", e);
    return c.json({ error: { code: "service_unavailable", message: "服务暂时不可用" } }, 503);
  }

  const authz = c.req.header("Authorization");
  if (!authz?.startsWith("Bearer ")) {
    return c.json(
      {
        error: {
          code: "unauthenticated",
          message: "需要 Access Token：请求头 Authorization: Bearer <token>",
        },
      },
      401,
    );
  }

  let user: AuthUser | null;
  try {
    user = await authenticateRequest(c.env, c.req.raw);
  } catch (e) {
    if (e instanceof ConfigError) {
      return c.json({ error: { code: "config_error", message: e.message } }, 503);
    }
    console.error("download api auth error:", e);
    user = null;
  }
  if (!user) {
    return c.json({ error: { code: "unauthenticated", message: "认证失败：令牌无效或已过期" } }, 401);
  }

  const record = await getResourceBySlug(c.env.DB, c.req.param("slug"));
  if (!record || !record.published) {
    return c.json({ error: { code: "not_found", message: "资源不存在" } }, 404);
  }
  const permissions = await getResourcePermissions(c.env.DB, record.id);
  const access = resolveAccess(permissions, user);
  if (!access.allowed) {
    const status = access.kind === "unauthenticated" ? 401 : 403;
    return c.json({ error: { code: access.kind, message: "无权访问该资源" } }, status);
  }

  return c.json({
    slug: record.slug,
    name: record.displayName,
    fileName: record.fileName,
    fileSize: record.fileSize,
    ...(record.versionLabel ? { version: record.versionLabel } : {}),
    ...(record.sha256 ? { sha256: record.sha256 } : {}),
    downloadUrl: `${cfg.siteUrl}/d/${record.slug}`,
    authRequired: permissions.length > 0,
  });
});
