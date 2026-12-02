import { beforeEach, describe, expect, it } from "vitest";
import { env, SELF } from "cloudflare:test";

const TABLES = `
CREATE TABLE IF NOT EXISTS resources (
  id TEXT PRIMARY KEY, slug TEXT NOT NULL, display_name TEXT NOT NULL, file_name TEXT NOT NULL,
  file_size INTEGER NOT NULL DEFAULT 0, content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  description TEXT NOT NULL DEFAULT '', backend_id TEXT NOT NULL, object_key TEXT NOT NULL,
  object_version TEXT NOT NULL DEFAULT '', version_label TEXT, sha256 TEXT,
  published INTEGER NOT NULL DEFAULT 0, cache_policy TEXT NOT NULL DEFAULT 'default',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);`;
const PERMISSIONS_TABLE = `
CREATE TABLE IF NOT EXISTS resource_permissions (
  id TEXT PRIMARY KEY, resource_id TEXT NOT NULL, role TEXT NOT NULL
);`;

async function seed(slug: string, published: boolean, permissions: string[]): Promise<void> {
  await env.DB.prepare(TABLES).run();
  await env.DB.prepare(PERMISSIONS_TABLE).run();
  await env.DB.prepare("DELETE FROM resources").run();
  await env.DB.prepare("DELETE FROM resource_permissions").run();
  const now = new Date().toISOString();
  await env.DB
    .prepare(
      "INSERT INTO resources (id, slug, display_name, file_name, file_size, content_type, backend_id, object_key, object_version, published, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind("res-1", slug, "Launcher", "launcher.zip", 11, "application/zip", "backend-1", "apps/launcher.zip", "abc", published ? 1 : 0, now, now)
    .run();
  for (const role of permissions) {
    await env.DB
      .prepare("INSERT INTO resource_permissions (id, resource_id, role) VALUES (?, ?, ?)")
      .bind(crypto.randomUUID(), "res-1", role)
      .run();
  }
}

beforeEach(async () => {
  await env.DB.prepare(TABLES).run();
  await env.DB.prepare(PERMISSIONS_TABLE).run();
});

describe("公开详情接口（未配置 OIDC 环境）", () => {
  it("公开资源无需身份即可查看（不受 OIDC 配置影响）", async () => {
    await seed("pub-res", true, []);
    const res = await SELF.fetch("https://example.com/api/v1/resources/pub-res");
    expect(res.status).toBe(200);
    const json = (await res.json()) as { resource: { slug: string }; access: string };
    expect(json.resource.slug).toBe("pub-res");
    expect(json.access).toBe("public");
    // 不暴露 S3 信息
    expect(JSON.stringify(json)).not.toContain("backend");
    expect(JSON.stringify(json)).not.toContain("object_key");
  });

  it("受限资源在无法确认身份时返回 503（fail closed，不放行）", async () => {
    await seed("priv-res", true, ["beta-tester"]);
    const res = await SELF.fetch("https://example.com/api/v1/resources/priv-res");
    expect(res.status).toBe(503);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("config_error");
  });

  it("不存在/未发布返回 404 语义", async () => {
    await seed("off-res", false, []);
    const missing = await SELF.fetch("https://example.com/api/v1/resources/no-such");
    expect(missing.status).toBe(404);
    const offline = await SELF.fetch("https://example.com/api/v1/resources/off-res");
    expect(offline.status).toBe(404);
  });
});

describe("程序化下载 API（未配置 OIDC 环境）", () => {
  it("无 Bearer 头时返回 503 config_error（配置校验先行，fail closed）", async () => {
    await seed("priv-res", true, []);
    const res = await SELF.fetch("https://example.com/api/v1/resources/priv-res/download", { method: "POST" });
    expect(res.status).toBe(503);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("config_error");
  });
});

describe("管理接口与永久下载链接（未配置 OIDC 环境）", () => {
  it("GET /api/v1/admin/resources 未认证 → 503（fail closed）", async () => {
    const res = await SELF.fetch("https://example.com/api/v1/admin/resources");
    expect(res.status).toBe(503);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("config_error");
  });

  it("GET /d/{不存在的 slug} → 404（资源查询不依赖 OIDC 配置）", async () => {
    const res = await SELF.fetch("https://example.com/d/no-such");
    expect(res.status).toBe(404);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("not_found");
  });

  it("HEAD /d/{不存在的 slug} → 404", async () => {
    const res = await SELF.fetch("https://example.com/d/no-such", { method: "HEAD" });
    expect(res.status).toBe(404);
  });
});
