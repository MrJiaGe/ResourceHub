// S3 Endpoint 解析、寻址模式与 SSRF 基础防护
export class ValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ValidationError";
  }
}

/** 解析 S3 Endpoint：必须为合法 https URL 且含主机名（fail closed） */
export function parseEndpoint(endpoint: string, allowedHosts?: string): URL {
  if (typeof endpoint !== "string") throw new ValidationError("endpoint 必须为字符串");
  let url: URL;
  try {
    url = new URL(endpoint);
  } catch {
    throw new ValidationError("endpoint 不是合法的 URL");
  }
  if (url.protocol !== "https:") {
    throw new ValidationError("endpoint 必须使用 https");
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  const localName = /(^|\.)(localhost|local|internal|lan|onion)$/.test(host) || /(^|\.)home\.arpa$/.test(host);
  if (!host.includes(".") || host.startsWith("[") || /^[\d.]+$/.test(host) || localName) {
    throw new ValidationError("endpoint 必须使用公开 DNS 主机名");
  }
  if (url.username || url.password) throw new ValidationError("endpoint 不允许包含用户信息");
  if (allowedHosts?.trim() && !allowedHosts.split(",").some((hostName) => hostName.trim().toLowerCase() === host)) {
    throw new ValidationError("endpoint 不在允许的 S3 主机列表中");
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

export function isValidPathBucketName(bucket: string): boolean {
  return /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,254}$/.test(bucket);
}

/**
 * 构建 Bucket 级访问 URL。
 * path-style:   https://host[:port]/bucket
 * virtual-hosted: https://bucket.host[:port]（要求 bucket 满足 DNS 规范）
 */
export function buildBucketUrl(endpoint: string, bucket: string, pathStyle: boolean): URL {
  const base = parseEndpoint(endpoint);
  if (!isValidPathBucketName(bucket)) throw new ValidationError("bucket 名称不合法");
  if (pathStyle) {
    const url = new URL(base.toString());
    url.pathname = `/${bucket}`;
    url.search = "";
    url.hash = "";
    return url;
  }
  if (!isValidBucketName(bucket)) {
    throw new ValidationError("virtual-hosted 寻址要求 bucket 符合 DNS 名规范");
  }
  const host = base.hostname.endsWith(".") ? base.hostname.slice(0, -1) : base.hostname;
  const port = base.port ? `:${base.port}` : "";
  return new URL(`https://${bucket}.${host}${port}`);
}

/** 对象 Key 校验：拒绝 `..`、前导 `/`、反斜杠与空串；允许嵌套路径（fail closed） */
export function validateObjectKey(key: string): void {
  if (typeof key !== "string" || !key.trim()) {
    throw new ValidationError("objectKey 不能为空");
  }
  if (key.includes("\\")) {
    throw new ValidationError("objectKey 不允许包含反斜杠");
  }
  if (key.startsWith("/")) {
    throw new ValidationError("objectKey 不允许以 / 开头");
  }
  const segments = key.split("/");
  if (segments.some((s) => s === "." || s === ".." || s.length === 0)) {
    throw new ValidationError("objectKey 包含非法路径段");
  }
}

/** 构建对象级访问 URL（在 bucket URL 基础上追加 key，各段单独编码） */
export function buildObjectUrl(endpoint: string, bucket: string, objectKey: string, pathStyle: boolean): URL {
  validateObjectKey(objectKey);
  const bucketUrl = buildBucketUrl(endpoint, bucket, pathStyle);
  const encoded = objectKey.split("/").map((s) => encodeURIComponent(s)).join("/");
  const url = new URL(bucketUrl.toString());
  url.pathname = `${url.pathname.replace(/\/$/, "")}/${encoded}`;
  return url;
}
