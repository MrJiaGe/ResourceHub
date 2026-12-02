-- 资源元数据和权限同一行提交，受限记录缺少角色时保持拒绝。
-- 若有指向不存在后端的历史资源，外键拒绝迁移，部署者应先核对这些记录。
ALTER TABLE s3_backends ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;

CREATE TABLE resources_next (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  display_name TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_size INTEGER NOT NULL DEFAULT 0,
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  description TEXT NOT NULL DEFAULT '',
  backend_id TEXT NOT NULL REFERENCES s3_backends(id) ON DELETE RESTRICT,
  object_key TEXT NOT NULL,
  object_version TEXT NOT NULL DEFAULT '',
  version_label TEXT,
  sha256 TEXT,
  published INTEGER NOT NULL DEFAULT 0,
  published_at TEXT,
  access_mode TEXT NOT NULL DEFAULT 'restricted' CHECK (access_mode IN ('public', 'restricted')),
  permissions_json TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(permissions_json) AND json_type(permissions_json) = 'array'),
  cache_policy TEXT NOT NULL DEFAULT 'public',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (access_mode != 'public' OR json_array_length(permissions_json) = 0)
);

INSERT INTO resources_next (
  id, slug, display_name, file_name, file_size, content_type, description, backend_id,
  object_key, object_version, version_label, sha256, published, access_mode,
  permissions_json, cache_policy, created_at, updated_at
)
SELECT
  r.id, r.slug, r.display_name,
  CASE WHEN r.file_name = r.object_key THEN r.slug || '.download' ELSE r.file_name END,
  r.file_size, r.content_type, r.description, r.backend_id, r.object_key, r.object_version,
  r.version_label, r.sha256, r.published,
  CASE WHEN EXISTS (SELECT 1 FROM resource_permissions p WHERE p.resource_id = r.id)
    THEN 'restricted' ELSE 'public' END,
  (SELECT json_group_array(p.role) FROM resource_permissions p WHERE p.resource_id = r.id),
  r.cache_policy, r.created_at, r.updated_at
FROM resources r;

CREATE TABLE resource_slugs (slug TEXT PRIMARY KEY);
INSERT INTO resource_slugs (slug) SELECT slug FROM resources;

DROP TABLE resource_permissions;
DROP TABLE resources;
ALTER TABLE resources_next RENAME TO resources;
CREATE UNIQUE INDEX idx_resources_slug ON resources (slug);
CREATE INDEX idx_resources_backend_id ON resources (backend_id);
