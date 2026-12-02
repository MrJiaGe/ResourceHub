import { describe, expect, it } from "vitest";
import { SELF } from "cloudflare:test";
import { sanitizeReturnTo } from "./routes/auth";

describe("sanitizeReturnTo", () => {
  it("接受本站相对路径", () => {
    expect(sanitizeReturnTo("/")).toBe("/");
    expect(sanitizeReturnTo("/f/launcher")).toBe("/f/launcher");
    expect(sanitizeReturnTo("/f/x?y=1&z=2")).toBe("/f/x?y=1&z=2");
  });

  it("拒绝开放重定向风险值", () => {
    expect(sanitizeReturnTo("//evil.com")).toBeNull();
    expect(sanitizeReturnTo("/\\evil.com")).toBeNull();
    expect(sanitizeReturnTo("https://evil.com")).toBeNull();
    expect(sanitizeReturnTo("javascript:alert(1)")).toBeNull();
    expect(sanitizeReturnTo("relative")).toBeNull();
    expect(sanitizeReturnTo("")).toBeNull();
    expect(sanitizeReturnTo(undefined)).toBeNull();
    expect(sanitizeReturnTo(null)).toBeNull();
  });
});

describe("认证路由（未配置 OIDC 时的 Fail closed 行为）", () => {
  it("未配置 OIDC 时 /login 返回 503 配置错误", async () => {
    const res = await SELF.fetch("https://example.com/api/v1/auth/login", { redirect: "manual" });
    expect(res.status).toBe(503);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("config_error");
  });

  it("未配置 OIDC 时 /me 返回 503 配置错误", async () => {
    const res = await SELF.fetch("https://example.com/api/v1/auth/me");
    expect(res.status).toBe(503);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("config_error");
  });

  it("未配置 OIDC 时 /logout 返回 503 配置错误", async () => {
    const res = await SELF.fetch("https://example.com/api/v1/auth/logout", { method: "POST", redirect: "manual" });
    expect(res.status).toBe(503);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("config_error");
  });
});
