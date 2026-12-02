// S3 后端 CRUD 业务：输入校验、凭据加密、D1 读写、引用检查
import { ConfigError } from "../auth/config";
import { decryptSecret, encryptSecret } from "./crypto";
import { isValidBucketName, parseEndpoint, ValidationError } from "./url";
import type { BackendInput, BackendRecord, BackendSummary, ConnectionTestResult } from "./types";
import { headBucket } from "./client";
import type { Env } from "../types";

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export class NotFoundError extends Error {
  constructor(message = "对象不存在") {
    super(message);
    this.name = "NotFoundError";
  }
}

interface BackendRow {
  id: string;
  name: string;
  endpoint: string;
  region: string;
  bucket: string;
  access_key_id: string;
  secret_encrypted: string;
  path_style: number;
  enabled: number;
  created_at: string;
  updated_at: string;
}

function rowToRecord(row: BackendRow): BackendRecord {
  return {
    id: row.id,
    name: row.name,
    endpoint: row.endpoint,
    region: row.region,
    bucket: row.bucket,
    accessKeyId: row.access_key_id,
    secretEncrypted: row.secret_encrypted,
    pathStyle: row.path_style === 1,
    enabled: row.enabled === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 对外返回摘要：永不包含 Secret */
export function toSummary(record: BackendRecord): BackendSummary {
  return {
    id: record.id,
    name: record.name,
    endpoint: record.endpoint,
    region: record.region,
    bucket: record.bucket,
    accessKeyId: record.accessKeyId,
    pathStyle: record.pathStyle,
    enabled: record.enabled,
    hasSecret: true,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

function validateInput(input: BackendInput, requireSecret: boolean): void {
  if (!input.name?.trim()) throw new ValidationError("name 不能为空");
  if (input.name.trim().length > 100) throw new ValidationError("name 过长（最多 100 字符）");
  parseEndpoint(input.endpoint);
  if (!input.region?.trim()) throw new ValidationError("region 不能为空");
  if (!input.bucket?.trim()) throw new ValidationError("bucket 不能为空");
  if (!input.accessKeyId?.trim()) throw new ValidationError("accessKeyId 不能为空");
  if (requireSecret && !input.secretAccessKey) throw new ValidationError("secretAccessKey 不能为空");
  if (input.pathStyle !== true && input.pathStyle !== false) throw new ValidationError("pathStyle 必须为布尔值");
  if (!input.pathStyle && !isValidBucketName(input.bucket.trim())) {
    throw new ValidationError("virtual-hosted 寻址要求 bucket 符合 DNS 名规范");
  }
}

function notFound(): never {
  throw new NotFoundError("存储后端不存在");
}

/** D1 唯一约束冲突检测（不同实现错误消息措辞可能不同） */
function isUniqueViolation(e: unknown): boolean {
  const msg = e instanceof Error ? e.message : String(e);
  return /unique/i.test(msg) || /constraint/i.test(msg);
}

export async function listBackends(db: D1Database): Promise<BackendSummary[]> {
  const { results } = await db
    .prepare("SELECT * FROM s3_backends ORDER BY name ASC")
    .all<BackendRow>();
  return results.map(rowToRecord).map(toSummary);
}

export async function getBackendRecord(db: D1Database, id: string): Promise<BackendRecord> {
  const row = await db.prepare("SELECT * FROM s3_backends WHERE id = ?").bind(id).first<BackendRow>();
  if (!row) notFound();
  return rowToRecord(row);
}

export async function getBackendSummary(db: D1Database, id: string): Promise<BackendSummary> {
  return toSummary(await getBackendRecord(db, id));
}

export async function createBackend(db: D1Database, env: Env, input: BackendInput): Promise<BackendSummary> {
  validateInput(input, true);
  const secretEncrypted = await encryptSecret(env, input.secretAccessKey!);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    await db
      .prepare(
        "INSERT INTO s3_backends (id, name, endpoint, region, bucket, access_key_id, secret_encrypted, path_style, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        id,
        input.name.trim(),
        input.endpoint,
        input.region.trim(),
        input.bucket.trim(),
        input.accessKeyId.trim(),
        secretEncrypted,
        input.pathStyle ? 1 : 0,
        input.enabled === false ? 0 : 1,
        now,
        now,
      )
      .run();
  } catch (e) {
    if (isUniqueViolation(e)) {
      throw new ConflictError("存储名称已存在");
    }
    throw e;
  }
  return getBackendSummary(db, id);
}

export async function updateBackend(db: D1Database, env: Env, id: string, input: BackendInput): Promise<BackendSummary> {
  const existing = await getBackendRecord(db, id);
  validateInput(input, false);
  const secretEncrypted = input.secretAccessKey
    ? await encryptSecret(env, input.secretAccessKey)
    : existing.secretEncrypted;
  try {
    await db
      .prepare(
        "UPDATE s3_backends SET name = ?, endpoint = ?, region = ?, bucket = ?, access_key_id = ?, secret_encrypted = ?, path_style = ?, enabled = ?, updated_at = ? WHERE id = ?",
      )
      .bind(
        input.name.trim(),
        input.endpoint,
        input.region.trim(),
        input.bucket.trim(),
        input.accessKeyId.trim(),
        secretEncrypted,
        input.pathStyle ? 1 : 0,
        (input.enabled ?? existing.enabled) ? 1 : 0,
        new Date().toISOString(),
        id,
      )
      .run();
  } catch (e) {
    if (isUniqueViolation(e)) {
      throw new ConflictError("存储名称已存在");
    }
    throw e;
  }
  return getBackendSummary(db, id);
}

export async function setBackendEnabled(db: D1Database, id: string, enabled: boolean): Promise<BackendSummary> {
  const record = await getBackendRecord(db, id);
  await db
    .prepare("UPDATE s3_backends SET enabled = ?, updated_at = ? WHERE id = ?")
    .bind(enabled ? 1 : 0, new Date().toISOString(), id)
    .run();
  return toSummary({ ...record, enabled });
}

/** 删除后端：存在资源引用时拒绝（409），保护引用关系 */
export async function deleteBackend(db: D1Database, id: string): Promise<void> {
  await getBackendRecord(db, id);
  const ref = await db
    .prepare("SELECT COUNT(*) AS n FROM resources WHERE backend_id = ?")
    .bind(id)
    .first<{ n: number }>();
  if (ref && ref.n > 0) {
    throw new ConflictError("该存储后端存在已发布资源引用，禁止删除");
  }
  await db.prepare("DELETE FROM s3_backends WHERE id = ?").bind(id).run();
}

/** 连接测试：解密凭据并 HeadBucket；结果无论成败均返回（通用化消息，不回显 S3 细节） */
export async function testBackend(db: D1Database, env: Env, id: string): Promise<ConnectionTestResult> {
  const record = await getBackendRecord(db, id);
  let secretAccessKey: string;
  try {
    secretAccessKey = await decryptSecret(env, record.secretEncrypted);
  } catch (e) {
    if (e instanceof ConfigError) throw e;
    return { ok: false, message: "连接失败：凭据解密异常" };
  }
  return headBucket({
    endpoint: record.endpoint,
    region: record.region,
    bucket: record.bucket,
    pathStyle: record.pathStyle,
    accessKeyId: record.accessKeyId,
    secretAccessKey,
  });
}
