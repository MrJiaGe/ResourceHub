// 管理路由：S3 后端 CRUD 与连接测试；全部经独立服务端管理员校验（requireAnyAuth + requireAdmin）
import { Hono } from "hono";
import type { Context } from "hono";
import { ConfigError } from "../auth/config";
import { createAccessTemplate, deleteAccessTemplate, listAccessTemplates } from "../resources/access-templates";
import { requireAdmin, requireAnyAuth, readBearerToken } from "../auth/middleware";
import { isTrustedBrowserOrigin } from "../auth/browser";
import {
  ConflictError,
  createBackend,
  deleteBackend,
  getBackendSummary,
  listBackends,
  NotFoundError,
  setBackendEnabled,
  testBackend,
  updateBackend,
} from "../s3/service";
import {
  deleteResource,
  listResources,
  publishResource,
  setResourcePublished,
  updateResource,
} from "../resources/service";
import type { ResourceInput } from "../resources/types";
import { ValidationError } from "../s3/url";
import type { AppEnv } from "../types";

export const adminRoute = new Hono<AppEnv>();

// 所有管理路由统一叠加：任一身份认证（会话或 Bearer）+ 管理员角色
adminRoute.use("*", requireAnyAuth(), requireAdmin(), async (c, next) => {
  c.header("Cache-Control", "private, no-store");
  const readOnly = ["GET", "HEAD", "OPTIONS"].includes(c.req.method);
  if (!readOnly && !readBearerToken(c.req.raw) && !isTrustedBrowserOrigin(c.env.SITE_URL, c.req.raw)) {
    return c.json({ error: { code: "forbidden", message: "请求来源校验失败" } }, 403);
  }
  await next();
});

function errorResponse(c: Context<AppEnv>, e: unknown): Response {
  if (e instanceof ValidationError) {
    return c.json({ error: { code: "invalid_request", message: e.message } }, 400);
  }
  if (e instanceof ConflictError) {
    return c.json({ error: { code: "conflict", message: e.message } }, 409);
  }
  if (e instanceof NotFoundError) {
    return c.json({ error: { code: "not_found", message: e.message } }, 404);
  }
  if (e instanceof ConfigError) {
    return c.json({ error: { code: "config_error", message: e.message } }, 503);
  }
  // 不回显内部细节（可能含 S3 地址/凭据线索）
  console.error("admin route error:", e);
  return c.json({ error: { code: "service_unavailable", message: "服务暂时不可用" } }, 503);
}

