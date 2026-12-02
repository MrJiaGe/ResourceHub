import { describe, expect, it } from "vitest";
import { headBucket, type S3FetchLike } from "./client";

const base = {
  endpoint: "https://s3.example.com",
  region: "us-east-1",
  bucket: "my-bucket",
  pathStyle: true,
  accessKeyId: "AKID",
  secretAccessKey: "SECRET",
};

function capturingFetch(response: () => Response): { fetch: S3FetchLike; calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  return {
    calls,
    fetch: async (input, init) => {
      calls.push({ url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url, init });
      return response();
    },
  };
}

describe("headBucket（SigV4 连接测试）", () => {
  it("成功响应返回 ok 且请求包含 SigV4 签名头", async () => {
    const { fetch, calls } = capturingFetch(() => new Response(null, { status: 200 }));
    const result = await headBucket(base, fetch);
    expect(result.ok).toBe(true);
    expect(result.status).toBe(200);

    expect(calls.length).toBe(1);
    const headers = calls[0].init!.headers as Headers;
    expect(calls[0].init!.method).toBe("HEAD");
    expect(calls[0].url).toBe("https://s3.example.com/my-bucket");
    expect(headers.get("authorization")!.startsWith("AWS4-HMAC-SHA256 ")).toBe(true);
    expect(headers.get("x-amz-date")).toBeTruthy();
    expect(headers.get("x-amz-content-sha256")).toBeTruthy();
    expect(headers.get("x-amz-security-token")).toBeNull(); // 无会话令牌
  });

  it("virtual-hosted 寻址请求正确的 URL", async () => {
    const { fetch, calls } = capturingFetch(() => new Response(null, { status: 200 }));
    await headBucket({ ...base, pathStyle: false }, fetch);
    expect(calls[0].url).toBe("https://my-bucket.s3.example.com/");
  });

  it("4xx 返回 ok:false 且信息通用", async () => {
    const { fetch } = capturingFetch(() => new Response("AccessDenied", { status: 403 }));
    const result = await headBucket(base, fetch);
    expect(result.ok).toBe(false);
    expect(result.status).toBe(403);
    expect(result.message).toBe("连接失败（HTTP 403）");
    expect(result.message).not.toContain("AccessDenied");
  });

  it("3xx 重定向不跟随且判为失败（仅一次请求）", async () => {
    const { fetch, calls } = capturingFetch(() => new Response(null, { status: 302, headers: { Location: "https://evil.example.com" } }));
    const result = await headBucket(base, fetch);
    expect(result.ok).toBe(false);
    expect(calls.length).toBe(1);
    expect(calls[0].init!.redirect).toBe("manual");
  });

  it("网络错误返回 ok:false 且信息通用", async () => {
    const fetch: S3FetchLike = async () => {
      throw new Error("connection refused to https://s3.example.com");
    };
    const result = await headBucket(base, fetch);
    expect(result.ok).toBe(false);
    expect(result.message).toBe("连接失败（网络错误或配置无效）");
    expect(result.message).not.toContain("s3.example.com");
  });

  it("endpoint 配置无效时直接失败（不发起请求）", async () => {
    const { fetch, calls } = capturingFetch(() => new Response(null, { status: 200 }));
    const result = await headBucket({ ...base, endpoint: "http://s3.example.com" }, fetch);
    expect(result.ok).toBe(false);
    expect(calls.length).toBe(0);
  });
});
