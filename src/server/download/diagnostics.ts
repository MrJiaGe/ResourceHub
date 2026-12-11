import type { Env } from "../types";

const MAX_ERROR_BYTES = 4096;
const ERROR_READ_TIMEOUT_MS = 500;
const S3_REQUEST_HEADERS = ["If-Match", "If-None-Match", "If-Modified-Since", "Range"];
const ERROR_CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_-]{0,63}$/;
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** 只读取错误响应的前缀。响应流出错或超时时仍可记录 HTTP 状态。 */
async function readErrorPrefix(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";

  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const deadline = new Promise<undefined>((resolve) => {
    timeoutId = setTimeout(() => resolve(undefined), ERROR_READ_TIMEOUT_MS);
  });
  const decoder = new TextDecoder();
  let remaining = MAX_ERROR_BYTES;
  let prefix = "";
  try {
    while (remaining > 0) {
      const chunk = await Promise.race([reader.read(), deadline]);
      if (!chunk || chunk.done) break;
      const bytes = chunk.value.subarray(0, remaining);
      remaining -= bytes.byteLength;
      prefix += decoder.decode(bytes, { stream: true });
      if (prefix.includes("</Error>")) break;
    }
  } catch {
    // 诊断读取失败时仍保留状态和已读到的错误字段。
  } finally {
    clearTimeout(timeoutId);
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return prefix;
}

/** 为下载回源启用可选日志，只记录固定字段和实际发出的请求头名称。 */
export function withS3DownloadDiagnostics(debugMode: Env["DEBUG_MODE"], fetchImpl: typeof fetch): typeof fetch {
  const enabled = debugMode === true || (typeof debugMode === "string" && debugMode.trim().toLowerCase() === "true");
  if (!enabled) return fetchImpl;

  return async (input, init) => {
    const response = await fetchImpl(input, init);
    if (response.status < 400) return response;

    const headers = new Headers(init?.headers);
    if (response.status === 416 && headers.has("Range")) return response;

    const method = init?.method === "HEAD" ? "HEAD" : "GET";
    const prefix = method === "GET" ? await readErrorPrefix(response) : "";
    const xml = /^\s*(?:<\?xml[^>]*>\s*)?<Error(?:\s[^>]*)?>/.test(prefix) ? prefix : "";
    const xmlCode = xml.match(/<Code>\s*([A-Za-z][A-Za-z0-9_-]{0,63})\s*<\/Code>/)?.[1];
    const xmlRequestId = xml.match(/<RequestId>\s*([A-Za-z0-9_-]{1,128})\s*<\/RequestId>/)?.[1];
    const headerCode = response.headers.get("x-amz-error-code") ?? "";
    const headerRequestId = response.headers.get("x-amz-request-id") ?? "";
    console.warn({
      event: "s3_download_error",
      method,
      status: response.status,
      code: xmlCode ?? (ERROR_CODE_PATTERN.test(headerCode) ? headerCode : undefined),
      requestId: REQUEST_ID_PATTERN.test(headerRequestId) ? headerRequestId : xmlRequestId,
      requestHeaders: S3_REQUEST_HEADERS.filter((name) => headers.has(name)),
    });
    return response;
  };
}
