// S3 客户端：SigV4 请求头签名（aws4fetch AwsV4Signer）+ 连接测试
// 禁止跟随重定向（SSRF 对策）；不生成预签名 URL（需求第 11 节）
import { AwsV4Signer } from "aws4fetch";
import { buildBucketUrl, buildObjectUrl } from "./url";
import type { ConnectionTestResult } from "./types";

export interface S3FetchLike {
  (input: string | URL | Request, init?: RequestInit): Promise<Response>;
}

export interface S3RequestCredentials {
  endpoint: string;
  region: string;
  bucket: string;
  pathStyle: boolean;
  accessKeyId: string;
  secretAccessKey: string;
}

/**
 * 使用 SigV4 请求头签名执行 HeadBucket 连接测试。
 * 2xx 视为成功；3xx（不跟随）、4xx、5xx、网络错误均为失败，失败信息通用化。
 */
export async function headBucket(
  credentials: S3RequestCredentials,
  fetchImpl: S3FetchLike = fetch,
): Promise<ConnectionTestResult> {
  let url: URL;
  try {
    url = buildBucketUrl(credentials.endpoint, credentials.bucket, credentials.pathStyle);
  } catch {
    return { ok: false, message: "连接失败：后端 endpoint 或 bucket 配置无效" };
  }

  try {
    const signer = new AwsV4Signer({
      method: "HEAD",
      url: url.toString(),
      accessKeyId: credentials.accessKeyId,
      secretAccessKey: credentials.secretAccessKey,
      service: "s3",
      region: credentials.region,
    });
    const signed = await signer.sign();
    // redirect: "manual"——3xx 直接按失败处理，不跟随
    const res = await fetchImpl(signed.url, {
      method: signed.method,
      headers: signed.headers,
      redirect: "manual",
      body: null,
    });
    if (res.status >= 200 && res.status < 300) {
      return { ok: true, status: res.status, message: "连接成功" };
    }
    return { ok: false, status: res.status, message: `连接失败（HTTP ${res.status}）` };
  } catch {
    return { ok: false, message: "连接失败（网络错误或配置无效）" };
  }
}

export interface ObjectMetadataResult {
  ok: boolean;
  status?: number;
  size?: number;
  contentType?: string;
  etag?: string;
  lastModified?: string;
}

async function signAndFetch(
  credentials: S3RequestCredentials,
  method: "GET" | "HEAD",
  objectKey: string,
  fetchImpl: S3FetchLike,
  headers?: Record<string, string>,
): Promise<Response> {
  const url = buildObjectUrl(credentials.endpoint, credentials.bucket, objectKey, credentials.pathStyle);
  const signer = new AwsV4Signer({
    method,
    url: url.toString(),
    headers,
    accessKeyId: credentials.accessKeyId,
    secretAccessKey: credentials.secretAccessKey,
    service: "s3",
    region: credentials.region,
  });
  const signed = await signer.sign();
  return fetchImpl(signed.url, { method: signed.method, headers: signed.headers, redirect: "manual", body: null });
}

/** 接受 S3 的强 ETag，返回未加引号的值供存储。 */
export function parseObjectETag(header: string | null): string | undefined {
  if (!header) return undefined;
  const value = header.startsWith('"') && header.endsWith('"') ? header.slice(1, -1) : header;
  return /^[\x21\x23-\x7e]{1,256}$/.test(value) ? value : undefined;
}

/** HeadObject：采集对象元数据；失败信息通用化 */
export async function headObject(
  credentials: S3RequestCredentials,
  objectKey: string,
  fetchImpl: S3FetchLike = fetch,
  headers?: Record<string, string>,
): Promise<ObjectMetadataResult> {
  try {
    const res = await signAndFetch(credentials, "HEAD", objectKey, fetchImpl, headers);
    if (res.status < 200 || res.status >= 300) {
      await res.body?.cancel().catch(() => undefined);
      return { ok: false, status: res.status };
    }
    const sizeHeader = res.headers.get("content-length");
    const size = sizeHeader && /^\d+$/.test(sizeHeader) ? Number(sizeHeader) : undefined;
    return {
      ok: true,
      status: res.status,
      size: size !== undefined && Number.isSafeInteger(size) ? size : undefined,
      contentType: res.headers.get("content-type") ?? undefined,
      etag: parseObjectETag(res.headers.get("etag")) ?? undefined,
      lastModified: res.headers.get("last-modified") ?? undefined,
    };
  } catch {
    return { ok: false };
  }
}

/** GetObject：返回完整 Response（含流式 body），供下载引擎透传；extraHeaders（如 Range/If-*）参与签名；调用方负责状态码判断 */
export async function getObject(
  credentials: S3RequestCredentials,
  objectKey: string,
  fetchImpl: S3FetchLike = fetch,
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  return signAndFetch(credentials, "GET", objectKey, fetchImpl, extraHeaders);
}
