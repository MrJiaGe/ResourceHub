import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { env, applyD1Migrations, type D1Migration } from "cloudflare:test";
import { encryptSecret } from "../s3/crypto";
import { DOWNLOAD_CACHE_URL, type FetchCachedDownload } from "./cache";
import { handleDownload } from "./engine";
import { serveCachedDownload } from "./entrypoint";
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
  fileSize?: number;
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
      options.fileSize ?? 11,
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
          "cf-cache-status": "HIT",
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

afterEach(() => vi.restoreAllMocks());

function cacheMiss(fetchImpl: typeof fetch, workerEnv = encEnv): FetchCachedDownload {
  return (snapshot, request) => serveCachedDownload(workerEnv, snapshot, request, fetchImpl);
}

describe("handleDownload（基础行为，阶段 4 断言适配缓存）", () => {
  it("公开资源匿名 GET 返回 200 且无 S3 内部头泄露", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-base" });
    const { fetch } = makeS3Fetch();
    const res = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), fetch, cacheMiss(fetch));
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
    const cache = vi.fn(cacheMiss(fetch));
    const response = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), fetch, cache);
    expect(response.headers.get("X-ResourceHub-Cache")).toBe("BYPASS");
    expect(await response.text()).toBe("hello-world");
    expect(cache).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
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
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failFetch = (async () =>
      new Response(`<?xml><Error><Code>NoSuchBucket</Code></Error>`, { status: 404 })) as typeof fetch;
    const res = await handleDownload({ ...encEnv, DEBUG_MODE: undefined }, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), failFetch);
    expect(res.status).toBe(503);
    const json = (await res.json()) as { error: { message: string } };
    expect(json.error.message).not.toContain("NoSuchBucket");
    expect(json.error.message).not.toContain("s3.example.com");
    expect(warn).not.toHaveBeenCalled();
  });

  it.each(["直连 S3", "内部缓存回源"])("%s只记录允许的 S3 错误字段", async (path) => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-debug" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const debugEnv = { ...encEnv, DEBUG_MODE: "TRUE" };
    const failFetch = (async () => new Response(
      '<?xml version="1.0"?><Error><Code>InvalidArgument</Code><Message>my-bucket/apps/launcher.zip</Message><RequestId>request-1</RequestId></Error>',
      { status: 400, headers: { "x-amz-id-2": "internal-id-2" } },
    )) as typeof fetch;
    const request = makeRequest(PUBLIC_SLUG, {
      headers: { "If-None-Match": '"v-debug"', "If-Modified-Since": "Fri, 11 Dec 2026 00:00:00 GMT" },
    });
    const fetchCached = path === "内部缓存回源" ? cacheMiss(failFetch, debugEnv) : undefined;
    const res = await handleDownload(debugEnv, PUBLIC_SLUG, request, failFetch, fetchCached);

    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: { code: "service_unavailable", message: "存储服务暂时不可用" } });
    expect(res.headers.has("x-amz-id-2")).toBe(false);
    expect(warn).toHaveBeenCalledExactlyOnceWith({
      event: "s3_download_error",
      method: "GET",
      status: 400,
      code: "InvalidArgument",
      requestId: "request-1",
      requestHeaders: ["If-Match", "If-None-Match", "If-Modified-Since"],
    });
  });

  it("HEAD 回源失败时从响应头记录 S3 请求 ID", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-head-debug" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const failFetch = (async () => new Response(null, {
      status: 403,
      headers: { "x-amz-error-code": "AccessDenied", "x-amz-request-id": "req-head" },
    })) as typeof fetch;
    const request = makeRequest(PUBLIC_SLUG, { method: "HEAD" });
    const res = await handleDownload({ ...encEnv, DEBUG_MODE: true }, PUBLIC_SLUG, request, failFetch);

    expect(res.status).toBe(503);
    expect(warn).toHaveBeenCalledExactlyOnceWith({
      event: "s3_download_error",
      method: "HEAD",
      status: 403,
      code: "AccessDenied",
      requestId: "req-head",
      requestHeaders: ["If-Match"],
    });
  });

  it("S3 错误体停止传输时仍返回 503", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-stalled-error" });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const cancel = vi.fn();
    const failFetch = (async () => new Response(new ReadableStream<Uint8Array>({ cancel }), { status: 400 })) as typeof fetch;
    const res = await handleDownload({ ...encEnv, DEBUG_MODE: "TRUE" }, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), failFetch);

    expect(res.status).toBe(503);
    expect(cancel).toHaveBeenCalled();
    expect(warn).toHaveBeenCalledExactlyOnceWith({
      event: "s3_download_error",
      method: "GET",
      status: 400,
      code: undefined,
      requestId: undefined,
      requestHeaders: ["If-Match"],
    });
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

