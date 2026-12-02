import { Hono } from "hono";
import { healthRoute } from "./routes/health";
import type { Env } from "./types";

const app = new Hono<{ Bindings: Env }>();

app.route("/api/v1", healthRoute);

// 未匹配到 API 路由的请求交给静态资源（前端 SPA 路由）
app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

export default app;
