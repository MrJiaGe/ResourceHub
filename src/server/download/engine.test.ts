import { beforeEach, describe, expect, it } from "vitest";
import { env, applyD1Migrations, type D1Migration } from "cloudflare:test";
import { encryptSecret } from "../s3/crypto";
import { handleDownload } from "../download/engine";
import type { Env } from "../types";

const encEnv = { ...env, ENCRYPTION_KEY: "test-encryption-key" } as Env;

interface SeedOptions {
  resourceSlug: string;
  published: boolean;
  permissions: string[];
  backendEnabled?: boolean;
  /** 每个测试用独立对象版本，避免真实缓存跨测试串扰 */
  objectVersion: string;
  cachePolicy?: string;
  objectKey?: string;
}

async function seed(options: SeedOptions): Promise<void> {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS as D1Migration[]);
  await env.DB.prepare("DELETE FROM resources").run();
  await env.DB.prepare("DELETE FROM s3_backends").run();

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
      "INSERT INTO resources (id, slug, display_name, file_name, file_size, content_type, description, backend_id, object_key, object_version, published, access_mode, permissions_json, cache_policy, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    )
    .bind(
      "res-1",
      options.resourceSlug,
      "Launcher",
      "launcher.zip",
      11,
      "application/zip",
      "",
      "backend-1",
      options.objectKey ?? "apps/launcher.zip",
      options.objectVersion,
      options.published ? 1 : 0,
      options.permissions.length ? "restricted" : "public",
      JSON.stringify(options.permissions),
      options.cachePolicy ?? "public",
      now,
      now,
    )
    .run();
}

const PUBLIC_SLUG = "pub-res";
const RESTRICTED_SLUG = "priv-res";

// SigV4 mock：按 URL/方法返回；记录调用
function makeS3Fetch(body = "hello-world"): { fetch: typeof fetch; calls: Array<{ url: string; method: string; headers: Headers }> } {
  const calls: Array<{ url: string; method: string; headers: Headers }> = [];
  const impl = (async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method as string) ?? "GET";
    const headers = new Headers(init?.headers);
    const etag = headers.get("if-match") ?? '"abc"';
    calls.push({ url, method, headers });
    if (!url.startsWith("https://s3.example.com/")) return new Response("unhandled", { status: 404 });
    if (method === "HEAD") {
      return new Response(null, { status: 200, headers: { "content-length": "11", "content-type": "application/zip", etag } });
    }
    if (method === "GET") {
      const range = new Headers(init?.headers).get("range");
      if (range === "bytes=0-4") return new Response("hello", { status: 206, headers: { "content-range": "bytes 0-4/11", "content-length": "5", etag } });
      if (range === "bytes=99999-") return new Response("<?xml><Error><Code>InvalidRange</Code></Error>", { status: 416 });
      return new Response(body, {
        status: 200,
        headers: {
          "content-type": "application/zip",
          "content-length": String(body.length),
          etag,
          "x-resourcehub-cache": "HIT", // 上游同名头不得覆盖 Worker 判定
          "x-amz-request-id": "internal-id",
          "x-amz-id-2": "internal-id-2",
          server: "AmazonS3",
        },
      });
    }
    return new Response("unhandled method", { status: 405 });
  }) as typeof fetch;
  return { fetch: impl, calls };
}

function makeRequest(slug: string, init?: RequestInit): Request {
  return new Request(`https://site.test/d/${slug}`, init);
}

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS as D1Migration[]);
});

async function downloadAndCache(fetchImpl: typeof fetch): Promise<{ response: Response; body: string }> {
  const work: Promise<unknown>[] = [];
  const response = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), fetchImpl, (task) => work.push(task));
  const body = await response.text();
  await Promise.all(work);
  return { response, body };
}

