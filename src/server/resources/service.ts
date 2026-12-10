// 资源元数据、发布状态和权限存于同一条 D1 记录。
import { ConflictError, getBackendRecord, getS3Credentials, NotFoundError } from "../s3/service";
import { headObject } from "../s3/client";
import { isValidClientId, isValidExternalApiAccess, validateResourceInput } from "./validate";
import type { AccessMode, ResourceInput, ResourceSummary } from "./types";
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
  published_at: string | null;
  access_mode: AccessMode;
  permissions_json: string;
  allowed_client_ids_json: string;
  external_access_json: string;
  cache_policy: string;
  revision: number;
  created_at: string;
  updated_at: string;
}

function rowToSummary(row: ResourceRow): ResourceSummary {
  const permissions: unknown = JSON.parse(row.permissions_json);
  if (!Array.isArray(permissions) || permissions.some((role) => typeof role !== "string" || !role.trim())) {
    throw new Error("资源角色数据无效");
  }
  const externalAccess: unknown = JSON.parse(row.external_access_json);
  if (externalAccess !== null && (row.access_mode !== "restricted" || !isValidExternalApiAccess(externalAccess))) {
    throw new Error("资源应用 API 授权数据无效");
  }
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
    publishedAt: row.published_at,
    accessMode: row.access_mode,
    permissions,
    allowedClientIds: parseAllowedClientIds(row.allowed_client_ids_json, row.access_mode),
    externalAccess,
    cachePolicy: row.cache_policy,
    revision: row.revision,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** 仅接受规范存储。受限资源使用 null、空数组或合法 appid 列表。 */
function parseAllowedClientIds(blob: string, accessMode: AccessMode): string[] | null {
  const parsed: unknown = JSON.parse(blob);
  if (parsed === null) return null;
  if (accessMode === "restricted" && Array.isArray(parsed) && parsed.every(isValidClientId)) return parsed;
  throw new Error("资源跨 appid 配置数据无效");
}

/** 读取启用的后端并为本次发布或更新采集对象元数据。 */
async function readObject(db: D1Database, env: Env, backendId: string, objectKey: string, fetchImpl?: typeof fetch) {
  const backend = await getBackendRecord(db, backendId);
  if (!backend.enabled) throw new ConflictError("存储后端已停用");
  const meta = await headObject(await getS3Credentials(env, backend), objectKey, fetchImpl);
  if (!meta.ok) throw new ConflictError("无法访问指定的 S3 对象");
  if (meta.size === undefined || !meta.etag) throw new ConflictError("S3 对象未返回有效的文件大小或 ETag");
  return {
    backendRevision: backend.revision,
    fileSize: meta.size,
    contentType: meta.contentType ?? "application/octet-stream",
    objectVersion: meta.etag,
  };
}

function samePublishedObject(
  existing: ResourceSummary,
  backendId: string,
  objectKey: string,
  objectVersion: string,
): boolean {
  return existing.backendId === backendId && existing.objectKey === objectKey &&
    objectVersion !== "" && existing.objectVersion === objectVersion;
}

export async function publishResource(
  db: D1Database,
  env: Env,
  input: ResourceInput,
  fetchImpl?: typeof fetch,
): Promise<ResourceSummary> {
  const { permissions, accessMode, cachePolicy, allowedClientIds, externalAccess } =
    validateResourceInput(input, env.OIDC_AUDIENCE);
  const object = await readObject(db, env, input.backendId, input.objectKey, fetchImpl);
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  const published = input.published !== false;
  try {
    await db.batch([
      db.prepare("INSERT INTO resource_slugs (slug) VALUES (?)").bind(input.slug),
      db.prepare(`INSERT INTO resources (
        id, slug, display_name, file_name, file_size, content_type, description, backend_id,
        object_key, object_version, version_label, sha256, published, published_at,
        access_mode, permissions_json, allowed_client_ids_json, external_access_json, cache_policy, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?,
        (SELECT id FROM s3_backends WHERE id = ? AND enabled = 1 AND revision = ?),
        ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .bind(
          id, input.slug, input.displayName.trim(), input.fileName?.trim() ?? `${input.slug}.download`,
          object.fileSize, object.contentType, input.description ?? "", input.backendId, object.backendRevision,
          input.objectKey, object.objectVersion, input.versionLabel ?? null, input.sha256?.toLowerCase() ?? null,
          published ? 1 : 0, published ? now : null, accessMode, JSON.stringify(permissions),
          JSON.stringify(allowedClientIds), JSON.stringify(externalAccess), cachePolicy ?? "public", now, now,
        ),
    ]);
  } catch (e) {
    if (e instanceof Error && /UNIQUE constraint failed/i.test(e.message)) throw new ConflictError("slug 已被使用");
    if (e instanceof Error && /NOT NULL constraint failed.*backend_id/i.test(e.message)) {
      throw new ConflictError("存储后端已变更，请重试");
    }
    throw e;
  }
  return getResourceSummary(db, id);
}

export async function updateResource(
  db: D1Database,
  env: Env,
  id: string,
  input: ResourceInput,
  fetchImpl?: typeof fetch,
): Promise<ResourceSummary> {
  const existing = await getResourceSummary(db, id);
  const { permissions, accessMode, cachePolicy, allowedClientIds, externalAccess } = validateResourceInput({
    ...input,
    externalAccess: input.externalAccess === undefined ? existing.externalAccess : input.externalAccess,
  }, env.OIDC_AUDIENCE);
  if (existing.slug !== input.slug) throw new ConflictError("永久链接的 slug 创建后不可修改");
  if (input.revision !== undefined && input.revision !== existing.revision) {
    throw new ConflictError("资源已变更，请重新加载后编辑");
  }
  const object = await readObject(db, env, input.backendId, input.objectKey, fetchImpl);
  const sameObject = samePublishedObject(existing, input.backendId, input.objectKey, object.objectVersion);
  const requestedHash = input.sha256?.toLowerCase() ?? null;
  const sha256 = !sameObject && requestedHash === existing.sha256?.toLowerCase() ? null : requestedHash;
  const result = await db.prepare(`UPDATE resources SET
    display_name = ?, file_name = ?, file_size = ?, content_type = ?, description = ?, backend_id = ?,
    object_key = ?, object_version = ?, version_label = ?, sha256 = ?, access_mode = ?, permissions_json = ?,
    allowed_client_ids_json = ?, external_access_json = ?, cache_policy = ?, updated_at = ?, revision = revision + 1
    WHERE id = ? AND revision = ?
    AND EXISTS (SELECT 1 FROM s3_backends WHERE id = ? AND enabled = 1 AND revision = ?)`)
    .bind(
      input.displayName.trim(), input.fileName?.trim() ?? existing.fileName, object.fileSize, object.contentType,
      input.description ?? "", input.backendId, input.objectKey, object.objectVersion, input.versionLabel ?? null,
      sha256, accessMode, JSON.stringify(permissions), JSON.stringify(allowedClientIds), JSON.stringify(externalAccess),
      cachePolicy ?? existing.cachePolicy, new Date().toISOString(),
      id, existing.revision, input.backendId, object.backendRevision,
    ).run();
  if (result.meta.changes !== 1) throw new ConflictError("资源或存储后端已变更，请重新加载");
  return getResourceSummary(db, id);
}

export async function setResourcePublished(
  db: D1Database,
  env: Env,
  id: string,
  published: boolean,
  fetchImpl?: typeof fetch,
): Promise<ResourceSummary> {
  const existing = await getResourceSummary(db, id);
  const now = new Date().toISOString();
  if (!published) {
    const result = await db.prepare(`UPDATE resources SET published = 0, updated_at = ?, revision = revision + 1
      WHERE id = ? AND revision = ?`).bind(now, id, existing.revision).run();
    if (result.meta.changes !== 1) throw new ConflictError("资源已变更，请重新加载");
    return getResourceSummary(db, id);
  }
  if (existing.accessMode === "restricted" && !existing.permissions.length && !existing.externalAccess) {
    throw new ConflictError("受限资源至少需要一个角色或应用 API 授权");
  }
  const object = await readObject(db, env, existing.backendId, existing.objectKey, fetchImpl);
  const sha256 = samePublishedObject(existing, existing.backendId, existing.objectKey, object.objectVersion) ? existing.sha256 : null;
  const result = await db.prepare(`UPDATE resources SET
    published = 1, published_at = COALESCE(published_at, ?), file_size = ?, content_type = ?,
    object_version = ?, sha256 = ?, updated_at = ?, revision = revision + 1
    WHERE id = ? AND revision = ?
    AND EXISTS (SELECT 1 FROM s3_backends WHERE id = ? AND enabled = 1 AND revision = ?)`)
    .bind(now, object.fileSize, object.contentType, object.objectVersion, sha256, now,
      id, existing.revision, existing.backendId, object.backendRevision).run();
  if (result.meta.changes !== 1) throw new ConflictError("资源或存储后端已变更，请重新加载");
  return getResourceSummary(db, id);
}

/** 删除发布记录，保留已使用的永久链接标识。 */
export async function deleteResource(db: D1Database, id: string): Promise<void> {
  const result = await db.prepare("DELETE FROM resources WHERE id = ?").bind(id).run();
  if (result.meta.changes !== 1) throw new NotFoundError("资源不存在");
}

export async function listResources(db: D1Database, limit: number, offset: number): Promise<ResourceSummary[]> {
  const { results } = await db.prepare("SELECT * FROM resources ORDER BY updated_at DESC, id ASC LIMIT ? OFFSET ?")
    .bind(limit, offset).all<ResourceRow>();
  return results.map(rowToSummary);
}

export async function getResourceSummary(db: D1Database, id: string): Promise<ResourceSummary> {
  const row = await db.prepare("SELECT * FROM resources WHERE id = ?").bind(id).first<ResourceRow>();
  if (!row) throw new NotFoundError("资源不存在");
  return rowToSummary(row);
}

export async function getResourceBySlug(db: D1Database, slug: string): Promise<ResourceSummary | null> {
  const row = await db.prepare("SELECT * FROM resources WHERE slug = ?").bind(slug).first<ResourceRow>();
  return row ? rowToSummary(row) : null;
}
