// S3 后端 CRUD 业务：输入校验、凭据加密、D1 读写、引用检查
import { ConfigError } from "../auth/config";
import { decryptSecret, encryptSecret } from "./crypto";
import { isValidBucketName, isValidPathBucketName, parseEndpoint, ValidationError } from "./url";
import type { BackendInput, BackendRecord, BackendSummary, ConnectionTestResult } from "./types";
import { headBucket, type S3RequestCredentials } from "./client";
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
  revision: number;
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
    revision: row.revision,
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

function validateInput(env: Env, input: BackendInput, requireSecret: boolean): void {
  if (typeof input.name !== "string" || !input.name.trim()) throw new ValidationError("name 不能为空");
  if (input.name.trim().length > 100) throw new ValidationError("name 过长（最多 100 字符）");
  parseEndpoint(input.endpoint, env.S3_ALLOWED_HOSTS);
  if (typeof input.region !== "string" || !input.region.trim()) throw new ValidationError("region 不能为空");
  if (typeof input.bucket !== "string" || !isValidPathBucketName(input.bucket.trim())) {
    throw new ValidationError("bucket 名称不合法");
  }
  if (typeof input.accessKeyId !== "string" || !input.accessKeyId.trim()) throw new ValidationError("accessKeyId 不能为空");
  if ((requireSecret || input.secretAccessKey !== undefined) &&
      (typeof input.secretAccessKey !== "string" || !input.secretAccessKey)) throw new ValidationError("secretAccessKey 不能为空");
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") throw new ValidationError("enabled 必须为布尔值");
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
  return /UNIQUE constraint failed/i.test(msg);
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
  validateInput(env, input, true);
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
  validateInput(env, input, false);
  const sameLocation = input.endpoint === existing.endpoint && input.bucket.trim() === existing.bucket &&
    input.pathStyle === existing.pathStyle;
  const secretEncrypted = input.secretAccessKey
    ? await encryptSecret(env, input.secretAccessKey)
    : existing.secretEncrypted;
  try {
    const result = await db
      .prepare(
        `UPDATE s3_backends SET name = ?, endpoint = ?, region = ?, bucket = ?, access_key_id = ?,
          secret_encrypted = ?, path_style = ?, enabled = ?, updated_at = ?, revision = revision + 1 WHERE id = ? AND revision = ?
          AND (? = 1 OR NOT EXISTS (SELECT 1 FROM resources WHERE backend_id = ?))`,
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
        existing.revision,
        sameLocation ? 1 : 0,
        id,
      )
      .run();
    if (result.meta.changes !== 1) {
      throw new ConflictError("后端已变更，或已有资源引用其存储位置。请刷新或新建后端");
    }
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
    .prepare("UPDATE s3_backends SET enabled = ?, updated_at = ?, revision = revision + 1 WHERE id = ?")
    .bind(enabled ? 1 : 0, new Date().toISOString(), id)
    .run();
  return getBackendSummary(db, record.id);
}

/** 删除后端：存在资源引用时拒绝（409），保护引用关系 */
export async function deleteBackend(db: D1Database, id: string): Promise<void> {
  try {
    const result = await db.prepare("DELETE FROM s3_backends WHERE id = ?").bind(id).run();
    if (result.meta.changes !== 1) notFound();
  } catch (error) {
    if (error instanceof Error && /FOREIGN KEY constraint failed/i.test(error.message)) {
      throw new ConflictError("该存储后端存在资源引用，禁止删除");
    }
    throw error;
  }
}

export async function isBackendEnabled(db: D1Database, id: string): Promise<boolean> {
  const row = await db.prepare("SELECT enabled FROM s3_backends WHERE id = ?").bind(id).first<{ enabled: number }>();
  return row?.enabled === 1;
}

/** 每次回源都校验已存储的 Endpoint，再解密凭据。 */
export async function getS3Credentials(env: Env, backend: BackendRecord): Promise<S3RequestCredentials> {
  parseEndpoint(backend.endpoint, env.S3_ALLOWED_HOSTS);
  return { ...backend, secretAccessKey: await decryptSecret(env, backend.secretEncrypted) };
}

/** 连接测试：解密凭据并 HeadBucket；结果无论成败均返回（通用化消息，不回显 S3 细节） */
export async function testBackend(db: D1Database, env: Env, id: string): Promise<ConnectionTestResult> {
  const record = await getBackendRecord(db, id);
  try {
    return await headBucket(await getS3Credentials(env, record));
  } catch (error) {
    if (error instanceof ConfigError || error instanceof ValidationError) throw error;
    return { ok: false, message: "连接失败：凭据解密异常" };
  }
}
