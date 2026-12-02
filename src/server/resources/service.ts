// 资源管理业务：发布（HeadObject 采集元数据）、修改、上下架、删除（仅 DB，不动 S3）、列表
import { NotFoundError, ConflictError } from "../s3/service";
import { decryptSecret } from "../s3/crypto";
import { headObject } from "../s3/client";
import { validateResourceInput } from "./validate";
import type { ResourceInput, ResourceRecord, ResourceSummary } from "./types";
import type { Env } from "../types";

interface ResourceRow {
  id: string;
  slug: string;
  display_name: string;
  file_name: string;
  file_size: number;
  content_type: string;
  description: string;
  backend_id: string;
  object_key: string;
  object_version: string;
  version_label: string | null;
  sha256: string | null;
  published: number;
  cache_policy: string;
  created_at: string;
  updated_at: string;
}

const SELECT_RESOURCE = "SELECT * FROM resources WHERE id = ?";
const SELECT_BY_SLUG = "SELECT * FROM resources WHERE slug = ?";

function rowToRecord(row: ResourceRow): ResourceRecord {
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.display_name,
    fileName: row.file_name,
    fileSize: row.file_size,
    contentType: row.content_type,
    description: row.description,
    backendId: row.backend_id,
    objectKey: row.object_key,
    objectVersion: row.object_version,
    versionLabel: row.version_label,
    sha256: row.sha256,
    published: row.published === 1,
    cachePolicy: row.cache_policy,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

async function loadPermissions(db: D1Database, resourceId: string): Promise<string[]> {
  const { results } = await db
    .prepare("SELECT role FROM resource_permissions WHERE resource_id = ? ORDER BY role ASC")
    .bind(resourceId)
    .all<{ role: string }>();
  return results.map((r) => r.role);
}

async function toSummary(db: D1Database, record: ResourceRecord): Promise<ResourceSummary> {
  return { ...record, permissions: await loadPermissions(db, record.id) };
}

function notFound(): never {
  throw new NotFoundError("资源不存在");
}

async function replacePermissions(db: D1Database, resourceId: string, permissions: string[]): Promise<void> {
  await db.prepare("DELETE FROM resource_permissions WHERE resource_id = ?").bind(resourceId).run();
  if (permissions.length > 0) {
    const stmt = db.prepare("INSERT INTO resource_permissions (id, resource_id, role) VALUES (?, ?, ?)");
    // 逐行插入（数量有限，免批量复杂度）
    for (const role of permissions) {
      await stmt.bind(crypto.randomUUID(), resourceId, role).run();
    }
  }
}

interface BackendContext {
  backendId: string;
  accessKeyId: string;
  secretAccessKey: string;
  endpoint: string;
  region: string;
  bucket: string;
  pathStyle: boolean;
}

/** 加载后端并解密凭据（供 HeadObject/GetObject 使用） */
async function loadBackendCredentials(db: D1Database, env: Env, backendId: string): Promise<BackendContext> {
  const row = await db
    .prepare("SELECT id, endpoint, region, bucket, access_key_id, secret_encrypted, path_style, enabled FROM s3_backends WHERE id = ?")
    .bind(backendId)
    .first<{
      id: string;
      endpoint: string;
      region: string;
      bucket: string;
      access_key_id: string;
      secret_encrypted: string;
      path_style: number;
      enabled: number;
    }>();
  if (!row) throw new NotFoundError("存储后端不存在");
  const secretAccessKey = await decryptSecret(env, row.secret_encrypted);
  return {
    backendId: row.id,
    accessKeyId: row.access_key_id,
    secretAccessKey,
    endpoint: row.endpoint,
    region: row.region,
    bucket: row.bucket,
    pathStyle: row.path_style === 1,
  };
}

/** 从 HeadObject 元数据推导展示文件名（objectKey 末段） */
function fileNameFromKey(objectKey: string): string {
  return objectKey.split("/").pop() ?? objectKey;
}

export async function publishResource(
  db: D1Database,
  env: Env,
  input: ResourceInput,
  fetchImpl?: typeof fetch,
): Promise<ResourceSummary> {
  const { permissions, cachePolicy } = validateResourceInput(input);
  const credentials = await loadBackendCredentials(db, env, input.backendId);
  const meta = await headObject(credentials, input.objectKey, fetchImpl);
  if (!meta.ok) {
    throw new ConflictError("无法访问指定的 S3 对象，发布中止");
  }

  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  try {
    await db
      .prepare(
        "INSERT INTO resources (id, slug, display_name, file_name, file_size, content_type, description, backend_id, object_key, object_version, version_label, sha256, published, cache_policy, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .bind(
        id,
        input.slug,
        input.displayName.trim(),
        fileNameFromKey(input.objectKey),
        meta.size ?? 0,
        meta.contentType ?? "application/octet-stream",
        input.description?.trim() ?? "",
        input.backendId,
        input.objectKey,
        meta.etag ?? "",
        input.versionLabel ?? null,
        input.sha256 ?? null,
        input.published === false ? 0 : 1,
        cachePolicy ?? "public",
        now,
        now,
      )
      .run();
  } catch (e) {
    if (e instanceof Error && /unique/i.test(e.message)) {
      throw new ConflictError("slug 已存在");
    }
    throw e;
  }
  await replacePermissions(db, id, permissions);
  return toSummary(db, rowToRecord((await db.prepare(SELECT_RESOURCE).bind(id).first<ResourceRow>())!));
}

export async function updateResource(
  db: D1Database,
  env: Env,
  id: string,
  input: ResourceInput,
  fetchImpl?: typeof fetch,
): Promise<ResourceSummary> {
  const existing = rowToRecord(
    (await db.prepare(SELECT_RESOURCE).bind(id).first<ResourceRow>()) ?? notFound(),
  );
  const { permissions, cachePolicy } = validateResourceInput(input);

  const objectChanged = input.backendId !== existing.backendId || input.objectKey !== existing.objectKey;
  let fileSize = existing.fileSize;
  let contentType = existing.contentType;
  let objectVersion = existing.objectVersion;
  if (objectChanged) {
    const credentials = await loadBackendCredentials(db, env, input.backendId);
    const meta = await headObject(credentials, input.objectKey, fetchImpl);
    if (!meta.ok) {
      throw new ConflictError("无法访问指定的 S3 对象，更新中止");
    }
    fileSize = meta.size ?? 0;
    contentType = meta.contentType ?? "application/octet-stream";
    objectVersion = meta.etag ?? "";
  }

  await db
    .prepare(
      "UPDATE resources SET slug = ?, display_name = ?, file_name = ?, file_size = ?, content_type = ?, description = ?, backend_id = ?, object_key = ?, object_version = ?, version_label = ?, sha256 = ?, cache_policy = ?, updated_at = ? WHERE id = ?",
    )
    .bind(
      input.slug,
      input.displayName.trim(),
      fileNameFromKey(input.objectKey),
      fileSize,
      contentType,
      input.description?.trim() ?? existing.description,
      input.backendId,
      input.objectKey,
      objectVersion,
      input.versionLabel ?? null,
      input.sha256 ?? null,
      cachePolicy ?? existing.cachePolicy,
      new Date().toISOString(),
      id,
    )
    .run();
  await replacePermissions(db, id, permissions);
  return toSummary(db, rowToRecord((await db.prepare(SELECT_RESOURCE).bind(id).first<ResourceRow>())!));
}

export async function setResourcePublished(db: D1Database, id: string, published: boolean): Promise<ResourceSummary> {
  const record = rowToRecord((await db.prepare(SELECT_RESOURCE).bind(id).first<ResourceRow>()) ?? notFound());
  await db.prepare("UPDATE resources SET published = ?, updated_at = ? WHERE id = ?").bind(published ? 1 : 0, new Date().toISOString(), id).run();
  return toSummary(db, { ...record, published });
}

/** 删除资源记录与权限行；不删除 S3 原始文件（需求第 9 节） */
export async function deleteResource(db: D1Database, id: string): Promise<void> {
  const record = rowToRecord((await db.prepare(SELECT_RESOURCE).bind(id).first<ResourceRow>()) ?? notFound());
  await db.prepare("DELETE FROM resource_permissions WHERE resource_id = ?").bind(record.id).run();
  await db.prepare("DELETE FROM resources WHERE id = ?").bind(record.id).run();
}

export async function listResources(db: D1Database, limit: number, offset: number): Promise<ResourceSummary[]> {
  const { results } = await db
    .prepare("SELECT * FROM resources ORDER BY created_at DESC LIMIT ? OFFSET ?")
    .bind(limit, offset)
    .all<ResourceRow>();
  const records = results.map(rowToRecord);
  return Promise.all(records.map((r) => toSummary(db, r)));
}

export async function getResourceSummary(db: D1Database, id: string): Promise<ResourceSummary> {
  return toSummary(db, rowToRecord((await db.prepare(SELECT_RESOURCE).bind(id).first<ResourceRow>()) ?? notFound()));
}

export async function getResourceBySlug(db: D1Database, slug: string): Promise<ResourceRecord | null> {
  const row = await db.prepare(SELECT_BY_SLUG).bind(slug).first<ResourceRow>();
  return row ? rowToRecord(row) : null;
}

export async function getResourcePermissions(db: D1Database, resourceId: string): Promise<string[]> {
  return loadPermissions(db, resourceId);
}

export async function getResourceRecordById(db: D1Database, id: string): Promise<ResourceRecord> {
  return rowToRecord((await db.prepare(SELECT_RESOURCE).bind(id).first<ResourceRow>()) ?? notFound());
}
