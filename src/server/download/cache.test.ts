import { describe, expect, it } from "vitest";
import { buildCacheKey, matchCache, matchCacheRange, putCache, CACHE_INTERNAL_HOST } from "./cache";

describe("buildCacheKey", () => {
  it("键包含 backendId、objectVersion 与编码后的 objectKey", () => {
    const req = buildCacheKey("backend-1", "apps/launcher.zip", "abc123");
    expect(req.method).toBe("GET");
    expect(req.url).toBe(`https://${CACHE_INTERNAL_HOST}/v2/%3Abackend-1/%3A/%3Aabc123/%3Aapps%2Flauncher.zip`);
  });

  it("独立编码各字段，且后端修订不同产生不同键", () => {
    const key = buildCacheKey("backend-1", "apps/launcher.zip", "../v1?#", "rev-1");
    expect(key.url).toContain("/%3A..%2Fv1%3F%23/");
    expect(buildCacheKey("backend-1", "apps/launcher.zip", "../v1?#", "rev-2").url).not.toBe(key.url);
  });
});

describe("caches.default 集成（workerd 真实缓存）", () => {
  it("put 后完整 match 命中且头一致", async () => {
    const key = buildCacheKey("t-backend", "path/file.bin", "v-int-1");
    const upstream = new Response("hello-cache", {
      status: 200,
      headers: { "content-type": "application/zip", "content-length": "11", etag: '"e1"', "x-amz-internal": "leak" },
    });
    await putCache(key, upstream, {});

    const cached = await matchCache(key);
    expect(cached).not.toBeNull();
    expect(cached!.status).toBe(200);
    expect(await cached!.text()).toBe("hello-cache");
    expect(cached!.headers.get("content-type")).toBe("application/zip");
    expect(cached!.headers.get("etag")).toBe('"e1"');
    // 存储级 TTL 头存在（供 Cache API 内部生命周期使用，客户端头由引擎重写）
    expect(cached!.headers.get("cache-control")).toContain("max-age=");
  });

  it("带 Range 的 match 由缓存转换为 206", async () => {
    const key = buildCacheKey("t-backend", "path/file.bin", "v-int-1");
    const cached = await matchCacheRange(key, "bytes=0-4");
    expect(cached).not.toBeNull();
    expect(cached!.status).toBe(206);
    expect(await cached!.text()).toBe("hello");
    expect(cached!.headers.get("content-range")).toBe("bytes 0-4/11");
  });

  it("未命中返回 null（不抛异常）", async () => {
    const key = buildCacheKey("t-backend", "no-such.bin", "v-none");
    expect(await matchCache(key)).toBeNull();
    expect(await matchCacheRange(key, "bytes=0-1")).toBeNull();
  });

  it("无 body / 无 Content-Length / 超限不写缓存", async () => {
    const noBody = buildCacheKey("t-backend", "a.bin", "v-nb");
    await putCache(noBody, new Response(null, { status: 200 }), {});
    expect(await matchCache(noBody)).toBeNull();

    const noLength = buildCacheKey("t-backend", "b.bin", "v-nl");
    await putCache(noLength, new Response("x"), {});
    expect(await matchCache(noLength)).toBeNull();

    const oversize = buildCacheKey("t-backend", "c.bin", "v-big");
    await putCache(
      oversize,
      new Response("x", { status: 200, headers: { "content-length": String(513 * 1024 * 1024) } }),
      {},
    );
    expect(await matchCache(oversize)).toBeNull();
  });
});
