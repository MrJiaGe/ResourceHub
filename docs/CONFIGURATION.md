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

站点展示信息（SITE_NAME/DESCRIPTION/LOGO_URL/DEFAULT_LOCALE）由前端经公开接口 `GET /api/v1/site` 消费；SITE_URL 用于生成回调与下载链接，不返回给前端。

| OIDC_ISSUER | 可信 Issuer | 必填 |
| OIDC_CLIENT_ID | OIDC 客户端 ID | 必填 |
| OIDC_AUDIENCE | 资源 API Audience；使用 Logto 时为 API Resource 标识（不注册 Resource 会签发不透明令牌，平台拒绝，Fail closed） | 必填 |
| OIDC_RESOURCE | 授权请求携带的 resource indicator（授权、换码和刷新均传递，Logto 场景通常与 OIDC_AUDIENCE 相同） | 可省略（默认取 OIDC_AUDIENCE） |
| OIDC_SCOPES | 申请的 Scope；默认含 `roles`，IDP 在 Access Token 注入角色声明 | `openid profile roles` |
| OIDC_ROLES_CLAIM | 角色 Claim 路径；IDP 通过 scope 或 Custom JWT 将角色注入 Access Token | `roles` |
| OIDC_ADMIN_ROLES | 管理员角色列表（逗号分隔）；管理员判定 = 已验证令牌角色（OIDC_ROLES_CLAIM）与该列表取交集，无独立 admin 声明 | 必填 |
| OIDC_ALLOWED_ALGORITHMS | 允许的签名算法（逗号分隔）；Logto 默认 EC/ES384，实际以 Discovery 宣告为准 | `RS256,ES256,ES384` |
| OIDC_CLOCK_TOLERANCE | 时钟误差（秒） | `60` |
| SESSION_TTL | 会话有效期（秒） | `86400` |
| CACHE_TTL | 内部下载缓存存储 TTL（秒；客户端缓存头与受限资源禁缓存策略不受此影响） | `86400` |

变量名以本表为准，实现时如有增减需更新本文件。

启动/请求时校验：认证相关必需变量缺失时，认证接口返回 503 `config_error` 并明确指出缺失字段（fail closed）；OIDC_ISSUER 必须为 https；OIDC_ALLOWED_ALGORITHMS 禁止包含 none/HS*。

## 2. Worker Secrets（`wrangler secret put`）

| Secret | 说明 |
|---|---|
| OIDC_CLIENT_SECRET | 机密客户端（Logto Traditional Web 应用）所需，阶段 2 起必填 |
| SESSION_SECRET | 会话与登录状态加密密钥（AES-256-GCM，HKDF 按用途派生），阶段 2 起必填 |
| ENCRYPTION_KEY | S3 凭据加密主密钥（AES-256-GCM，purpose=s3-credentials），阶段 3 起必填，与 SESSION_SECRET 隔离 |
| DOWNLOAD_SIGNING_KEY | 临时下载 Ticket 签名密钥（未实施，预留） |

不同用途密钥隔离，不共用。禁止在源码、示例文件中提供默认密钥。

Worker 类型定义：修改 wrangler.jsonc 绑定后需运行 `npm run types`（wrangler types）重新生成 worker-configuration.d.ts 并提交。

## 3. D1 动态配置（管理后台维护，无需重新部署）

S3 后端与加密凭据、资源记录、访问权限、发布状态、缓存策略。见 DATABASE.md。

## 本地开发

- 本地敏感配置放 `.dev.vars`（已加入 .gitignore，禁止提交）。
- 提供模板 `.dev.vars.example` 供复制。
- 本地 D1 通过 `wrangler d1 ... --local` 与生产完全隔离。
- Worker 启动时校验必需配置，缺失时输出清晰的配置错误提示并拒绝启动相关功能。

## OIDC_ROLES_CLAIM 路径语法

点号分隔的 Claim 路径，如 `roles`、`groups`、`realm_access.roles`、`resource_access.{client_id}.roles`。路径中含特殊字符的 Claim 名暂不支持（在设计定稿时明确转义规则）。解析结果统一为字符串数组；解析失败按无角色处理（默认拒绝）。

## 存储出站范围

`S3_ALLOWED_HOSTS` 可选，填写逗号分隔的可信 S3 基础 Endpoint 主机名。虚拟主机寻址会追加 Bucket 子域。系统拒绝 IP 字面量、局域网名称和 URL 用户信息，回源拒绝跟随重定向。对生产部署建议限定到受信任的存储域名。未配置名单时，公开 DNS 主机名可由管理员动态绑定。URL 校验无法验证 DNS 最终解析到的地址。

`SITE_URL` 使用绝对 Origin，域名应与管理员打开站点的域名一致。仅本机环回地址允许 HTTP。OIDC API Audience 必须与客户端 ID 分离。程序化访问需使用 RFC 9068 类型的 JWT Access Token（`typ=at+jwt`、`client_id`、`sub`、`exp`），并符合 [INTEGRATION.md](INTEGRATION.md) 的主体约定。