describe("handleDownload（Workers Cache 与 Range）", () => {
  it("冷缓存回源，平台命中只转发文件，内部请求不携带客户端凭据", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-cache" });
    const { fetch, calls } = makeS3Fetch();
    const request = makeRequest(PUBLIC_SLUG, { headers: { Cookie: "session=test" } });
    const cache = vi.fn(cacheMiss(fetch));
    const miss = await handleDownload(encEnv, PUBLIC_SLUG, request, fetch, cache);
    expect(miss.headers.get("X-ResourceHub-Cache")).toBe("MISS");
    expect(await miss.text()).toBe("hello-world");
    const [snapshot, innerRequest] = cache.mock.calls[0];
    expect(innerRequest.url).toBe(DOWNLOAD_CACHE_URL);
    expect([...innerRequest.headers]).toEqual([]);
    expect(snapshot).toEqual({
      slug: PUBLIC_SLUG, resourceId: "res-1", resourceRevision: 1, objectVersion: "v-cache",
      backendId: "backend-1", backendRevision: 1,
    });
    expect(calls[0].headers.get("If-Match")).toBe('"v-cache"');

    const hit = await handleDownload(encEnv, PUBLIC_SLUG, request, fetch, async () => new Response("hello-world", {
      headers: { ETag: '"v-cache"', "CF-Cache-Status": "HIT", "Cache-Control": "public, max-age=60" },
    }));
    expect(hit.headers.get("X-ResourceHub-Cache")).toBe("HIT");
    expect(hit.headers.get("Cache-Control")).toBe("private, no-store");
    expect(hit.headers.has("CF-Cache-Status")).toBe(false);
    expect(await hit.text()).toBe("hello-world");
    expect(calls).toHaveLength(1);
  });

  it("后端和资源修订变化后使用新快照，旧缓存冷回源时拒绝", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-old" });
    const { fetch, calls } = makeS3Fetch();
    const cache = vi.fn(cacheMiss(fetch));
    const first = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), fetch, cache);
    await first.text();
    await env.DB.batch([
      env.DB.prepare("UPDATE resources SET revision = revision + 1, object_version = 'v-new' WHERE id = 'res-1'"),
      env.DB.prepare("UPDATE s3_backends SET revision = revision + 1 WHERE id = 'backend-1'"),
    ]);
    const stale = await serveCachedDownload(encEnv, ...cache.mock.calls[0], fetch);
    expect(stale.status).toBe(503);
    expect(stale.headers.get("Cache-Control")).toBe("private, no-store");
    expect(calls).toHaveLength(1);
    const second = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), fetch, cache);
    await second.text();
    expect(cache.mock.calls[1][0]).toMatchObject({ objectVersion: "v-new", resourceRevision: 2, backendRevision: 2 });
    expect(calls[1].headers.get("If-Match")).toBe('"v-new"');
  });

  it("冷缓存的 Range 保持正常，命中后透传平台生成的 206", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-range" });
    const { fetch, calls } = makeS3Fetch();
    const range = makeRequest(PUBLIC_SLUG, { headers: { Range: "bytes=0-4" } });
    const miss = await handleDownload(encEnv, PUBLIC_SLUG, range, fetch, cacheMiss(fetch));
    expect(miss.status).toBe(206);
    expect(miss.headers.get("X-ResourceHub-Cache")).toBe("MISS");
    expect(await miss.text()).toBe("hello");
    expect(calls[0].headers.get("Range")).toBe("bytes=0-4");

    const hit = await handleDownload(encEnv, PUBLIC_SLUG, range, fetch, async (_, request) => {
      expect(request.headers.get("Range")).toBe("bytes=0-4");
      return new Response("hello", { status: 206, headers: {
        ETag: '"v-range"', "Content-Range": "bytes 0-4/11", "Content-Length": "5", "CF-Cache-Status": "HIT",
      } });
    });
    expect(hit.status).toBe(206);
    expect(hit.headers.get("Content-Range")).toBe("bytes 0-4/11");
    expect(hit.headers.get("Content-Length")).toBe("5");
    expect(hit.headers.get("X-ResourceHub-Cache")).toBe("HIT");
    expect(await hit.text()).toBe("hello");
    expect(calls).toHaveLength(1);
  });

  it("同时含 Range 与普通条件头或发布大小超限时直接回源", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-bypass" });
    const { fetch, calls } = makeS3Fetch();
    const cache = vi.fn(cacheMiss(fetch));
    const conditionalRange = makeRequest(PUBLIC_SLUG, { headers: { Range: "bytes=0-4", "If-None-Match": '"older"' } });
    const partial = await handleDownload(encEnv, PUBLIC_SLUG, conditionalRange, fetch, cache);
    expect(partial.status).toBe(206);
    expect(partial.headers.get("X-ResourceHub-Cache")).toBe("BYPASS");
    expect(await partial.text()).toBe("hello");
    expect(calls[0].headers.get("If-None-Match")).toBe('"older"');

    await env.DB.prepare("UPDATE resources SET file_size = ? WHERE id = 'res-1'").bind(513 * 1024 * 1024).run();
    const large = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), fetch, cache);
    expect(large.headers.get("X-ResourceHub-Cache")).toBe("BYPASS");
    await large.text();
    expect(cache).not.toHaveBeenCalled();
    expect(calls).toHaveLength(2);
  });

  it("冷缓存不能写入完整响应时以原 Range 直接读取", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-range-fallback" });
    const { fetch, calls } = makeS3Fetch();
    const range = makeRequest(PUBLIC_SLUG, { headers: { Range: "bytes=0-4" } });
    const partial = await handleDownload(encEnv, PUBLIC_SLUG, range, fetch, async () =>
      new Response("hello-world", { headers: { "Cache-Control": "private, no-store", ETag: '"v-range-fallback"' } }));
    expect(partial.status).toBe(206);
    expect(partial.headers.get("X-ResourceHub-Cache")).toBe("MISS");
    expect(await partial.text()).toBe("hello");
    expect(calls[0].headers.get("Range")).toBe("bytes=0-4");
  });

  it("416 不透传 S3 错误体，平台的 304 可以标记为命中", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-conditional" });
    const { fetch } = makeS3Fetch();
    const range = makeRequest(PUBLIC_SLUG, { headers: { Range: "bytes=99999-" } });
    const invalidRange = await handleDownload(encEnv, PUBLIC_SLUG, range, fetch, cacheMiss(fetch));
    expect(invalidRange.status).toBe(416);
    expect(invalidRange.headers.get("X-ResourceHub-Cache")).toBe("MISS");
    expect(await invalidRange.text()).toBe("");

    const conditional = makeRequest(PUBLIC_SLUG, { headers: { "If-None-Match": '"v-conditional"' } });
    const notModified = await handleDownload(encEnv, PUBLIC_SLUG, conditional, fetch, async () =>
      new Response(null, { status: 304, headers: { "CF-Cache-Status": "HIT" } }));
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("X-ResourceHub-Cache")).toBe("HIT");
  });

  it("后台切换访问权限或下架后，未经授权请求不会触发缓存入口", async () => {
    await seed({ resourceSlug: PUBLIC_SLUG, published: true, permissions: [], objectVersion: "v-unpub" });
    const { fetch } = makeS3Fetch();
    const cache = vi.fn(cacheMiss(fetch));
    await env.DB.prepare("UPDATE resources SET access_mode = 'restricted', permissions_json = '[\"beta\"]' WHERE id = 'res-1'").run();
    const restricted = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), fetch, cache);
    expect(restricted.status).toBe(302);
    await env.DB.prepare("UPDATE resources SET published = 0 WHERE id = 'res-1'").run();
    const missing = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), fetch, cache);
    expect(missing.status).toBe(404);
    expect(cache).not.toHaveBeenCalled();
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
    const response = await handleDownload(encEnv, PUBLIC_SLUG, makeRequest(PUBLIC_SLUG), fetchImpl, cacheMiss(fetchImpl));
    expect(response.headers.get("Content-Length")).toBe("11");
    const reader = response.body!.getReader();
    const encoder = new TextEncoder();
    source.enqueue(encoder.encode("hello"));
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("hello");
    source.enqueue(encoder.encode("-world"));
    source.close();
    expect(new TextDecoder().decode((await reader.read()).value)).toBe("-world");
    expect((await reader.read()).done).toBe(true);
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
