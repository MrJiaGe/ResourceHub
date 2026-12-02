-- 资源发布可选“跨 appid”访问控制。
-- allowed_client_ids_json 三态：JSON null = 未勾选（仅本平台应用可验证）；
-- [] = 勾选未填（通配本租户任何应用）；字符串数组 = appid 白名单。
-- 判定始终要求用户令牌（M2M 拒绝）且角色交集，client_id 校验为附加维度。
ALTER TABLE resources ADD COLUMN allowed_client_ids_json TEXT NOT NULL DEFAULT 'null'
  CHECK (json_valid(allowed_client_ids_json) AND
    (json_type(allowed_client_ids_json) = 'null' OR json_type(allowed_client_ids_json) = 'array'));
