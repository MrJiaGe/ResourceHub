import { beforeEach, describe, expect, it } from "vitest";
import { env } from "cloudflare:test";
import { encryptSecret } from "../s3/crypto";
import { ConflictError, NotFoundError } from "../s3/service";
import {
  deleteResource,
  getResourceBySlug,
  listResources,
  publishResource,
  setResourcePublished,
  updateResource,
  getResourcePermissions,
} from "./service";
import type { Env } from "../types";

const encEnv = { ...env, ENCRYPTION_KEY: "test-encryption-key" } as Env;

const TABLES = `
CREATE TABLE IF NOT EXISTS s3_backends (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, endpoint TEXT NOT NULL, region TEXT NOT NULL,
  bucket TEXT NOT NULL, access_key_id TEXT NOT NULL, secret_encrypted TEXT NOT NULL,
  path_style INTEGER NOT NULL DEFAULT 1, enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);`;
const RESOURCES_TABLE = `
CREATE TABLE IF NOT EXISTS resources (
  id TEXT PRIMARY KEY, slug TEXT NOT NULL, display_name TEXT NOT NULL, file_name TEXT NOT NULL,
  file_size INTEGER NOT NULL DEFAULT 0, content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  description TEXT NOT NULL DEFAULT '', backend_id TEXT NOT NULL, object_key TEXT NOT NULL,
  object_version TEXT NOT NULL DEFAULT '', version_label TEXT, sha256 TEXT,
  published INTEGER NOT NULL DEFAULT 0, cache_policy TEXT NOT NULL DEFAULT 'default',
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_resources_slug ON resources (slug);`;
const PERMISSIONS_TABLE = `
CREATE TABLE IF NOT EXISTS resource_permissions (
  id TEXT PRIMARY KEY, resource_id TEXT NOT NULL, role TEXT NOT NULL
);`;

const input = {
  slug: "launcher",
  displayName: "Launcher",
  backendId: "backend-1",
  objectKey: "apps/launcher.zip",
  permissions: ["beta-tester"],
};

// HeadObject mock：返回对象元数据
const headOk = (async () =>
  new Response(null, {
    status: 200,
    headers: {
      "content-length": "123456",
      "content-type": "application/zip",
      etag: '"abc123"',
      "last-modified": "Tue, 01 Dec 2026 00:00:00 GMT",
      "x-amz-meta-internal": "secret-data",
    },
  })) as typeof fetch;
const headFail = (async () => new Response(null, { status: 404 })) as typeof fetch;

async function seedBackend(): Promise<void> {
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
    .bind("backend-1", "test", "https://s3.example.com", "us-east-1", "my-bucket", "AKID", secretEncrypted, 1, 1, now, now)
    .run();
}

beforeEach(seedBackend);

describe("publishResource", () => {
  it("发布采集 HeadObject 元数据并入库", async () => {
    const summary = await publishResource(env.DB, encEnv, input, headOk);
    expect(summary.slug).toBe("launcher");
    expect(summary.fileSize).toBe(123456);
    expect(summary.contentType).toBe("application/zip");
    expect(summary.objectVersion).toBe("abc123");
    expect(summary.fileName).toBe("launcher.zip");
    expect(summary.published).toBe(true);
    expect(summary.permissions).toEqual(["beta-tester"]);
  });

  it("slug 冲突返回冲突错误", async () => {
    await publishResource(env.DB, encEnv, input, headOk);
    await expect(publishResource(env.DB, encEnv, input, headOk)).rejects.toBeInstanceOf(ConflictError);
  });

  it("HeadObject 失败时发布中止", async () => {
    await expect(publishResource(env.DB, encEnv, input, headFail)).rejects.toBeInstanceOf(ConflictError);
    expect(await getResourceBySlug(env.DB, "launcher")).toBeNull();
  });

  it("对象 key 非法时拒绝", async () => {
    await expect(publishResource(env.DB, encEnv, { ...input, objectKey: "../etc/passwd" }, headOk)).rejects.toMatchObject({
      name: "ValidationError",
    });
  });

  it("后端不存在时拒绝", async () => {
    await expect(publishResource(env.DB, encEnv, { ...input, backendId: "missing" }, headOk)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe("updateResource", () => {
  it("更新信息与权限全量替换", async () => {
    const created = await publishResource(env.DB, encEnv, input, headOk);
    const updated = await updateResource(
      env.DB,
      encEnv,
      created.id,
      { ...input, displayName: "Launcher v2", permissions: ["admin", "editor"] },
      headOk,
    );
    expect(updated.displayName).toBe("Launcher v2");
    expect(updated.permissions).toEqual(["admin", "editor"]);
  });

  it("更新为不存在的后端时拒绝", async () => {
    const created = await publishResource(env.DB, encEnv, input, headOk);
    await expect(
      updateResource(env.DB, encEnv, created.id, { ...input, backendId: "missing" }, headOk),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("上下架与删除", () => {
  it("下架后 getBySlug 仍返回记录但 published=false", async () => {
    const created = await publishResource(env.DB, encEnv, input, headOk);
    const off = await setResourcePublished(env.DB, created.id, false);
    expect(off.published).toBe(false);
    const record = await getResourceBySlug(env.DB, "launcher");
    expect(record!.published).toBe(false);
  });

  it("删除仅删记录与权限行（不动 S3，由调用方负责）", async () => {
    const created = await publishResource(env.DB, encEnv, input, headOk);
    await deleteResource(env.DB, created.id);
    expect(await getResourceBySlug(env.DB, "launcher")).toBeNull();
    expect(await getResourcePermissions(env.DB, created.id)).toEqual([]);
    await expect(deleteResource(env.DB, created.id)).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe("listResources", () => {
  it("分页与排序", async () => {
    await publishResource(env.DB, encEnv, { ...input, slug: "res-a" }, headOk);
    await publishResource(env.DB, encEnv, { ...input, slug: "res-b" }, headOk);
    const page = await listResources(env.DB, 1, 0);
    expect(page.length).toBe(1);
    const all = await listResources(env.DB, 100, 0);
    expect(all.length).toBe(2);
  });
});
