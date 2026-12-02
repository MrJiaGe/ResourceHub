import { Hono } from "hono";
import type { Env } from "../types";

export const healthRoute = new Hono<{ Bindings: Env }>();

healthRoute.get("/health", async (c) => {
  try {
    await c.env.DB.prepare("SELECT 1").first();
    return c.json({ status: "ok", db: "ok" });
  } catch (error) {
    // Fail closed：数据库不可用时如实报告故障，不隐藏异常
    console.error("D1 health check failed:", error);
    return c.json({ status: "degraded", db: "error" }, 503);
  }
});
