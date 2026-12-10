# API 接口规范

状态：初稿（阶段 0 设计，随开发调整）。基础路径 `/api/v1`。

## 约定

- JSON 响应；错误统一结构：`{ "error": { "code": "...", "message": "..." } }`。
- 浏览器认证：HttpOnly Secure 会话 Cookie；程序化认证：`Authorization: Bearer <access_token>`。
- 所有鉴权在服务端执行；失败返回对应 HTTP 状态码（401/403/404/503），不返回 HTML。
- 未匹配的 `/api/*` 路径一律返回 404 JSON（绝不回落 HTML）。
- 全局安全响应头：`X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`、`X-Frame-Options: DENY`；静态资源经 `_headers` 附加（HTML 另含 CSP）。
- 程序化客户端接入方式见 [INTEGRATION.md](INTEGRATION.md)。

## 公开接口

### GET /api/v1/health

健康检查（含 D1 连通性）。响应：`{ "status": "ok" }`。

### GET /api/v1/site

站点公开配置（非敏感字段，供前端渲染）：`{ siteName, siteDescription, siteLogoUrl, defaultLocale }`。

### GET /api/v1/resources/{slug}

公开资源详情数据（供 /f/{slug} 页面消费）：

- 公开资源：200 `{ "resource": { slug, displayName, fileName, fileSize, contentType, description, versionLabel, sha256, publishedAt, updatedAt }, "access": "public" }`；**不含 backend/object_key**。
- 受限资源已登录且有角色：200，`access: "granted"`。
- 受限资源未登录：404（元数据不可见，已确认 #8）。
- 受限资源已登录无角色：403 明确拒绝。
- 不存在/未发布：404（统一语义）。已授权但存储不可用时返回 503。

### POST /api/v1/resources/{slug}/download

