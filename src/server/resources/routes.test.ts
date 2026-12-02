import { beforeEach, describe, expect, it } from "vitest";
import { env, SELF, applyD1Migrations } from "cloudflare:test";

async function seed(slug: string, published: boolean, permissions: string[]): Promise<void> {
  const now = new Date().toISOString();
  await env.DB.prepare(`INSERT OR IGNORE INTO s3_backends
    (id, name, endpoint, region, bucket, access_key_id, secret_encrypted, created_at, updated_at)
    VALUES ('backend-1','test','https://s3.example.com','auto','bucket','test','stub',?,?)`).bind(now, now).run();
  await env.DB.prepare(`INSERT INTO resources (
    id, slug, display_name, file_name, file_size, content_type, backend_id, object_key, object_version,
    published, access_mode, permissions_json, created_at, updated_at
  ) VALUES (?, ?, 'Launcher', 'launcher.zip', 11, 'application/zip', 'backend-1', 'apps/launcher.zip', 'abc', ?, ?, ?, ?, ?)`)
    .bind(slug, slug, published ? 1 : 0, permissions.length ? "restricted" : "public", JSON.stringify(permissions), now, now).run();
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await env.DB.prepare("DELETE FROM resources").run();
  await env.DB.prepare("DELETE FROM s3_backends").run();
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

  it("匿名访问受限资源详情时返回 404", async () => {
    await seed("priv-res", true, ["beta-tester"]);
    const res = await SELF.fetch("https://example.com/api/v1/resources/priv-res");
    expect(res.status).toBe(404);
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
  it("无 Bearer 头时返回 401", async () => {
    await seed("priv-res", true, []);
    const res = await SELF.fetch("https://example.com/api/v1/resources/priv-res/download", { method: "POST" });
    expect(res.status).toBe(401);
  });
});

describe("管理接口与永久下载链接（未配置 OIDC 环境）", () => {
  it("GET /api/v1/admin/resources 未认证 → 401", async () => {
    const res = await SELF.fetch("https://example.com/api/v1/admin/resources");
    expect(res.status).toBe(401);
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
