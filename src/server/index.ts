import { Hono } from "hono";
import { healthRoute } from "./routes/health";
import { authRoute } from "./routes/auth";
import { adminRoute } from "./routes/admin";
import { publicResourceRoute } from "./routes/resources";
import { downloadRoute } from "./routes/download";
import { siteRoute } from "./routes/site";
import { securityHeaders } from "./middleware/security";
import type { AppEnv } from "./types";

const app = new Hono<AppEnv>();

// 全局异常兜底：server-side 记录完整错误，响应不泄露堆栈与内部信息
app.onError((err, c) => {
  console.error("unhandled error:", err);
  return c.json({ error: { code: "internal_error", message: "服务暂时不可用" } }, 500);
});

// 安全响应头（附加到所有 Worker 生成的响应）
app.use("*", securityHeaders);

app.route("/api/v1/auth", authRoute);
app.route("/api/v1", siteRoute);
app.route("/api/v1", healthRoute);
app.route("/api/v1/admin", adminRoute);
app.route("/api/v1/resources", publicResourceRoute);
app.route("/d", downloadRoute);

// API 路径未匹配：404 JSON（需求第 10 节：API 客户端不得收到 HTML）
app.all("/api/*", (c) => c.json({ error: { code: "not_found", message: "接口不存在" } }, 404));

// 其余未匹配路径交给静态资源（前端 SPA 路由）
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export { DownloadCache } from "./download/entrypoint";
export default app;
