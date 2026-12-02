# 程序化客户端集成指南

面向通过 API 自动获取下载地址的应用程序（下载器、更新器、脚本等）。所有示例假设站点地址为 `https://download.example.com`，实际以部署配置为准。

## 认证方式

ResourceHub 只接受 **Access Token（JWT）**，不接受用户名密码或签名 URL。令牌通过请求头传递：

```
Authorization: Bearer <ACCESS_TOKEN>
```

**禁止将 Token 放入 URL 查询参数**（会经日志、浏览器历史与 Referer 泄露）。

### 用户令牌（可访问受限资源）

通过你的 OIDC 身份提供商（如 Logto）签发的 Access Token：

- 授权请求必须携带 **API Resource**（resource indicator），否则签发的是不透明令牌，ResourceHub 将拒绝（401）。
- 受限资源要求特定角色：角色由 IDP 管理员配置并注入 Access Token（如 Logto 的 getCustomJwtClaims）；任意匹配一个所需角色即可访问。

### M2M 令牌（机器对机器）

Logto M2M 应用可通过 client credentials 获取令牌。**能力边界（如实声明）**：

- M2M 令牌默认没有用户角色 → 仅能访问**公开资源**。
- 受限资源访问需要 IDP 侧在自定义 Claims 中为该 M2M 令牌注入所需角色（理论可行，需实测确认后使用）。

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
| 403 | 已认证但无所需角色 | 联系管理员分配角色，或检查角色 claim 注入配置 |
| 404 | 资源不存在或已下架（统一语义，无法区分） | 停止重试 |
| 503 | 存储后端停用 / 上游异常 / 平台额度耗尽 | 稍后重试；503 持续出现请联系站点管理员 |
| 416 | Range Not Satisfiable | 修正 Range 范围 |

响应统一为 JSON：`{ "error": { "code": "...", "message": "..." } }`；下载成功时为文件流。

## 令牌有效期说明（如实声明）

ResourceHub 在边缘节点离线验签 JWT。用户角色在 IDP 被撤销后，**已签发且未过期的令牌在有效期内仍可能被接受**——请设置合理的令牌有效期并在业务侧评估风险。
