import { describe, expect, it } from "vitest";
import { cacheDownloadResponse } from "./cache";

function upstream(headers: HeadersInit, status = 200): Response {
  return new Response("hello-cache", { status, headers });
}

describe("Workers Cache 内部响应", () => {
  it("仅用可信响应头缓存完整对象，复用响应体流及其长度", async () => {
    const source = upstream({
      "Content-Length": "11", "Content-Type": "application/zip", ETag: '"e1"',
      "x-amz-internal": "storage", "CF-Cache-Status": "HIT", "Cache-Control": "public, max-age=99999999",
    });
    const response = cacheDownloadResponse(source, "60");
    expect(response.body).toBe(source.body);
    expect(response.headers.get("Cache-Control")).toBe("public, max-age=60, must-revalidate");
    expect(response.headers.get("Content-Length")).toBe("11");
    expect(response.headers.get("ETag")).toBe('"e1"');
    expect(response.headers.has("x-amz-internal")).toBe(false);
    expect(response.headers.has("CF-Cache-Status")).toBe(false);
    expect(new TextDecoder().decode(await response.arrayBuffer())).toBe("hello-cache");
  });

  it.each([
    upstream({}),
    upstream({ "Content-Length": "0" }),
    upstream({ "Content-Length": String(513 * 1024 * 1024) }),
    upstream({ "Content-Length": "11", "Content-Encoding": "gzip" }),
    upstream({ "Content-Length": "11", "Set-Cookie": "auth=test" }),
    upstream({ "Content-Length": "11", "Content-Range": "bytes 0-10/14" }, 206),
  ])("不能写入的响应显式禁用缓存", async (source) => {
    const response = cacheDownloadResponse(source);
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(response.headers.has("Set-Cookie")).toBe(false);
    await response.body?.cancel();
  });
});
