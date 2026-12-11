# 已确认需求

来源：项目初始需求文档（用户提供），本文档为其结构化整理。未确认事项见 [DECISIONS.md](DECISIONS.md)。

## 1. 项目定位

- ResourceHub：基于 Cloudflare Workers、标准 OIDC、S3 兼容对象存储的开源资源下载与分发平台。
- 服务对象：普通网页用户 + 程序化 API 客户端。
- 不是通用网盘，不是完整 S3 文件管理器。
- 首个实际使用者 WDTN，但不是品牌或运行依赖；其他用户可通过修改部署配置独立运行自己的实例。
- 从零独立开发：禁止 Fork/复制/大规模移植其他完整项目；允许使用成熟通用开源库。
- Apache-2.0 许可证；不得包含真实密钥/生产配置。

## 2. 设计原则（强制）

1. 轻量化、低成本、易维护；优先 Cloudflare 免费套餐。
2. 免费额度耗尽后停止服务（Fail closed），不自动产生超额费用，不自动切换付费套餐。
3. 安全功能全部在服务端执行；鉴权异常一律拒绝。
4. 不依赖传统业务服务器、Docker、Nginx、Redis 等常驻服务。
5. 不与特定 OIDC 提供商强绑定。
6. 不向下载用户暴露真实 S3 地址与凭据（含预签名 URL）。
7. 支持永久资源链接和永久下载链接。
8. 第一版：1 Worker + 1 D1 + Cloudflare CDN + 1 外部 OIDC 提供商 + 1~N 个第三方 S3 后端。暂不引入 KV、Durable Objects、Queues。
9. 不为未确认需求过度设计。

## 3. 身份认证

- 不自建用户体系：注册、登录、找回密码全部由外部 OIDC 提供商负责；首个实测提供商为 Logto。
- 部署级环境变量配置 IDP（OIDC_ISSUER / CLIENT_ID / AUDIENCE / SCOPES / ROLES_CLAIM / ADMIN_ROLES / ALLOWED_ALGORITHMS / CLOCK_TOLERANCE）；OIDC_CLIENT_SECRET 走 Worker Secrets。
- OIDC Discovery 自动发现端点；必须验证 Discovery 返回的 Issuer 与配置匹配；不得信任客户端提交的任意 Issuer。
- 部署者可为 Bearer JWT 验签配置可信 Issuer 的 Discovery `jwks_uri`，省略 Bearer 路径的 Discovery 请求。浏览器登录与会话仍使用自动发现。
- 浏览器认证：Authorization Code + PKCE，处理 state/nonce/回调/会话/Cookie/CSRF/登出/原页面返回；避免 Refresh Token 暴露给浏览器 JS。
- 程序化认证：Access Token (JWT) 边缘 JWKS 验签；至少验证签名、算法、Issuer、Audience、有效期、Subject、必要权限/角色声明、nbf。
- 不得将 ID Token 当 Access Token 使用；不得将 M2M Token 视为用户身份。
- 不透明 Access Token 第一版不支持边缘离线验证。
- 用户唯一身份 = issuer + subject；不得用邮箱/用户名作主键。

## 4. 角色与权限

- 角色来自可信令牌的可配置 Claim 路径（OIDC_ROLES_CLAIM），统一解析为字符串数组；缺失/错误时默认拒绝。
- 管理员角色由 OIDC_ADMIN_ROLES 配置；仅管理员可进后台、管理 S3 后端、发布/修改/下架/删除资源；管理接口独立服务端校验。
- 公开资源可匿名下载。受限资源可按 RH 用户角色授权，也可绑定同一 OIDC 签发者下原生应用已有 API 的用户 Access Token。应用授权要求精确匹配 API Audience、客户端 ID 和已授予的 scope，适用于申请下载地址及文件传输。
- 管理员添加资源时可手动填写应用 API 授权，也可选择模板带入配置并按需调整。资源保存填写结果。
- 角色匹配策略默认任意匹配（待确认，见 DECISIONS.md）。

## 5. S3 存储后端

- 管理后台动态绑定多个 S3 后端（名称、Endpoint、Region、Bucket、Access Key、Secret Key、寻址模式、启用状态），无需重新部署。
- 凭据写入 D1 前必须 AES-256-GCM 加密，主密钥存 Worker Secrets；管理 API 不返回完整 Secret Key。
- 防 SSRF：限制协议、地址范围、重定向；不得声称 URL 字符串检查可完整防御。
- 桶保持私有；凭据最小权限。
- 有已发布资源引用的后端禁止直接删除。

## 6. 资源发布

- 资源记录字段：唯一 ID、Slug、展示名、文件名、大小、类型、描述、发布/更新时间、所属后端、Object Key、对象版本、发布状态、权限配置、缓存策略；版本号与 SHA-256 可选。
- 尽量通过 S3 HeadObject 获取元数据；ETag ≠ SHA-256。
- 删除资源记录默认不删 S3 原始文件。
- MVP 仅发布已存在的 S3 对象（网页上传待确认，见 DECISIONS.md）。

## 7. 永久链接

- 两类永久地址：资源详情页（如 `/f/{slug}`）与直接下载地址（如 `/d/{slug}`）；正式路由统一设计。
- Slug 可使用 3–64 个 ASCII 英文字母、数字、连字符（`-`）、下划线（`_`）和点（`.`），首尾须为字母或数字。保留大小写并精确匹配，例如 `SDGB_A005_20260610180958_0.opt`。
- 永久链接在资源生命周期内地址固定，权限规则每次请求生效。公开资源可匿名下载，受限资源每次请求校验会话或 Token 与角色。所有永久下载响应禁用下游缓存。
- 未登录浏览器用户引导登录；API 客户端返回 HTTP 错误而非 HTML。
- 禁止以 Slug 不可猜测性作为鉴权手段。

