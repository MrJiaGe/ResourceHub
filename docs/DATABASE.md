# 数据库结构（D1）

状态：初稿（阶段 0 设计，随架构定稿与实际开发调整）。

## 原则

- 仅存业务元数据，禁止存储文件内容/二进制。
- SQL Migration 管理（`migrations/` 目录，`wrangler d1 migrations`）；明确迁移与回滚策略。
- 参数化查询防注入；合理唯一约束与索引，避免全表扫描；减少读写消耗。
- 资源与存储后端引用关系用外键保证。

## 表结构初稿

### s3_backends — S3 存储后端

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 内部 ID（uuid） |
| name | TEXT UNIQUE | 存储名称 |
| endpoint | TEXT | S3 Endpoint（强制 https） |
| region | TEXT | Region |
| bucket | TEXT | Bucket 名 |
| access_key_id | TEXT | Access Key ID（明文，非机密部分） |
| secret_encrypted | TEXT | Secret Access Key 密文（AES-256-GCM，格式 `v1.<iv>.<ciphertext>`，purpose=s3-credentials） |
| path_style | INTEGER | 1=path-style，0=virtual-hosted-style |
| revision | INTEGER | 后端配置修订号 |
| enabled | INTEGER | 启用状态 |
| created_at / updated_at | TEXT | 时间戳 |

索引：`UNIQUE(name)`；资源表按 backend_id 建索引。

### resources — 资源记录

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 内部 ID（uuid） |
| slug | TEXT UNIQUE | 创建后不可修改的永久链接标识 |
| display_name | TEXT | 展示名称 |
| file_name | TEXT | 独立的对外文件名 |
| file_size | INTEGER | 字节数 |
| content_type | TEXT | 文件类型 |
| description | TEXT | 文件描述 |
| backend_id | TEXT FK→s3_backends.id | 所属后端，`ON DELETE RESTRICT` |
| object_key | TEXT | S3 Object Key |
| object_version | TEXT | 对象版本标识（HeadObject 的 ETag，去掉引号），参与缓存键 |
| version_label | TEXT NULL | 可选版本号 |
| sha256 | TEXT NULL | 可选完整性校验值 |
| published | INTEGER | 发布状态（1=已发布） |
| published_at | TEXT NULL | 首次成功上架时间，旧记录无法回填时为空 |
| access_mode | TEXT | `public` 或 `restricted`，默认受限 |
| permissions_json | TEXT | RH 角色字符串数组 |
| allowed_client_ids_json | TEXT | JSON `null` 仅允许平台自身应用，`[]` 通配，非空数组在平台自身应用之外追加允许的 appid。读取时校验数组成员，非规范值拒绝 |
| external_access_json | TEXT | JSON `null` 或 `{ audience, clientId, scope }`，默认 `null` |
| cache_policy | TEXT | Worker 内部缓存策略，`public` 允许，`no-store` 和旧值 `private-no-store` 禁用 |
| revision | INTEGER | 更新时递增，用于检测编辑冲突 |
| created_at / updated_at | TEXT | 时间戳 |

索引：`UNIQUE(slug)`；`INDEX(backend_id)`。

### resource_slugs — 永久链接标识

`slug` 为主键。创建资源时在同一 D1 批次注册 Slug 并插入资源，删除资源时保留注册记录。权限数组与发布状态同存于 `resources`，更新和读取均使用同一条资源记录。

### external_api_access_templates — 应用 API 授权模板

保存唯一名称、ID、Audience、客户端 ID 和 scope。选择模板时表单复制配置，资源表与模板表没有引用关系。

### sessions — 浏览器登录会话

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 会话 ID（32 字节随机，HttpOnly Cookie 携带） |
| idp_sub_pair | TEXT | issuer + subject（用户唯一身份） |
| tokens_encrypted | TEXT | AES-256-GCM 密文（access_token + refresh_token），格式 `v1.<iv>.<ciphertext>`，purpose=session-tokens |
| expires_at | TEXT | 过期时间（ISO 8601，读取时过期即删） |
| created_at | TEXT | 创建时间 |

索引：`INDEX(expires_at)`（过期清理与读取过滤）；`INDEX(idp_sub_pair)`。

- 登录流程的临时状态（state/nonce/PKCE verifier/returnTo）不建表，使用 AES-256-GCM 加密 Cookie（purpose=auth-state，有效期 10 分钟）。
- Access Token 过期时经 Refresh Token 刷新一次并旋转更新存储；Refresh Token 不暴露给浏览器。

### audit_logs — 管理操作记录（最小集）

| 字段 | 类型 | 说明 |
|---|---|---|
| id | TEXT PK | 内部 ID |
| actor_sub | TEXT | 操作者 issuer+subject |
| action | TEXT | 操作类型（publish/update/unpublish/delete/permission/backend） |
| target | TEXT | 目标对象 |
| detail | TEXT NULL | 摘要 |
| created_at | TEXT | 时间 |

仅记录管理操作；下载行为默认不写日志（见 DECISIONS.md）。

## 迁移策略

- `migrations/0001_*.sql` 起按序编号；本地用 `wrangler d1 migrations apply DB --local` 验证。
- 生产迁移必须在用户明确授权后执行；自动部署流程中 Migration 处理方式见 DEPLOYMENT.md。
- 回滚策略：破坏性变更前先备份（D1 导出）；新增列默认可空或有默认值，保证前向兼容。

### 0004 资源完整性升级

- 权限根据旧角色表迁移。有角色记录的资源为受限，无角色记录的资源沿用旧的公开判定。历史权限写入中断造成的空角色无法从现库辨别，迁移前应核对当前公开资源。
- 原文件名等于完整 Object Key 时，替换为 `<slug>.download`。其余对外文件名保留。既有记录的首次上架时间未知，详情页回退显示更新时间。
- 迁移保留当前 Slug 的归属。旧版已删除或改名的 Slug 无历史记录可供补录。资源引用缺失后端时迁移失败，须先查清并修复引用。缺少有效 ETag 的既有资源须重新上架后才可下载。
