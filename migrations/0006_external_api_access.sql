-- 每个资源可绑定一个应用现有 API 的用户令牌授权规则。
ALTER TABLE resources ADD COLUMN external_access_json TEXT NOT NULL DEFAULT 'null'
  CHECK (json_valid(external_access_json) AND
    (json_type(external_access_json) = 'null' OR
      (access_mode = 'restricted' AND json_type(external_access_json) = 'object')));

-- 模板仅用于填写表单，资源保存自己的授权配置。
CREATE TABLE external_api_access_templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  audience TEXT NOT NULL,
  client_id TEXT NOT NULL,
  scope TEXT NOT NULL
);
