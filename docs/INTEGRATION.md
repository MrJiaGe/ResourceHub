# 程序化客户端集成指南

面向通过 API 自动获取下载地址的应用程序（下载器、更新器、脚本等）。所有示例假设站点地址为 `https://download.example.com`，实际以部署配置为准。

## 认证方式

ResourceHub 只接受 **JWT Access Token（RFC 9068，`typ=at+jwt`）**，不接受用户名密码或签名 URL。令牌通过请求头传递：

```
Authorization: Bearer <ACCESS_TOKEN>
```

**禁止将 Token 放入 URL 查询参数**（会经日志、浏览器历史与 Referer 泄露）。

### 原生应用复用自己的 API Access Token

以 MT 为例，MT 已通过 Logto 登录并从现有 API Resource 取得用户 JWT Access Token。RH 的资源管理员在发布表单选择「受限」并启用「应用 API 授权」，填写以下三项。也可以将三项保存为名字为 MT 的模板，发布下一份安装包时直接选择并按需调整。

| 字段 | 示例 |
|---|---|
| 应用的 API Resource | `https://api.mt.example.com`，与 Token 的唯一 `aud` 一致 |
| 应用的 App ID | `mt-client`，与 Token 的 `client_id` 一致 |
| 应用的下载权限 | `mt:read`，使用 MT API 已授予用户且出现在 Token `scope` 中的权限 |

仅按 MT 应用权限授权时，RH 角色列表可留空。MT 继续通过 SDK 获取其现有 API 的 Token，无需向 Logto 增加 RH API Resource 或 scope，也无需在 RH 配置 `OIDC_SCOPE_ROLES`。RH 验证部署指定的 Issuer、签名、期限和令牌类型。应用规则仅适用于申请下载地址和文件的 GET/HEAD 请求，浏览器登录、资源详情和管理接口按 RH Audience 工作。应用规则仍要求用户主体，拒绝 M2M Token。

MT 用现有的 API Access Token 发起以下请求。每次文件请求及 Range 续传均用同种令牌重新校验。

```bash
curl --fail-with-body -X POST \
  -H "Authorization: Bearer $MT_ACCESS_TOKEN" \
  https://dl.wdtngzs.top/api/v1/resources/mt-update/download

# 用接口 JSON 返回的 downloadUrl 下载
curl --fail-with-body -o mt-update.zip \
  -H "Authorization: Bearer $MT_ACCESS_TOKEN" \
  https://dl.wdtngzs.top/d/mt-update
```

### 使用 RH 自身 Audience 的用户令牌

通过你的 OIDC 身份提供商（如 Logto）签发的 Access Token：

- 向 Logto 请求授权、换码和刷新时都携带同一个 **API Resource**。令牌必须包含 `exp`、`sub`、`client_id`，Audience 必须匹配部署配置的独立 API Resource。
- 受限资源要求特定角色：角色由 IDP 管理员配置并注入 Access Token（如 Logto 的 getCustomJwtClaims，或在 `OIDC_SCOPE_ROLES` 中将 Logto API 权限映射为同名角色）；任意匹配一个所需角色即可访问。
- **应用（appid）校验**：受限资源可由管理员配置"跨 appid 放行"（见下）。未配置时仅部署站点自身应用（`OIDC_CLIENT_ID`）签发的令牌可访问受限资源；第三方应用（如你的更新器 App）签发的令牌会被拒绝，除非该资源勾选了跨 appid 且你的应用 appid 在白名单内或资源配置为通配。

### 跨 appid 放行（由资源管理员配置）

受限资源可单独配置允许的签发应用（client_id）白名单：

| 资源配置 | 允许访问的令牌 |
|---|---|
| 未勾选跨 appid（默认） | 仅平台自身应用的**用户令牌** |
| 勾选且填写 appid 列表 | 平台自身应用和列表内应用的**用户令牌** |
| 勾选且填写 `*` 或留空 | 本身份服务签发的**任何应用**的用户令牌 |

- 配置跨 appid 不免除角色要求：令牌仍须满足资源的角色配置（或为管理员）。
- 受限资源的三种配置均拒绝 M2M 机器令牌（`client_credentials`）。

### M2M 令牌（机器对机器）

Logto M2M 应用可通过 client credentials 获取令牌。**能力边界（如实声明）**：

- M2M 令牌可通过程序化接口使用面向 RH 的令牌取得公开资源地址。管理接口及受限资源仅接受用户主体。
- IdP 须让客户端凭据令牌使用 `sub == client_id`，或为其签发 `grant_type=client_credentials` 或 `gty=client-credentials` 声明。Logto 使用客户端标识作为 M2M 主体。

## 调用流程

### 1. 获取下载地址

```
POST /api/v1/resources/{slug}/download
Authorization: Bearer <ACCESS_TOKEN>
```

响应：

```json
{
  "slug": "launcher",
  "name": "Launcher",
  "fileName": "launcher.zip",
  "fileSize": 123456,
  "version": "1.0.0",
  "sha256": "（如已配置）",
  "downloadUrl": "https://download.example.com/d/launcher",
  "authRequired": true
}
```

- `downloadUrl` 始终指向 ResourceHub 自身（永不指向真实 S3 地址）。
- `authRequired: true` 时，下载该地址必须继续携带 `Authorization` 头；`false` 时可匿名下载。

### 2. 下载文件

```bash
# 公开资源或 authRequired=false
curl -L -O https://download.example.com/d/launcher

# 受限资源（authRequired=true）
curl -L -O -H "Authorization: Bearer <ACCESS_TOKEN>" https://download.example.com/d/launcher
```

### 3. 断点续传 / 多线程下载

`/d/{slug}` 支持 HTTP Range（206/416），标准下载器（wget -c、aria2 等）可直接使用：

```bash
curl -L -C - -H "Authorization: Bearer <ACCESS_TOKEN>" -o launcher.zip https://download.example.com/d/launcher
```

注意：每个 Range 并发请求独立计入平台请求额度；下载地址是永久链接，但权限规则实时生效——下架或权限变更后请求将被拒绝。

## 错误码

| 状态码 | 含义 | 处理建议 |
|---|---|---|
| 401 | 未认证 / 令牌无效或过期 | 刷新令牌后重试；确认授权请求携带了 API Resource |
| 403 | 已认证但 appid、角色或主体类型不符合策略 | 核对 `client_id`、用户角色及资源的跨 appid 配置 |
| 404 | 资源不存在或已下架（统一语义，无法区分） | 停止重试 |
| 503 | 存储后端停用 / 上游异常 / 平台额度耗尽 | 稍后重试；503 持续出现请联系站点管理员 |
| 416 | Range Not Satisfiable | 修正 Range 范围 |

响应统一为 JSON：`{ "error": { "code": "...", "message": "..." } }`；下载成功时为文件流。

## 令牌有效期说明（如实声明）

ResourceHub 在边缘节点离线验签 JWT。用户角色在 IDP 被撤销后，**已签发且未过期的令牌在有效期内仍可能被接受**——请设置合理的令牌有效期并在业务侧评估风险。

更新客户端应保存初次下载响应的强 ETag，续传时发送 `If-Range`。收到 200 时以完整响应替换临时文件，收到 206 时才追加。上架后直接覆盖 S3 同名对象时，请重新编辑或上架以采集新 ETag。收到 503 时应重试并检查是否已重新发布。