`slug` 按发布时的大小写精确匹配，支持文件名形式，例如 `SDGB_A005_20260610180958_0.opt`。规则见 [永久链接](REQUIREMENTS.md#7-永久链接)。

`Authorization: Bearer <access_token>`。校验签名、Issuer、Audience、有效期及按资源配置的角色或应用 scope 后返回：

```json
{
  "slug": "launcher",
  "name": "...",
  "fileName": "...",
  "fileSize": 123456,
  "version": "（如有）",
  "sha256": "（如有）",
  "downloadUrl": "https://<site>/d/launcher",
  "authRequired": true
}
```

`downloadUrl` 始终指向 ResourceHub 自身；受限资源下载时仍需携带 Authorization 头。

## 永久链接

- `GET|HEAD /d/{slug}` 由 Worker 流式返回文件。每次请求先完成身份与权限校验并检查资源已发布、后端已启用，再使用 Workers Cache 或通过 SigV4 直连 S3。响应头按白名单过滤。
  - 公开资源允许匿名流式下载。
  - 受限资源：浏览器未登录 → 302 引导登录（return_to 指回下载地址）；API 客户端无效令牌 → 401 JSON；无权限 → 403；已认证且有角色/管理员 → 下载。
  - 不存在/未发布 → 404（统一语义）；后端停用/存储异常 → 503。
  - HTTP 缓存头：所有永久链接统一发送 `private, no-store`。资源的 `cachePolicy` 只控制 Worker 内部缓存。
  - `X-ResourceHub-Cache` 标记本次文件响应的来源，适用于 `200`、`206`、`304` 和 `416`。
    - `HIT` 表示内部入口的 `CF-Cache-Status` 为 `HIT`，边缘和上层命中均使用此值。
    - `MISS` 表示请求经过内部入口，但平台未报告 `HIT`。回源响应能否入缓存取决于完整 `200` 响应及其 `Cache-Control`。
    - `BYPASS` 表示直接回源，包括 `HEAD`、资源禁用内部缓存、已知超限对象，或有效 `Range` 与 `If-None-Match` / `If-Modified-Since` 同时出现。
    - 登录跳转、认证失败、权限拒绝、资源不存在和下载错误响应省略此头。文件范围无效的 `416` 按上述文件响应规则处理。
  - Range 请求支持 `206` 和 `416`。合格的 Range 由 Workers Cache 从完整响应切片，冷缓存可能读取完整文件，内部入口也可能按 Range 直通回源。若 `If-Range` 与当前强 ETag 不匹配，则返回完整文件。
  - 条件请求继续支持 `If-None-Match` 和 `If-Modified-Since`，满足条件时返回 `304`。
- `GET /f/{slug}`：资源详情页（SPA 路由，数据来自 `GET /api/v1/resources/{slug}`；页面美化属阶段 6）。

## 认证接口

### GET /api/v1/auth/login

发起 OIDC Authorization Code + PKCE 登录（生成 state/nonce/verifier）。

### GET /api/v1/auth/callback

OIDC 回调使用 API Resource 换取令牌。Access Token 验签通过且用户主体与 ID Token 一致时，建立会话并回到原页面。

### POST /api/v1/auth/logout

需要与 `SITE_URL` 一致的 `Origin`。销毁 D1 会话并清除 Cookie，返回 `{ "redirectTo": "/" }` 或身份提供商的登出地址。

### GET /api/v1/auth/me

返回当前登录用户信息（身份、解析后的角色、是否管理员）。

## 下载 API

### POST /api/v1/resources/{slug}/download

`Authorization: Bearer <access_token>`。校验签名、Issuer、Audience、有效期及按资源配置的角色或应用 scope 后返回：

```json
{
  "slug": "launcher",
  "name": "...",
  "fileName": "...",
  "fileSize": 123456,
  "version": "1.0.0",
  "sha256": "（如有）",
  "downloadUrl": "https://<site>/d/launcher",
  "authRequired": true
}
```

`downloadUrl` 始终指向 ResourceHub 自身；受限资源下载时仍需携带 Authorization 头。

## 管理接口（需管理员用户角色，独立服务端校验）

Cookie 鉴权的写操作要求与 `SITE_URL` 一致的 `Origin`。有请求体的管理接口要求 `Content-Type: application/json`。

### S3 后端

- `GET /api/v1/admin/backends`：列表（不返回 Secret）。
- `POST /api/v1/admin/backends`：添加（凭据服务端加密后入库）。
- `PUT /api/v1/admin/backends/{id}`：修改。存在资源引用时，Endpoint、Bucket 和寻址方式固定。
- `POST /api/v1/admin/backends/{id}/test`：连接测试（HeadBucket）。
- `PATCH /api/v1/admin/backends/{id}/enabled`：启用/停用。
- `DELETE /api/v1/admin/backends/{id}`：仅允许删除无资源引用的后端。

### 资源

- `GET /api/v1/admin/resources`：列表（分页）。
- `POST /api/v1/admin/resources`：发布（指定后端 + Object Key，服务端 HeadObject 获取元数据）。
- `PUT /api/v1/admin/resources/{id}`：修改信息/权限/版本/SHA-256。
- `PATCH /api/v1/admin/resources/{id}/published`：发布/下架。
- `DELETE /api/v1/admin/resources/{id}`：仅删除记录，不删 S3 文件。

## 尚未确定（不在 MVP）

- 临时下载 Ticket 签发接口（见 DECISIONS.md 待确认项）。
- 下载统计接口。
- latest 版本链接与自动更新清单 API。

### 应用 API 授权模板

- `GET /api/v1/admin/access-templates` 返回 `{ templates }`。
- `POST /api/v1/admin/access-templates` 接受 `{ name, audience, clientId, scope }`，成功返回 `201 { template }`。模板重名返回 `409`。
- `DELETE /api/v1/admin/access-templates/{id}` 返回 `{ deleted: true }`。模板用于复制字段，资源直接持有授权配置。

### 发布与编辑字段

- 创建和全量编辑均须显式发送 `permissions` 字符串数组。`[]` 且未绑定 `externalAccess` 时为公开。非空数组或绑定应用 API 时为受限。遗漏或传 null 返回 400。
- `allowedClientIds`（可选，跨 appid 放行）：省略或 `null` = 仅平台自身应用的用户令牌可参与访问校验；`[]` = 允许同一身份服务的任何应用；非空数组 = 在平台自身应用之外追加允许的 appid。`["*"]` 写入前规范化为 `[]`。全量编辑须带上要保留的值。公开资源禁止配置跨 appid 值（400）。该白名单作用于 RH Audience 的用户令牌，此授权路径要求角色或管理员身份。
- `externalAccess` 接受 `{ audience, clientId, scope }` 或 `null`。应用 API 令牌须同时匹配这三个值，规则独立于 `permissions` 和 `allowedClientIds`。编辑省略该字段时保留既有规则，显式传 `null` 时删除。所有受限资源拒绝 M2M 令牌。
- `fileName` 是独立的对外文件名。创建时省略则使用 `<slug>.download`，编辑时省略则保留当前值。Slug 创建后固定，删除后仍保留归属。
- 后端须启用，成功的 HeadObject 须返回有效文件大小和 ETag。编辑和上架会重新读取对象元数据。内容版本变更时旧 SHA-256 会清除。编辑可携带上次读取的 `revision`，资源已变化时返回 409。
