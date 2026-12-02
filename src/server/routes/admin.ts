// 管理路由：S3 后端 CRUD 与连接测试；全部经独立服务端管理员校验（requireAnyAuth + requireAdmin）
import { Hono } from "hono";
import type { Context } from "hono";
import { ConfigError } from "../auth/config";
import { requireAdmin, requireAnyAuth } from "../auth/middleware";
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
import { ValidationError } from "../s3/url";
import type { AppEnv } from "../types";

export const adminRoute = new Hono<AppEnv>();

// 所有管理路由统一叠加：任一身份认证（会话或 Bearer）+ 管理员角色
adminRoute.use("*", requireAnyAuth(), requireAdmin());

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
  try {
    const body = await c.req.json();
    return body && typeof body === "object" ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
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
