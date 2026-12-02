# 配置说明

状态：初稿。配置分三层：普通环境变量、Worker Secrets、D1 动态配置。

## 1. 普通环境变量（wrangler.jsonc vars）

| 变量 | 说明 | 默认值 |
|---|---|---|
| SITE_NAME | 站点名称 | ResourceHub |
| SITE_DESCRIPTION | 站点描述 | （空） |
| SITE_URL | 站点公开地址（用于生成下载链接与 OIDC 回调） | 必填 |
| SITE_LOGO_URL | Logo 地址 | （空） |
| DEFAULT_LOCALE | 默认语言 | zh-CN |
| OIDC_ISSUER | 可信 Issuer | 必填 |
| OIDC_CLIENT_ID | OIDC 客户端 ID | 必填 |
| OIDC_AUDIENCE | 资源 API Audience | 必填 |
| OIDC_SCOPES | 申请的 Scope | `openid profile` |
| OIDC_ROLES_CLAIM | 角色 Claim 路径 | `roles` |
| OIDC_ADMIN_ROLES | 管理员角色列表（逗号分隔） | 必填 |
| OIDC_ALLOWED_ALGORITHMS | 允许的签名算法（逗号分隔） | `RS256,ES256` |
| OIDC_CLOCK_TOLERANCE | 时钟误差（秒） | `60` |
| SESSION_TTL | 会话有效期（秒） | `86400` |

变量名以本表为准，实现时如有增减需更新本文件。

## 2. Worker Secrets（`wrangler secret put`）

| Secret | 说明 |
|---|---|
| OIDC_CLIENT_SECRET | 仅当采用机密客户端架构时需要 |
| SESSION_SECRET | 会话/Cookie 签名密钥（如架构需要） |
| ENCRYPTION_KEY | S3 凭据加密主密钥（AES-256-GCM，独立生成） |
| DOWNLOAD_SIGNING_KEY | 临时下载 Ticket 签名密钥（未实施，预留） |

不同用途密钥隔离，不共用。禁止在源码、示例文件中提供默认密钥。

## 3. D1 动态配置（管理后台维护，无需重新部署）

S3 后端与加密凭据、资源记录、访问权限、发布状态、缓存策略。见 DATABASE.md。

## 本地开发

- 本地敏感配置放 `.dev.vars`（已加入 .gitignore，禁止提交）。
- 提供模板 `.dev.vars.example` 供复制。
- 本地 D1 通过 `wrangler d1 ... --local` 与生产完全隔离。
- Worker 启动时校验必需配置，缺失时输出清晰的配置错误提示并拒绝启动相关功能。

## OIDC_ROLES_CLAIM 路径语法

点号分隔的 Claim 路径，如 `roles`、`groups`、`realm_access.roles`、`resource_access.{client_id}.roles`。路径中含特殊字符的 Claim 名暂不支持（在设计定稿时明确转义规则）。解析结果统一为字符串数组；解析失败按无角色处理（默认拒绝）。
