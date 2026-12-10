// 永久直接下载路由：GET /d/{slug} 与 HEAD /d/{slug}（鉴权与错误处理均在引擎内）
import { Hono } from "hono";
import { ConfigError } from "../auth/config";
import { handleDownload } from "../download/engine";
import type { AppEnv } from "../types";

export const downloadRoute = new Hono<AppEnv>();

downloadRoute.on(["GET", "HEAD"], "/:slug", async (c) => {
  try {
    return await handleDownload(c.env, c.req.param("slug"), c.req.raw, fetch,
      (props, request) => c.executionCtx.exports.DownloadCache({ props }).fetch(request));
  } catch (e) {
    if (e instanceof ConfigError) {
      return c.json({ error: { code: "config_error", message: e.message } }, 503, { "Cache-Control": "private, no-store" });
    }
    console.error("download route error:", e);
    return c.json({ error: { code: "service_unavailable", message: "服务暂时不可用" } }, 503);
  }
});
