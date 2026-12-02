// 站点配置上下文：来自 GET /api/v1/site
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { getJson } from "../api";

export interface SiteInfo {
  siteName: string;
  siteDescription: string;
  siteLogoUrl: string;
  defaultLocale: string;
}

const SiteContext = createContext<SiteInfo>({
  siteName: "ResourceHub",
  siteDescription: "",
  siteLogoUrl: "",
  defaultLocale: "zh-CN",
});

export function SiteProvider({ children }: { children: ReactNode }) {
  const [site, setSite] = useState<SiteInfo>({
    siteName: "ResourceHub",
    siteDescription: "",
    siteLogoUrl: "",
    defaultLocale: "zh-CN",
  });

  useEffect(() => {
    getJson<SiteInfo>("/api/v1/site")
      .then(setSite)
      .catch(() => undefined); // 获取失败保持默认值（站点名仍可展示）
  }, []);

  return <SiteContext.Provider value={site}>{children}</SiteContext.Provider>;
}

export function useSite(): SiteInfo {
  return useContext(SiteContext);
}
