import { getObject, parseObjectETag } from "../s3/client";
import { getS3Credentials } from "../s3/service";
import type { BackendRecord } from "../s3/types";
import type { Env } from "../types";
import { withS3DownloadDiagnostics } from "./diagnostics";

export const NO_STORE = "private, no-store";

/** 只传递下载协议需要的头，断点请求必须匹配已发布的强 ETag。 */
export function objectRequestHeaders(source: Headers, version: string): Headers {
  const headers = new Headers();
  for (const name of ["If-None-Match", "If-Modified-Since"]) {
    const value = source.get(name);
    if (value) headers.set(name, value);
  }
  const ifRange = source.get("If-Range");
  const range = source.get("Range");
  if (range && (ifRange === null || ifRange === `"${version}"`)) headers.set("Range", range);
  return headers;
}

export function hasObjectCondition(headers: Headers): boolean {
  return headers.has("If-None-Match") || headers.has("If-Modified-Since");
}

/** 每次回源都签入已发布 ETag，避免传输发布后的替换对象。 */
export async function fetchPublishedObject(
  env: Env, backend: BackendRecord, objectKey: string, version: string, headers: Headers, fetchImpl: typeof fetch,
): Promise<Response> {
  return getObject(await getS3Credentials(env, backend), objectKey, withS3DownloadDiagnostics(env.DEBUG_MODE, fetchImpl), {
    ...Object.fromEntries(headers),
    "If-Match": `"${version}"`,
  });
}

export function isPublishedResponse(response: Response, version: string, requestHeaders: Headers): boolean {
  const hasRange = requestHeaders.has("Range");
  if (response.status === 304) return hasObjectCondition(requestHeaders);
  if (response.status === 416) return hasRange;
  return (response.status === 200 || (response.status === 206 && hasRange)) &&
    version === parseObjectETag(response.headers.get("ETag"));
}

/** 保留已知长度的流式响应，以便 Cloudflare 可以生成 Range 响应。 */
export function objectResponseBody(source: Response): ReadableStream | null {
  if (source.status === 304 || source.status === 416) return null;
  const length = source.headers.get("Content-Length");
  if (!source.body || !length || !/^\d+$/.test(length) || source.headers.has("Content-Encoding")) return source.body;
  const size = Number(length);
  if (!Number.isSafeInteger(size) || size === 0) return source.body;
  const stream = new FixedLengthStream(size);
  // workerd 的 FixedLengthStream 之间需要显式转发，保持背压和取消语义。
  const reader = source.body.getReader();
  const writer = stream.writable.getWriter();
  void (async () => {
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) break;
        await writer.write(chunk.value);
      }
      await writer.close();
    } catch (error) {
      void reader.cancel(error).catch(() => undefined);
      await writer.abort(error).catch(() => undefined);
    } finally {
      reader.releaseLock();
    }
  })();
  return stream.readable;
}

export function objectResponseHeaders(source: Headers, status: number): Headers {
  const headers = new Headers();
  for (const name of ["content-type", "content-length", "content-encoding", "etag", "last-modified", "content-range", "accept-ranges"]) {
    if ((status === 304 || status === 416) && ["content-length", "content-type", "content-encoding"].includes(name)) continue;
    const value = source.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}
