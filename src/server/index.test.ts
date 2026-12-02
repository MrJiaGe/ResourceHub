import { SELF } from "cloudflare:test";
import { describe, expect, it } from "vitest";

describe("GET /api/v1/health", () => {
  it("返回 200 且 D1 连通", async () => {
    const res = await SELF.fetch("https://example.com/api/v1/health");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { status: string; db: string };
    expect(json.status).toBe("ok");
    expect(json.db).toBe("ok");
  });

  it("未匹配路径回落到前端 SPA 资源", async () => {
    const res = await SELF.fetch("https://example.com/f/some-resource");
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
  });

  it("站点配置接口返回默认非敏感字段", async () => {
    const res = await SELF.fetch("https://example.com/api/v1/site");
    expect(res.status).toBe(200);
    const json = (await res.json()) as Record<string, string>;
    expect(json.siteName).toBe("ResourceHub");
    expect(json.defaultLocale).toBe("zh-CN");
    // 不包含敏感配置键
    expect(JSON.stringify(json)).not.toContain("SECRET");
    expect(JSON.stringify(json)).not.toContain("KEY");
  });
});
