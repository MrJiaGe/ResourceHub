// 站点公开配置：仅非敏感字段（供前端渲染站点名/描述/Logo/语言）
import { Hono } from "hono";
import type { AppEnv } from "../types";

export const siteRoute = new Hono<AppEnv>();

siteRoute.get("/site", (c) => {
  return c.json({
    siteName: c.env.SITE_NAME || "ResourceHub",
    siteDescription: c.env.SITE_DESCRIPTION || "",
    siteLogoUrl: c.env.SITE_LOGO_URL || "",
    defaultLocale: c.env.DEFAULT_LOCALE || "zh-CN",
  });
});
