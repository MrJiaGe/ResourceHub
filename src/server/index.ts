import { Hono } from "hono";
import { healthRoute } from "./routes/health";
import { authRoute } from "./routes/auth";
import { adminRoute } from "./routes/admin";
import { publicResourceRoute } from "./routes/resources";
import { downloadRoute } from "./routes/download";
import { siteRoute } from "./routes/site";
import type { AppEnv } from "./types";

const app = new Hono<AppEnv>();

app.route("/api/v1/auth", authRoute);
app.route("/api/v1", siteRoute);
app.route("/api/v1", healthRoute);
app.route("/api/v1/admin", adminRoute);
app.route("/api/v1/resources", publicResourceRoute);
app.route("/d", downloadRoute);

// 未匹配到 API 路由的请求交给静态资源（前端 SPA 路由）
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
