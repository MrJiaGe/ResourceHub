// S3 Endpoint 解析、寻址模式与 SSRF 基础防护
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

/** 解析 S3 Endpoint：必须为合法 https URL 且含主机名（fail closed） */
export function parseEndpoint(endpoint: string): URL {
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new ValidationError("endpoint 不是合法的 URL");
  }
  if (url.protocol !== "https:") {
    throw new ValidationError("endpoint 必须使用 https");
  }
  if (!url.hostname) {
    throw new ValidationError("endpoint 缺少主机名");
  }
  return url;
}

/**
 * Bucket 名校验（DNS 兼容规范，virtual-hosted 寻址强制要求）：
 * 3-63 字符，小写字母/数字/连字符/点，首尾为字母或数字，不允许连续点。
 */
export function isValidBucketName(bucket: string): boolean {
  return /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket) && !bucket.includes("..");
}

/**
 * 构建 Bucket 级访问 URL。
 * path-style:   https://host[:port]/bucket
 * virtual-hosted: https://bucket.host[:port]（要求 bucket 满足 DNS 规范）
 */
export function buildBucketUrl(endpoint: string, bucket: string, pathStyle: boolean): URL {
  const base = parseEndpoint(endpoint);
  if (pathStyle) {
    const url = new URL(base.toString());
    url.pathname = `/${bucket}`;
    url.search = "";
    return url;
  }
  if (!isValidBucketName(bucket)) {
    throw new ValidationError("virtual-hosted 寻址要求 bucket 符合 DNS 名规范");
  }
  const host = base.hostname.endsWith(".") ? base.hostname.slice(0, -1) : base.hostname;
  const port = base.port ? `:${base.port}` : "";
  return new URL(`https://${bucket}.${host}${port}`);
}
