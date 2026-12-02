import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { encryptSecret } from "../s3/crypto";
import { handleDownload } from "../download/engine";
import type { Env } from "../types";

const encEnv = { ...env, ENCRYPTION_KEY: "test-encryption-key" } as Env;

const TABLES = `
CREATE TABLE IF NOT EXISTS s3_backends (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, endpoint TEXT NOT NULL, region TEXT NOT NULL,
  bucket TEXT NOT NULL, access_key_id TEXT NOT NULL, secret_encrypted TEXT NOT NULL,
  path_style INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_s3_backends_name ON s3_backends (name);`;
const RESOURCES_TABLE = `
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

async function seed(options: {
  resourceSlug: string;
  published: boolean;
  permissions: string[];
  backendEnabled?: boolean;
}): Promise<void> {
  await env.DB.prepare(TABLES).run();
  await env.DB.prepare(RESOURCES_TABLE).run();
  await env.DB.prepare(PERMISSIONS_TABLE).run();
  await env.DB.prepare("DELETE FROM s3_backends").run();
  await env.DB.prepare("DELETE FROM resources").run();
  await env.DB.prepare("DELETE FROM resource_permissions").run();

  const secretEncrypted = await encryptSecret(encEnv, "SECRET-VALUE");
  const now = new Date().toISOString();
  await env.DB
    .prepare(
      "INSERT INTO s3_backends (id, name, endpoint, region, bucket, access_key_id, secret_encrypted, path_style, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      "backend-1",
      "test",
      "https://s3.example.com",
      "us-east-1",
      "my-bucket",
      "AKID",
      secretEncrypted,
      1,
      options.backendEnabled === false ? 0 : 1,
      now,
      now,
    )
    .run();
  await env.DB
    .prepare(
      "INSERT INTO resources (id, slug, display_name, file_name, file_size, content_type, description, backend_id, object_key, object_version, published, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind("res-1", options.resourceSlug, "Launcher", "launcher.zip", 11, "application/zip", "", "backend-1", "apps/launcher.zip", "abc", options.published ? 1 : 0, now, now)
    .run();
  for (const role of options.permissions) {
    await env.DB
      .prepare("INSERT INTO resource_permissions (id, resource_id, role) VALUES (?, ?, ?)")
      .bind(crypto.randomUUID(), "res-1", role)
      .run();
  }
}

const PUBLIC_SLUG = "pub-res";
const RESTRICTED_SLUG = "priv-res";

// SigV4 GET mock：200 + 流式 body + 混入内部头验证过滤
const s3OkFetch = (async (input, init) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const method = (init?.method as string) ?? "GET";
  if (!url.startsWith("https://s3.example.com/")) return new Response("unhandled", { status: 404 });
  if (method === "HEAD") {
    return new Response(null, { status: 200, headers: { "content-length": "11", "content-type": "application/zip", etag: '"abc"' } });
  }
  return new Response("hello-world", {
    status: 200,
    headers: {
      "content-type": "application/zip",
      "content-length": "11",
      etag: '"abc"',
      "x-amz-request-id": "internal-id",
      "x-amz-id-2": "internal-id-2",
      server: "AmazonS3",
    },
  });
}) as typeof fetch;

describe("handleDownload", () => {
  it("公开资源匿名 GET 返回 200 流式内容且无 S3 内部头泄露", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [] });
    const res = await handleDownload(encEnv, PUBLIC_SLUG, new Request(`https://site.test/d/${PUBLIC_SLUG}`), s3OkFetch);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename*=UTF-8''launcher.zip`);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    // 泄露检查：不得暴露存储信息
    expect(res.headers.get("x-amz-request-id")).toBeNull();
    expect(res.headers.get("x-amz-id-2")).toBeNull();
    expect(res.headers.get("server")).toBeNull();
    const text = await res.text();
    expect(text).toBe("hello-world");
  });

  it("不存在/未发布统一 404（防枚举）", async () => {
    await seed({ resourceSlug: RESTRICTED_SLUG, published: false, permissions: [] });
    const res = await handleDownload(encEnv, RESTRICTED_SLUG, new Request(`https://site.test/d/${RESTRICTED_SLUG}`), s3OkFetch);
    expect(res.status).toBe(404);
    const missing = await handleDownload(encEnv, "no-such", new Request("https://site.test/d/no-such"), s3OkFetch);
    expect(missing.status).toBe(404);
  });

  it("停用后端返回 503", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], backendEnabled: false });
    const res = await handleDownload(encEnv, PUBLIC_SLUG, new Request(`https://site.test/d/${PUBLIC_SLUG}`), s3OkFetch);
    expect(res.status).toBe(503);
  });

  it("受限资源在无法确认身份（未配置认证）时 fail closed 抛出配置错误", async () => {
    await seed({ resourceSlug: RESTRICTED_SLUG, published: true, permissions: ["beta-tester"] });
    await expect(
      handleDownload(encEnv, RESTRICTED_SLUG, new Request(`https://site.test/d/${RESTRICTED_SLUG}`), s3OkFetch),
    ).rejects.toBeInstanceOf((await import("../auth/config")).ConfigError);
  });

  // 说明：浏览器未登录 → 302、API 无效令牌 → 401、"有身份无角色" → 403 的端到端
  // 场景依赖真实可用的 OIDC 配置，判定逻辑已由 access.test.ts 纯函数覆盖，
  // 端到端在真实 Logto 联调时补验。

  // 说明：受限资源"有身份但无角色 → 403"的端到端场景依赖真实 JWT，
  // 判定逻辑已由 access.test.ts 纯函数覆盖；端到端在真实 Logto 联调时补验。

  it("HEAD 请求返回元数据头且无 body", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [] });
    const res = await handleDownload(encEnv, PUBLIC_SLUG, new Request(`https://site.test/d/${PUBLIC_SLUG}`, { method: "HEAD" }), s3OkFetch);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("11");
    expect(await res.text()).toBe("");
  });

  it("上游失败返回 503 且不泄露 S3 信息", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [] });
    const failFetch = (async () =>
      new Response(`<?xml><Error><Code>NoSuchBucket</Code></Error>`, { status: 404 })) as typeof fetch;
    const res = await handleDownload(encEnv, PUBLIC_SLUG, new Request(`https://site.test/d/${PUBLIC_SLUG}`), failFetch);
    expect(res.status).toBe(503);
    const json = (await res.json()) as { error: { message: string } };
    expect(json.error.message).not.toContain("NoSuchBucket");
    expect(json.error.message).not.toContain("s3.example.com");
  });

  it("对象 URL 为 path-style 且路径段正确编码", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [] });
    await env.DB.prepare("UPDATE resources SET object_key = ? WHERE id = ?").bind("apps/v1/launcher zip.bin", "res-1").run();
    const calls: string[] = [];
    const spyFetch = (async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      return new Response("x", { status: 200, headers: { "content-length": "1" } });
    }) as typeof fetch;
    await handleDownload(encEnv, PUBLIC_SLUG, new Request(`https://site.test/d/${PUBLIC_SLUG}`), spyFetch);
    expect(calls[0]).toBe("https://s3.example.com/my-bucket/apps/v1/launcher%20zip.bin");
  });
});