describe("handleDownload（基础行为，阶段 4 断言适配缓存）", () => {
  it("公开资源匿名 GET 返回 200 且无 S3 内部头泄露", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-base" });
    const { fetch } = makeS3Fetch();
    const res = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), fetch);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("content-disposition")).toBe(`attachment; filename*=UTF-8''launcher.zip`);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("X-ResourceHub-Cache")).toBe("MISS");
    expect(res.headers.get("x-amz-request-id")).toBeNull();
    expect(res.headers.get("x-amz-id-2")).toBeNull();
    expect(res.headers.get("server")).toBeNull();
    expect(await res.text()).toBe("hello-world");
  });

  it("no-store 策略禁用 Worker 内部缓存", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-nostore", cachePolicy: "no-store" });
    const { fetch, calls } = makeS3Fetch();
    const first = await downloadAndCache(fetch);
    const second = await downloadAndCache(fetch);
    expect(first.response.headers.get("X-ResourceHub-Cache")).toBe("BYPASS");
    expect(second.response.headers.get("X-ResourceHub-Cache")).toBe("BYPASS");
    expect(calls).toHaveLength(2);
  });

  it("不存在/未发布统一 404（防枚举）", async () => {
    await seed({ resourceSlug: RESTRICTED_SLUG, published: false, permissions: [], objectVersion: "v-off" });
    const res = await handleDownload(encEnv, RESTRICTED_SLUG, makeRequest(RESTRICTED_SLUG), makeS3Fetch().fetch);
    expect(res.status).toBe(404);
    const missing = await handleDownload(encEnv, "no-such", makeRequest("no-such"), makeS3Fetch().fetch);
    expect(missing.status).toBe(404);
    expect(missing.headers.has("X-ResourceHub-Cache")).toBe(false);
  });

  it("停用后端返回 503", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], backendEnabled: false, objectVersion: "v-dis" });
    const res = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), makeS3Fetch().fetch);
    expect(res.status).toBe(503);
  });

  it("受限资源匿名访问时只引导登录", async () => {
    await seed({ resourceSlug: RESTRICTED_SLUG, published: true, permissions: ["beta-tester"], objectVersion: "v-auth" });
    const { fetch, calls } = makeS3Fetch();
    const response = await handleDownload(encEnv, RESTRICTED_SLUG, makeRequest(RESTRICTED_SLUG), fetch);
    expect(response.status).toBe(302);
    expect(response.headers.get("Location")).toBe("/api/v1/auth/login?return_to=%2Fd%2Fpriv-res");
    expect(response.headers.has("X-ResourceHub-Cache")).toBe(false);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(calls).toHaveLength(0);
  });

  it("HEAD 请求返回元数据头且无 body", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-head" });
    const { fetch } = makeS3Fetch();
    const res = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG, { method: "HEAD" }), fetch);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-length")).toBe("11");
    expect(res.headers.get("X-ResourceHub-Cache")).toBe("BYPASS");
    expect(await res.text()).toBe("");
  });

  it("上游失败返回 503 且不泄露 S3 信息", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-fail" });
    const failFetch = (async () =>
      new Response(`<?xml><Error><Code>NoSuchBucket</Code></Error>`, { status: 404 })) as typeof fetch;
    const res = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), failFetch);
    expect(res.status).toBe(503);
    const json = (await res.json()) as { error: { message: string } };
    expect(json.error.message).not.toContain("NoSuchBucket");
    expect(json.error.message).not.toContain("s3.example.com");
  });

  it("对象 URL 为 path-style 且路径段正确编码", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-enc", objectKey: "apps/v1/launcher zip.bin" });
    const calls: string[] = [];
    const spyFetch = (async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      return new Response("x", { status: 200, headers: { "content-length": "1" } });
    }) as typeof fetch;
    await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), spyFetch);
    expect(calls[0]).toBe("https://s3.example.com/my-bucket/apps/v1/launcher%20zip.bin");
  });
});

