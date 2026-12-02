// S3 客户端：SigV4 请求头签名（aws4fetch AwsV4Signer）+ 连接测试
// 禁止跟随重定向（SSRF 对策）；不生成预签名 URL（需求第 11 节）
import { AwsV4Signer } from "aws4fetch";
import { buildBucketUrl } from "./url";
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