async function parseJsonBody(c: Context<AppEnv>): Promise<Record<string, unknown> | null> {
  const mediaType = c.req.header("Content-Type")?.split(";", 1)[0].trim().toLowerCase();
  if (mediaType !== "application/json") return null;
  try {
    const body = await c.req.json();
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** 提取创建与编辑共用的字段，由资源服务执行运行时校验。 */
function readResourceInput(body: Record<string, unknown>): ResourceInput {
  return {
    slug: body.slug as string,
    displayName: body.displayName as string,
    fileName: body.fileName as string | undefined,
    description: body.description as string | undefined,
    backendId: body.backendId as string,
    objectKey: body.objectKey as string,
    versionLabel: body.versionLabel as string | undefined,
    sha256: body.sha256 as string | undefined,
    permissions: body.permissions as string[],
    allowedClientIds: body.allowedClientIds as string[] | null | undefined,
    externalAccess: body.externalAccess as ResourceInput["externalAccess"],
    cachePolicy: body.cachePolicy as string | undefined,
  };
}

// 列表：永不返回 Secret
adminRoute.get("/backends", async (c) => {
  try {
    return c.json({ backends: await listBackends(c.env.DB) });
  } catch (e) {
    return errorResponse(c, e);
  }
});

// 新增
adminRoute.post("/backends", async (c) => {
  const body = await parseJsonBody(c);
  if (!body) return errorResponse(c, new ValidationError("请求体不是合法 JSON 对象"));
  try {
    const summary = await createBackend(c.env.DB, c.env, {
      name: body.name as string,
      endpoint: body.endpoint as string,
      region: body.region as string,
      bucket: body.bucket as string,
      accessKeyId: body.accessKeyId as string,
      secretAccessKey: body.secretAccessKey as string | undefined,
      pathStyle: body.pathStyle as boolean,
      enabled: body.enabled as boolean | undefined,
    });
    return c.json({ backend: summary }, 201);
  } catch (e) {
    return errorResponse(c, e);
  }
});

// 查询单个
adminRoute.get("/backends/:id", async (c) => {
  try {
    return c.json({ backend: await getBackendSummary(c.env.DB, c.req.param("id")) });
  } catch (e) {
    return errorResponse(c, e);
  }
});

// 修改（secret 省略 = 保留现有凭据）
adminRoute.put("/backends/:id", async (c) => {
  const body = await parseJsonBody(c);
  if (!body) return errorResponse(c, new ValidationError("请求体不是合法 JSON 对象"));
  try {
    const summary = await updateBackend(c.env.DB, c.env, c.req.param("id"), {
      name: body.name as string,
      endpoint: body.endpoint as string,
      region: body.region as string,
      bucket: body.bucket as string,
      accessKeyId: body.accessKeyId as string,
      secretAccessKey: body.secretAccessKey as string | undefined,
      pathStyle: body.pathStyle as boolean,
      enabled: body.enabled as boolean | undefined,
    });
    return c.json({ backend: summary });
  } catch (e) {
    return errorResponse(c, e);
  }
});

// 连接测试：无论成败均返回 200 + { ok, message }（失败信息通用化）
adminRoute.post("/backends/:id/test", async (c) => {
  try {
    const result = await testBackend(c.env.DB, c.env, c.req.param("id"));
    return c.json({ result });
  } catch (e) {
    return errorResponse(c, e);
  }
});

// 启用/停用
adminRoute.patch("/backends/:id/enabled", async (c) => {
  const body = await parseJsonBody(c);
  if (!body || typeof body.enabled !== "boolean") {
    return errorResponse(c, new ValidationError("请求体需包含布尔字段 enabled"));
  }
  try {
    return c.json({ backend: await setBackendEnabled(c.env.DB, c.req.param("id"), body.enabled) });
  } catch (e) {
    return errorResponse(c, e);
  }
});

// 删除：存在资源引用时 409
adminRoute.delete("/backends/:id", async (c) => {
  try {
    await deleteBackend(c.env.DB, c.req.param("id"));
    return c.json({ deleted: true });
  } catch (e) {
    return errorResponse(c, e);
  }
});

// ---- 应用 API 授权模板 ----

adminRoute.get("/access-templates", async (c) => {
  try {
    return c.json({ templates: await listAccessTemplates(c.env.DB) });
  } catch (error) {
    return errorResponse(c, error);
  }
});

adminRoute.post("/access-templates", async (c) => {
  const body = await parseJsonBody(c);
  if (!body) return errorResponse(c, new ValidationError("请求体不是合法 JSON 对象"));
  try {
    return c.json({ template: await createAccessTemplate(c.env.DB, body, c.env.OIDC_AUDIENCE) }, 201);
  } catch (error) {
    return errorResponse(c, error);
  }
});

adminRoute.delete("/access-templates/:id", async (c) => {
  try {
    await deleteAccessTemplate(c.env.DB, c.req.param("id"));
    return c.json({ deleted: true });
  } catch (error) {
    return errorResponse(c, error);
  }
});

// ---- 资源管理 ----

// 列表（分页）
adminRoute.get("/resources", async (c) => {
  const limitParam = Number.parseInt(c.req.query("limit") ?? "20", 10);
  const offsetParam = Number.parseInt(c.req.query("offset") ?? "0", 10);
  const limit = Number.isFinite(limitParam) && limitParam > 0 && limitParam <= 100 ? limitParam : 20;
  const offset = Number.isFinite(offsetParam) && offsetParam >= 0 ? offsetParam : 0;
  try {
    return c.json({ resources: await listResources(c.env.DB, limit, offset) });
  } catch (e) {
    return errorResponse(c, e);
  }
});

// 发布（仅发布已存在的 S3 对象；HeadObject 采集元数据，失败中止）
adminRoute.post("/resources", async (c) => {
  const body = await parseJsonBody(c);
  if (!body) return errorResponse(c, new ValidationError("请求体不是合法 JSON 对象"));
  try {
    const summary = await publishResource(
      c.env.DB,
      c.env,
      {
        ...readResourceInput(body),
        published: body.published as boolean | undefined,
      },
    );
    return c.json({ resource: summary }, 201);
  } catch (e) {
    return errorResponse(c, e);
  }
});

// 编辑时重新采集对象元数据，权限与元数据一起提交。
adminRoute.put("/resources/:id", async (c) => {
  const body = await parseJsonBody(c);
  if (!body) return errorResponse(c, new ValidationError("请求体不是合法 JSON 对象"));
  try {
    const summary = await updateResource(
      c.env.DB,
      c.env,
      c.req.param("id"),
      {
        ...readResourceInput(body),
        revision: body.revision as number | undefined,
      },
    );
    return c.json({ resource: summary });
  } catch (e) {
    return errorResponse(c, e);
  }
});

// 发布/下架
adminRoute.patch("/resources/:id/published", async (c) => {
  const body = await parseJsonBody(c);
  if (!body || typeof body.published !== "boolean") {
    return errorResponse(c, new ValidationError("请求体需包含布尔字段 published"));
  }
  try {
    return c.json({ resource: await setResourcePublished(c.env.DB, c.env, c.req.param("id"), body.published) });
  } catch (e) {
    return errorResponse(c, e);
  }
});

// 删除记录（不删 S3 原始文件）
adminRoute.delete("/resources/:id", async (c) => {
  try {
    await deleteResource(c.env.DB, c.req.param("id"));
    return c.json({ deleted: true });
  } catch (e) {
    return errorResponse(c, e);
  }
});