## 8. 下载引擎与缓存

- `/d/{slug}` 每次请求均先读取资源记录、检查发布状态、完成身份与权限校验并检查后端已启用，再调用同一 Worker 的 `DownloadCache` 内部入口或直连 S3。鉴权或状态读取异常时拒绝下载。
- Workers Cache 按资源 ID、资源修订号、发布 ETag 和后端修订号隔离。内部入口未命中时重新校验快照，以 SigV4 访问 S3 并校验发布 ETag，再流式返回。仅完整 `200` 且 `Cache-Control` 满足缓存条件的响应可入缓存。
- 文件传输保持 GET/HEAD、流式、文件响应头、条件请求、Range、206/416、断点续传和多线程。HEAD、禁用缓存的资源、已知超限对象以及同时带 Range 和普通条件头的请求直接回源。其余合格 Range 交由 Workers Cache，冷缓存可能读取完整文件，内部入口也可按收到的 Range 直通回源。全程不得整文件读入内存。
- 文件响应的 `X-ResourceHub-Cache` 取值为 `HIT`（内部平台状态为 `HIT`，含边缘和上层命中）、`MISS`（其他经内部入口的路径）或 `BYPASS`（直接回源）。认证失败和下载错误响应省略此头。
- 对外下载仍使用 `Cache-Control: private, no-store`。必须过滤存储地址、凭据、Object Key、预签名 URL、Location、S3 XML 错误和上游调试信息。
- `DEBUG_MODE` 默认关闭。开启时可在 Worker 日志中查看下载回源的 HTTP 状态、S3 错误码、S3 请求 ID 和已发送的条件头或 Range 头名称。

## 9. 程序化下载 API

- `POST /api/v1/resources/{slug}/download` + Bearer Token；验证后返回 JSON（名称、文件名、大小、版本、下载地址、认证说明、SHA-256 如有）。
- 返回的下载地址必须属于 ResourceHub；受限资源永久下载地址仍需后续验证；禁止 Token 放 URL 参数。
- 临时下载 Ticket 未纳入 MVP（见 DECISIONS.md）。

## 10. 下载页面

- 资源详情页展示：名称、文件名、大小、发布时间、描述、下载按钮、权限提示、版本/校验值（如有）。
- 状态区分：公开可下载 / 未登录提示登录 / 有权限可下载 / 无权限明确拒绝 / 已下架不可下载 / 不存在正确错误页 / 存储异常安全提示。
- 简洁风格，不做网盘界面；受限资源元数据未登录是否可见待确认（默认不可见）。

## 11. 前端

- 现代玻璃风（Glassmorphism）：简洁、克制、轻量、半透明卡片、统一设计语言、桌面+移动、浅色+深色主题。
- 默认简体中文，预留 i18n；站点名/描述/Logo 由环境变量配置。
- 管理后台实用为主；不做复杂仪表盘与装饰图表。

## 12. 成本控制

- 兼容 Workers Free / D1 Free / 免费 CDN / Workers Builds 免费额度；额度数值需以官方文档实时核实。
- Fail closed：额度耗尽、D1 故障、JWT 异常、权限读取失败时不得绕过访问控制。
- 重点验证：JWT 验签 CPU、JWKS 缓存、SigV4 CPU、AES 解密开销、D1 扫描行数、索引、流式传输、缓存、多线程消耗。
- 每次调用启用缓存的 `DownloadCache` 均额外计入一次 Workers 请求，含缓存命中。多线程下载按各请求的实际路径统计。
- 不为每次下载同步写大量日志；防恶意请求耗尽额度。

## 13. 配置体系

- 普通环境变量：站点信息 + OIDC 配置 + 缓存/会话参数。
- Worker Secrets：OIDC_CLIENT_SECRET（如需）、SESSION_SECRET（如需）、ENCRYPTION_KEY、DOWNLOAD_SIGNING_KEY（如实施 Ticket）。
- D1 动态配置：S3 后端、凭据、资源、权限、状态、缓存策略。
- 必须提供示例配置文件、字段说明、启动验证、清晰错误提示、本地/生产隔离；禁止默认密钥。

## 14. 测试与验收

- 覆盖：身份认证（签名/过期/Issuer/Audience/Claim/算法/JWKS 轮换/M2M 区分/角色解析/回调安全）、权限（匿名/正确角色/越权/改权限/下架/停用后端）、S3 与下载（签名/多后端/寻址模式/加解密/元数据/流式/HEAD/Range/206/416/续传/文件名/泄露检查）、缓存与异常（命中/未命中/共享/无权访问/下架后/版本变更/投毒/D1 不可用/S3 不可用/JWKS 不可用/CPU 可行性）。
- 必须区分：实际测试通过 / 静态分析 / 模拟环境 / 需真实环境 / 未测试 / 失败。

## 15. 开源与部署

- 分支：main 稳定 + dev 开发 + feature/*；Git 管理，面向 GitHub 开源。
- 必须提供：package.json、锁文件、Wrangler 配置、D1 Migration、本地开发配置、示例环境变量、.gitignore、README、LICENSE、测试配置、部署文档。
- 支持 Workers Builds 自动部署 + Wrangler 手动部署；生产自动部署必须处理 Migration；开发分支不得连接生产数据库/密钥。
- 未经用户明确授权禁止：部署生产、生产迁移、删生产数据、改真实 S3、推送未确认远程、改生产 IDP 配置、开通付费服务。
