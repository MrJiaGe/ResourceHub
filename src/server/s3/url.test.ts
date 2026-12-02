import { describe, expect, it } from "vitest";
import { buildBucketUrl, isValidBucketName, parseEndpoint, ValidationError } from "./url";

describe("parseEndpoint", () => {
  it("接受合法 https endpoint", () => {
    const url = parseEndpoint("https://s3.example.com");
    expect(url.hostname).toBe("s3.example.com");
    expect(url.protocol).toBe("https:");
  });

  it("拒绝 http 与非法 URL", () => {
    expect(() => parseEndpoint("http://s3.example.com")).toThrow(ValidationError);
    expect(() => parseEndpoint("ftp://s3.example.com")).toThrow(ValidationError);
    expect(() => parseEndpoint("not a url")).toThrow(ValidationError);
    expect(() => parseEndpoint("")).toThrow(ValidationError);
  });
});

describe("isValidBucketName", () => {
  it("接受合规 DNS 名", () => {
    expect(isValidBucketName("my-bucket")).toBe(true);
    expect(isValidBucketName("my.bucket.name")).toBe(true);
    expect(isValidBucketName("a1b")).toBe(true);
  });

  it("拒绝不合规名称", () => {
    expect(isValidBucketName("ab")).toBe(false); // 过短（S3 最短 3 字符）
    expect(isValidBucketName("a1")).toBe(false);
    expect(isValidBucketName("UPPER")).toBe(false);
    expect(isValidBucketName("-start")).toBe(false);
    expect(isValidBucketName("end-")).toBe(false);
    expect(isValidBucketName("a..b")).toBe(false);
    expect(isValidBucketName("")).toBe(false);
  });
});

describe("buildBucketUrl", () => {
  it("path-style 构建为 https://host/bucket", () => {
    const url = buildBucketUrl("https://s3.example.com", "my-bucket", true);
    expect(url.toString()).toBe("https://s3.example.com/my-bucket");
  });

  it("path-style 保留端口并清除查询串", () => {
    const url = buildBucketUrl("https://s3.example.com:9000/?x=1", "b", true);
    expect(url.toString()).toBe("https://s3.example.com:9000/b");
  });

  it("virtual-hosted 构建为 https://bucket.host", () => {
    const url = buildBucketUrl("https://s3.example.com", "my-bucket", false);
    expect(url.toString()).toBe("https://my-bucket.s3.example.com/");
  });

  it("virtual-hosted 保留端口", () => {
    const url = buildBucketUrl("https://s3.example.com:9000", "my-bucket", false);
    expect(url.toString()).toBe("https://my-bucket.s3.example.com:9000/");
  });

  it("virtual-hosted 拒绝不合规 bucket 名（DNS 规范）", () => {
    expect(() => buildBucketUrl("https://s3.example.com", "my_bucket", false)).toThrow(ValidationError);
    expect(() => buildBucketUrl("https://s3.example.com", "ab", false)).toThrow(ValidationError);
  });

  it("endpoint 非 https 时拒绝（SSRF 基础防护）", () => {
    expect(() => buildBucketUrl("http://s3.example.com", "my-bucket", true)).toThrow(ValidationError);
  });
});
