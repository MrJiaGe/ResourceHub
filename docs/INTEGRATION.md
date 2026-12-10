# ResourceHub 应用下载对接指南

生产服务地址为 `https://dl.wdtngzs.top`。本指南以原生应用 MT 下载受限更新包为例。文中的 `mt-update`、`https://api.mt.example.com`、`mt-client` 和 `mt:read` 均为示例值，请换成实际发布配置。

## 1. RH 管理员发布资源

在 RH 后台打开资源列表并选择「发布资源」，填写存储后端、对象路径和资源 Slug。选择「受限（需身份授权）」，启用「应用 API 授权」，填写下列配置。

| RH 表单字段 | 示例 | 与 MT 的对应关系 |
|---|---|---|
| Slug | `mt-update` | 管理员提供给 MT 的资源标识，创建后固定 |
| 应用的 API Resource | `https://api.mt.example.com` | MT 现有 API 的 Resource 标识，与 JWT 的唯一 `aud` 精确匹配 |
| 应用的 App ID | `mt-client` | MT 在 Logto 的应用 ID，与 JWT 的 `client_id` 精确匹配 |
| 应用的下载权限（scope） | `mt:read` | MT API 已授予目标用户的权限，与 JWT `scope` 中的一项精确匹配 |

每条资源可配置一组应用 API 授权。管理员可手动填写，也可将应用的三个授权字段保存为模板，下次发布时选中模板即可带入。每条资源保存自己的授权配置。仅按应用 API 权限授权时，RH 角色可留空，应用侧继续沿用现有的 API Resource 和权限配置。

发布后，将 **RH 站点地址和 Slug** 提供给应用开发者。若客户端用接口响应检测更新，发布时应填写版本号，填写 SHA-256 后客户端也可用它核验文件完整性。

## 2. MT 取得自己的 API Access Token

MT 按现有 Logto 登录流程，从原有的 API Resource 获取**当前用户的 JWT Access Token**。如果用户已经登录且该 Token 仍有效，可直接复用。MT 与 RH 须使用同一 OIDC Issuer。

| JWT 项 | 要求 |
|---|---|
| `typ` | JWT 的 JOSE 头标记 Access Token 类型为 `at+jwt` |
| `iss`、签名、`exp` | 由 RH 配置的 OIDC Issuer 签发，签名可验证且在有效期内。若令牌有 `nbf`，也要满足其生效时间 |
| `aud` | 唯一受众为 MT 自己的 API Resource |
| `sub`、`client_id` | `sub` 为用户主体，`client_id` 为 MT 的 App ID |
| `scope` | 空格分隔的已授予权限，包含资源绑定的完整 scope，例如 `mt:read` |

应用必须发送用户 Access Token。ID Token、Refresh Token 和 `client_credentials` 取得的 M2M Token 均无法用于此受限下载路径。Token 放在 `Authorization` 请求头中，并从日志和错误报告中移除。

## 3. 申请下载地址并下载

### 申请下载地址

```http
POST /api/v1/resources/mt-update/download HTTP/1.1
Host: dl.wdtngzs.top
Authorization: Bearer <MT_API_ACCESS_TOKEN>
```

请求无需请求体。成功返回 `200 OK` 和 JSON。

```json
{
  "slug": "mt-update",
  "name": "MT 更新包",
  "fileName": "mt-update.zip",
  "fileSize": 123456,
  "version": "1.2.0",
  "downloadUrl": "https://dl.wdtngzs.top/d/mt-update",
  "authRequired": true
}
```

| 响应字段 | 用途 |
|---|---|
| `slug`、`name` | 资源标识和展示名称 |
| `fileName`、`fileSize` | 建议文件名和字节数 |
| `version`、`sha256` | 可选字段，仅在发布时填写后返回。`sha256` 为 64 位十六进制字符串 |
| `downloadUrl` | RH 返回的文件地址。客户端使用返回值发起文件请求 |
| `authRequired` | 为 `true` 时，请求文件必须继续携带有效的应用 API Access Token |

### 请求文件

```http
GET /d/mt-update HTTP/1.1
Host: dl.wdtngzs.top
Authorization: Bearer <MT_API_ACCESS_TOKEN>
```

正常下载返回 `200` 和文件流。也可使用 `HEAD` 获取响应头，每次请求均按资源的当前配置鉴权。`downloadUrl` 可重复使用，访问权限随资源发布状态和 Token 有效期变化。文件经 RH 流式返回，地址指向 RH 的下载端点。

### PowerShell 示例

