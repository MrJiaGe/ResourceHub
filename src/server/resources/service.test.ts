import { beforeEach, describe, expect, it } from "vitest";
import { env, applyD1Migrations } from "cloudflare:test";
import { encryptSecret } from "../s3/crypto";
import { ConflictError, NotFoundError } from "../s3/service";
import {
  deleteResource,
  getResourceBySlug,
  listResources,
  publishResource,
  setResourcePublished,
  updateResource,
} from "./service";
import type { Env } from "../types";

const encEnv = { ...env, ENCRYPTION_KEY: "test-encryption-key" } as Env;

const input = {
  slug: "launcher",
  displayName: "Launcher",
  backendId: "backend-1",
  objectKey: "apps/launcher.zip",
  permissions: ["beta-tester"],
  fileName: "launcher.zip",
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
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await env.DB.batch(["resources", "resource_slugs", "s3_backends"].map((table) => env.DB.prepare("DELETE FROM " + table)));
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
    expect(summary.allowedClientIds).toBeNull();
  });

  it("跨 appid 配置 round-trip：白名单、通配与未勾选", async () => {
    const listed = await publishResource(env.DB, encEnv, { ...input, allowedClientIds: ["app-a", "app-b", "app-a"] }, headOk);
    expect(listed.allowedClientIds).toEqual(["app-a", "app-b"]);
    const wildcard = await publishResource(env.DB, encEnv, { ...input, slug: "launcher-wild", allowedClientIds: [] }, headOk);
    expect(wildcard.allowedClientIds).toEqual([]);
    const wildcardStar = await publishResource(env.DB, encEnv, { ...input, slug: "launcher-star", allowedClientIds: ["*"] }, headOk);
    expect(wildcardStar.allowedClientIds).toEqual([]);
    const unset = await publishResource(env.DB, encEnv, { ...input, slug: "launcher-null", allowedClientIds: null }, headOk);
    expect(unset.allowedClientIds).toBeNull();
    // 编辑回读：白名单改通配、通配改回白名单
    const updated = await updateResource(
      env.DB, encEnv, listed.id,
      { ...input, allowedClientIds: [], revision: listed.revision }, headOk,
    );
    expect(updated.allowedClientIds).toEqual([]);
    const reverted = await updateResource(
      env.DB, encEnv, listed.id,
      { ...input, allowedClientIds: ["app-c"], revision: updated.revision }, headOk,
    );
    expect(reverted.allowedClientIds).toEqual(["app-c"]);
  });

  it("跨 appid 非法输入拒绝：格式、多重通配、公开资源禁配", async () => {
    await expect(publishResource(env.DB, encEnv, { ...input, allowedClientIds: ["ab"] }, headOk))
      .rejects.toMatchObject({ name: "ValidationError" });
    await expect(publishResource(env.DB, encEnv, { ...input, allowedClientIds: ["*", "app-a"] }, headOk))
      .rejects.toMatchObject({ name: "ValidationError" });
    await expect(publishResource(env.DB, encEnv, { ...input, permissions: [], allowedClientIds: ["app-a"] }, headOk))
      .rejects.toMatchObject({ name: "ValidationError" });
  });

  it.each(['["*"]', '["app-a","*"]', '[" app-a "]', '[1]'])(
    "拒绝读取非规范的 appid 存储值 %s",
    async (storedValue) => {
      const resource = await publishResource(env.DB, encEnv, input, headOk);
      await env.DB.prepare("UPDATE resources SET allowed_client_ids_json = ? WHERE id = ?")
        .bind(storedValue, resource.id).run();
      await expect(getResourceBySlug(env.DB, resource.slug)).rejects.toThrow("资源跨 appid 配置数据无效");
    },
  );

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
    const off = await setResourcePublished(env.DB, encEnv, created.id, false);
    expect(off.published).toBe(false);
    const record = await getResourceBySlug(env.DB, "launcher");
    expect(record!.published).toBe(false);
  });

  it("删除记录后继续保留永久地址的归属", async () => {
    const created = await publishResource(env.DB, encEnv, input, headOk);
    await deleteResource(env.DB, created.id);
    expect(await getResourceBySlug(env.DB, "launcher")).toBeNull();
    await expect(publishResource(env.DB, encEnv, input, headOk)).rejects.toBeInstanceOf(ConflictError);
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


describe("资源变更的一致性", () => {
  it("同一 Key 更新元数据，使旧 SHA-256 失效，保留 Slug 与文件名", async () => {
    const sha256 = "a".repeat(64);
    const created = await publishResource(env.DB, encEnv, { ...input, sha256 }, headOk);
    const headNew = (async () => new Response(null, { headers: { "Content-Length": "78", ETag: '"new"' } })) as typeof fetch;
    const updated = await updateResource(env.DB, encEnv, created.id, { ...input, sha256, revision: created.revision }, headNew);
    expect(updated).toMatchObject({ fileSize: 78, objectVersion: "new", sha256: null, slug: created.slug, fileName: created.fileName });
    await expect(updateResource(env.DB, encEnv, created.id, { ...input, slug: "changed" }, headNew))
      .rejects.toBeInstanceOf(ConflictError);
    await expect(updateResource(env.DB, encEnv, created.id, { ...input, revision: created.revision }, headNew))
      .rejects.toBeInstanceOf(ConflictError);
  });

  it("上架读取对象，记录首次发布时间，停用后端时不能上架", async () => {
    const created = await publishResource(env.DB, encEnv, { ...input, published: false, fileName: undefined }, headOk);
    expect(created).toMatchObject({ publishedAt: null, fileName: "launcher.download" });
    const live = await setResourcePublished(env.DB, encEnv, created.id, true, headOk);
    expect(live.publishedAt).toBeTruthy();
    await setResourcePublished(env.DB, encEnv, created.id, false);
    await env.DB.prepare("UPDATE s3_backends SET enabled = 0 WHERE id = ?").bind(input.backendId).run();
    await expect(setResourcePublished(env.DB, encEnv, created.id, true, headOk)).rejects.toBeInstanceOf(ConflictError);
  });
});
