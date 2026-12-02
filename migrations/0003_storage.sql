-- 阶段 3：S3 存储后端与资源记录表（resources 提前建表供引用检查，阶段 4 使用）
CREATE TABLE IF NOT EXISTS s3_backends (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  region TEXT NOT NULL,
  bucket TEXT NOT NULL,
  access_key_id TEXT NOT NULL,
  secret_encrypted TEXT NOT NULL,
  path_style INTEGER NOT NULL DEFAULT 1,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_s3_backends_name ON s3_backends (name);

CREATE TABLE IF NOT EXISTS resources (
  id TEXT PRIMARY KEY,
  slug TEXT NOT NULL,
  display_name TEXT NOT NULL,
  file_name TEXT NOT NULL,
  file_size INTEGER NOT NULL DEFAULT 0,
  content_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  description TEXT NOT NULL DEFAULT '',
  backend_id TEXT NOT NULL,
  object_key TEXT NOT NULL,
  object_version TEXT NOT NULL DEFAULT '',
  version_label TEXT,
  sha256 TEXT,
  published INTEGER NOT NULL DEFAULT 0,
  cache_policy TEXT NOT NULL DEFAULT 'default',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_resources_slug ON resources (slug);
CREATE INDEX IF NOT EXISTS idx_resources_backend_id ON resources (backend_id);

CREATE TABLE IF NOT EXISTS resource_permissions (
  id TEXT PRIMARY KEY,
  resource_id TEXT NOT NULL,
  role TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_resource_permissions_resource_id ON resource_permissions (resource_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_resource_permissions_resource_role ON resource_permissions (resource_id, role);
