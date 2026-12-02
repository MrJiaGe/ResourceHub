import { describe, expect, it } from "vitest";
import { env, SELF, applyD1Migrations, type D1Migration } from "cloudflare:test";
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

  it("没有浏览器会话时 /me 返回 401", async () => {
    const res = await SELF.fetch("https://example.com/api/v1/auth/me");
    expect(res.status).toBe(401);
  });

  it("登出校验 Origin，同源请求可在 IdP 未配置时清除本地会话", async () => {
    await applyD1Migrations(env.DB, env.TEST_MIGRATIONS as D1Migration[]);
    await env.DB.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?)")
      .bind("demo-session", "issuer|user", "test", "2099-01-01", "2026-01-01").run();
    const res = await SELF.fetch("https://example.com/api/v1/auth/logout", { method: "POST" });
    expect(res.status).toBe(403);
    const logout = await SELF.fetch("https://example.com/api/v1/auth/logout", {
      method: "POST", headers: { Origin: "https://example.com", Cookie: "rh_session=demo-session" },
    });
    expect(logout.status).toBe(200);
    expect(await logout.json()).toEqual({ redirectTo: "/" });
    expect(logout.headers.get("Set-Cookie")).toContain("Max-Age=0");
    expect(await env.DB.prepare("SELECT id FROM sessions WHERE id = ?").bind("demo-session").first()).toBeNull();
  });
});