下例假设调用环境已设置 `MT_ACCESS_TOKEN`。下载地址需属于已配置的 RH HTTPS 源，客户端拿到文件并通过可选 SHA-256 核验后才发布本地成品。

```powershell
$rhBase = [uri]'https://dl.wdtngzs.top'
$slug = 'mt-update'
if ([string]::IsNullOrWhiteSpace($env:MT_ACCESS_TOKEN)) {
    throw '缺少 MT 用户 API Access Token'
}
$auth = @{ Authorization = "Bearer $($env:MT_ACCESS_TOKEN)" }
$requestUri = [uri]::new($rhBase, "/api/v1/resources/$slug/download")
$release = Invoke-RestMethod -Uri $requestUri -Method Post -Headers $auth `
    -MaximumRedirection 0 -ErrorAction Stop

$fileUri = [uri]$release.downloadUrl
if (!$fileUri.IsAbsoluteUri -or $fileUri.Scheme -ne 'https' -or
    $fileUri.Authority -ne $rhBase.Authority -or $fileUri.UserInfo) {
    throw '下载地址不属于配置的 RH 站点'
}
$downloadHeaders = @{}
if ($release.authRequired) { $downloadHeaders = $auth }
$partialPath = 'mt-update.zip.part'
Invoke-WebRequest -Uri $fileUri -Headers $downloadHeaders -OutFile $partialPath `
    -MaximumRedirection 0 -ErrorAction Stop
if ($release.sha256 -and (Get-FileHash -LiteralPath $partialPath -Algorithm SHA256).Hash -ine $release.sha256) {
    throw '文件 SHA-256 校验失败'
}
Move-Item -LiteralPath $partialPath -Destination 'mt-update.zip' -Force -ErrorAction Stop
```

## 4. 断点续传

客户端下载时可保存 RH 响应的强 `ETag`。续传时每个请求携带 `Authorization`，同时发送 `Range: bytes=<已写入字节数>-` 和 `If-Range: <已保存的强 ETag>`。

- `206 Partial Content` 时先检查 `Content-Range` 起点等于本地文件长度，再追加。
- `200 OK` 时用完整响应替换临时文件。版本变化或存储后端返回完整文件时会走这条路径。
- `416 Range Not Satisfiable` 时核对当前长度与版本，必要时重新下载。
- Token 到期时从 MT 的登录会话获取新的同一 API 的 Access Token，再用原地址继续下载。

## 5. 联调和排错

| 状态 | 常见原因和客户端处理 |
|---|---|
| `401 Unauthorized` | 缺少、过期或无效的 Token，或目标 Audience 与该资源配置不匹配。检查是否启用「应用 API 授权」并绑定 MT 的正确 API Resource，更新 Token 后重试一次 |
| `403 Forbidden` | JWT 已通过基础验证，但 App ID、scope、用户主体或 Audience 数量不符合资源规则。核对资源配置与实际令牌声明 |
| `404 Not Found` | Slug 有误、资源不存在或已下架。向资源管理员确认 |
| `302 Found` | 对受限文件的请求缺少 `Authorization` 时可能被引导至 RH 浏览器登录。原生应用应携带 Token 重新请求 |
| `503 Service Unavailable` | RH 的认证或存储服务暂时不可用。稍后重试，持续失败时提交请求路径、时间和响应中的错误代码 |

API 错误通常返回 `{"error":{"code":"...","message":"..."}}`。客户端可记录 HTTP 状态和错误代码。若权限只在 Logto 中撤销，已签发的 JWT 仍可能在有效期内通过；RH 资源权限变更会在下一次请求时检查。

联调时，用一枚真实、有权限的 MT 用户 Access Token 验证申请链接和文件下载，再用一枚缺少所需 scope 的用户 Token 验证返回 `403`。若适用，再通过 `HEAD` 和 Range 请求验证续传。

## 其他访问方式

- **公开资源**可匿名 `GET /d/{slug}`，也可分享浏览器下载页 `/f/{slug}`。如需通过 `POST /api/v1/resources/{slug}/download` 获取 JSON，需发送面向 RH 自身 API Resource 的 Access Token。
- **面向 RH 的用户令牌**使用 `https://dl.wdtngzs.top/api` 作为 Audience。外部应用使用它访问受限资源时，管理员通过「跨 appid 放行」允许该应用，并配置相应 RH 角色。此模式独立于应用 API 授权规则。
- **M2M 令牌**使用 RH Audience 时可取得公开资源地址。外部应用自有 API 的授权规则适用于获取地址和 `GET`、`HEAD`，RH 资源详情和管理接口继续使用 RH 自身的身份与权限。

[完整 API 字段与管理接口](API.md)