describe("handleDownload（阶段 5：内部缓存与 Range）", () => {
  it("第二次 GET 命中缓存，S3 调用数不变", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-cache" });
    const { fetch, calls } = makeS3Fetch();
    const r1 = await downloadAndCache(fetch);
    expect(r1.response.status).toBe(200);
    expect(r1.response.headers.get("X-ResourceHub-Cache")).toBe("MISS");
    expect(r1.body).toBe("hello-world");
    expect(calls.length).toBe(1);

    const r2 = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), fetch);
    expect(r2.status).toBe(200);
    expect(await r2.text()).toBe("hello-world");
    expect(calls.length).toBe(1); // 来自缓存
    expect(r2.headers.get("cache-control")).toBe("private, no-store");
    expect(r2.headers.get("X-ResourceHub-Cache")).toBe("HIT");
  });

  it("对象版本变化 → 缓存键不同 → 重新回源", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-1" });
    const { fetch, calls } = makeS3Fetch("content-v1");
    await downloadAndCache(fetch);
    await downloadAndCache(fetch);
    expect(calls.length).toBe(1);

    // 对象内容更新（重新发布）→ ETag/版本变化
    await env.DB.prepare("UPDATE resources SET object_version = ? WHERE id = ?").bind("v-2", "res-1").run();
    const { fetch: fetch2, calls: calls2 } = makeS3Fetch("content-v2");
    const res = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), fetch2);
    expect(await res.text()).toBe("content-v2");
    expect(calls2.length).toBe(1);
  });

  it("Range 未命中 → 上游透传 Range 头并返回 206（不写缓存）", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-range" });
    const { fetch, calls } = makeS3Fetch();
    const res = await handleDownload(
      encEnv,
      PUBLIC_SLUG,
      makeRequest(PUBLIC_SLUG, { headers: { Range: "bytes=0-4" } }),
      fetch,
    );
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 0-4/11");
    expect(await res.text()).toBe("hello");
    expect(calls.length).toBe(1);
    expect(calls[0].headers.get("range")).toBe("bytes=0-4");

    // 206 不入缓存：再次 Range 仍回源（同一 Range 第二次调用）
    const res2 = await handleDownload(
      encEnv,
      PUBLIC_SLUG,
      makeRequest(PUBLIC_SLUG, { headers: { Range: "bytes=0-4" } }),
      fetch,
    );
    expect(res2.status).toBe(206);
    expect(res2.headers.get("X-ResourceHub-Cache")).toBe("MISS");
    expect(calls.length).toBe(2);
  });

  it("完整请求缓存命中后，Range 请求由缓存转换为 206（S3 调用数不变）", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-range-cache" });
    const { fetch, calls } = makeS3Fetch();
    await downloadAndCache(fetch);
    expect(calls.length).toBe(1);

    const res = await handleDownload(
      encEnv,
      PUBLIC_SLUG,
      makeRequest(PUBLIC_SLUG, { headers: { Range: "bytes=0-4" } }),
      fetch,
    );
    expect(res.status).toBe(206);
    expect(res.headers.get("content-range")).toBe("bytes 0-4/11");
    expect(await res.text()).toBe("hello");
    expect(calls.length).toBe(1); // 由缓存转换
    expect(res.headers.get("X-ResourceHub-Cache")).toBe("HIT");

    const conditionalRange = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG, {
      headers: { Range: "bytes=0-4", "If-None-Match": '"older-version"' },
    }), fetch);
    expect(conditionalRange.status).toBe(206);
    expect(conditionalRange.headers.get("X-ResourceHub-Cache")).toBe("BYPASS");
    expect(await conditionalRange.text()).toBe("hello");
    expect(calls.length).toBe(2);
  });

  it("超大文件（>512MB）直通且不写缓存", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-big" });
    const calls: string[] = [];
    const bigFetch = (async (input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      calls.push(url);
      return new Response("big", {
        status: 200,
        headers: { "content-length": String(600 * 1024 * 1024), ETag: '"v-big"' },
      });
    }) as typeof fetch;
    await downloadAndCache(bigFetch);
    const res2 = await downloadAndCache(bigFetch);
    expect(res2.response.status).toBe(200);
    expect(calls.length).toBe(2); // 两次都回源
  });

  it("416 Range Not Satisfiable 透传且无 S3 XML 泄露", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-416" });
    const { fetch } = makeS3Fetch();
    const res = await handleDownload(
      encEnv,
      PUBLIC_SLUG,
      makeRequest(PUBLIC_SLUG, { headers: { Range: "bytes=99999-" } }),
      fetch,
    );
    expect(res.status).toBe(416);
    expect(res.headers.get("X-ResourceHub-Cache")).toBe("MISS");
    const text = await res.text();
    expect(text).not.toContain("InvalidRange");
    expect(text).not.toContain("xml");
  });

  it("公开资源条件请求 If-None-Match 命中缓存 → 304", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-cond" });
    const { fetch } = makeS3Fetch();
    await downloadAndCache(fetch);

    const res = await handleDownload(
      encEnv,
      PUBLIC_SLUG,
      makeRequest(PUBLIC_SLUG, { headers: { "If-None-Match": '"v-cond"' } }),
      fetch,
    );
    expect(res.status).toBe(304);
    expect(res.headers.get("X-ResourceHub-Cache")).toBe("HIT");
  });

  it("下架后即使缓存存在也返回 404（流水线顺序保证）", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-unpub" });
    const { fetch } = makeS3Fetch();
    await downloadAndCache(fetch);

    await env.DB.prepare("UPDATE resources SET published = 0 WHERE id = ?").bind("res-1").run();
    const res = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), fetch);
    expect(res.status).toBe(404);
  });
});


describe("流式下载与版本一致性", () => {
  it("缓存未完成时也能收到数据，响应保持 Content-Length", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-stream" });
    let source!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({ start(controller) { source = controller; } });
    const fetchImpl = (async () => new Response(stream, {
      headers: { "Content-Length": "11", ETag: '"v-stream"' },
    })) as typeof fetch;
    const work: Promise<unknown>[] = [];
    const response = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), fetchImpl, (task) => work.push(task));
    expect(response.headers.get("Content-Length")).toBe("11");
    const reader = response.body!.getReader();
    const encoder = new TextEncoder();
    source.enqueue(encoder.encode("hello"));
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("hello");
    source.enqueue(encoder.encode("-world"));
    source.close();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("-world");
    expect((await reader.read()).done).toBe(true);
    await Promise.all(work);
  });

  it("断点请求的 If-Range 与已发布对象不同则返回完整文件", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-new" });
    const { fetch, calls } = makeS3Fetch();
    const response = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG, {
      headers: { Range: "bytes=0-4", "If-Range": '"v-old"' },
    }), fetch);
    expect(response.status).toBe(200);
    expect(await response.text()).toBe("hello-world");
    expect(calls[0].headers.get("range")).toBeNull();
    expect(calls[0].headers.get("if-match")).toBe('"v-new"');
  });
});
