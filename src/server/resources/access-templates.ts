import { ConflictError, NotFoundError } from "../s3/service";
import { ValidationError } from "../s3/url";
import { parseExternalApiAccess } from "./validate";
import type { ExternalApiAccessTemplate } from "./types";

export async function listAccessTemplates(db: D1Database): Promise<ExternalApiAccessTemplate[]> {
  const { results } = await db.prepare(`SELECT id, name, audience, client_id AS clientId, scope
    FROM external_api_access_templates ORDER BY name`).all<ExternalApiAccessTemplate>();
  return results;
}

/** 保存表单模板。资源复制授权字段，无外键依赖。 */
export async function createAccessTemplate(
  db: D1Database,
  input: Record<string, unknown>,
  ownAudience?: string,
): Promise<ExternalApiAccessTemplate> {
  const name = typeof input.name === "string" ? input.name.trim() : "";
  if (!name || name.length > 80) throw new ValidationError("模板名称需为 1–80 个字符");
  const access = parseExternalApiAccess(input, ownAudience);
  const id = crypto.randomUUID();
  const result = await db.prepare(`INSERT INTO external_api_access_templates (id, name, audience, client_id, scope)
    VALUES (?, ?, ?, ?, ?) ON CONFLICT(name) DO NOTHING`)
    .bind(id, name, access.audience, access.clientId, access.scope).run();
  if (result.meta.changes !== 1) throw new ConflictError("已有同名应用 API 授权模板");
  return { id, name, ...access };
}

export async function deleteAccessTemplate(db: D1Database, id: string): Promise<void> {
  const result = await db.prepare("DELETE FROM external_api_access_templates WHERE id = ?").bind(id).run();
  if (result.meta.changes !== 1) throw new NotFoundError("模板不存在");
}
