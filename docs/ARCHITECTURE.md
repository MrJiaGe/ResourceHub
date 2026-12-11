# 架构设计

状态：初稿定稿（阶段 0）。技术核实依据见 [TECH-VERIFICATION.md](TECH-VERIFICATION.md)，决策理由见 [DECISIONS.md](DECISIONS.md)。

## 总体架构

```
浏览器 / API 客户端
        │  HTTPS（自定义域名，硬性要求）
        ▼
┌─────────────────────────────────────────────┐
│            Cloudflare Worker（单实例）        │
│  Hono 路由                                   │
│  ├─ /api/v1/*            后端 API            │
│  ├─ /f/{slug}            资源详情页(SPA 路由) │
│  ├─ /d/{slug}            直接下载            │
│  └─ 其余请求             Static Assets(SPA)  │
│                                             │
│  内部模块：                                   │
│  ├─ auth/     OIDC 登录（openid-client）     │
│  ├─ jwt/      Bearer 验签（jose + JWKS）     │
│  ├─ rbac/     角色解析与权限校验              │
│  ├─ backends/ S3 后端管理与凭据加解密         │
│  ├─ resources/资源记录与发布状态              │
│  ├─ DownloadCache（内部文件入口）           │
│  └─ proxy/    S3 流式代理（aws4fetch）       │
└──────┬──────────────┬──────────────┬────────┘
       ▼              ▼              ▼
   Cloudflare D1   Workers Cache  外部 OIDC (Logto)
  （元数据/会话）  （边缘/上层）   （身份/角色/JWKS）
                      │
                      ▼  SigV4 请求头签名，流式转发，无 302
              第三方 S3 兼容存储 ×N
```

- 前后端同仓同 Worker：React（Vite 构建 → dist/client）由 Static Assets 提供；未命中资产的请求进入 Worker，API 路由处理，其余回落 SPA（ASSETS.fetch）。
- 前端结构：手写极简路由（popstate + matchRoute，无路由库）、Site/Auth Context、文案集中 i18n 对象（预留多语言）、CSS 变量设计系统（浅/深主题）；不引入 UI 组件库/CSS 框架。
- 不引入 KV / Durable Objects / Queues（需求第 2 节第 8 条）。

## 身份认证

- 浏览器：openid-client v6 完成 Discovery（校验 Issuer 与配置一致）+ Authorization Code + PKCE（S256，state/nonce）；会话为 D1 服务端会话（D2），Cookie 仅含随机会话 ID。
- API：按 JWKS URI 复用 jose 验签器。验证 RFC 9068 Access Token 类型、算法、Issuer、独立 Audience、有效期、Subject、客户端、角色及 nbf。机器主体只允许访问公开资源。
- 部署者可将同一 Issuer 的 Discovery `jwks_uri` 配置为 `OIDC_JWKS_URI`。Bearer 验签直接使用该公钥集地址，浏览器登录和会话继续通过 Discovery 获取端点。
- 下载路由可选择资源记录中显式绑定的应用 Audience。应用 JWT 校验沿用同一 Issuer、JWKS 和算法规则，下载权限独立于 RH 身份，详见 D12。
- Logto 约束（D5/D6）：授权、换码和刷新传递同一 API Resource。回调在写会话前验证 Access Token 的用户主体和客户端与本次登录匹配。角色经 getCustomJwtClaims 注入 Access Token。
- 用户唯一身份：issuer + subject（idp_sub_pair）。
- **管理员判定**：与普通角色同一机制——从已验证令牌的角色声明（OIDC_ROLES_CLAIM）解析出的角色，与部署环境变量 `OIDC_ADMIN_ROLES`（逗号分隔，可配置多个）取交集即视为管理员；不存在独立的 admin 声明或硬编码角色名。`AuthUser.isAdmin` 为服务端派生字段，不来自令牌直接读取。

## 下载流水线（对应需求第 8 节，顺序不可变）

```
GET/HEAD /d/{slug}
 1. 读取资源单行快照（发布状态、公开/受限模式、角色、对象版本）
 2. 受限资源要求用户令牌，同时校验客户端和角色。客户端须为平台应用或获资源放行。任一角色匹配或管理员可通过角色校验
 3. 检查后端启用状态，选择直连 S3 或调用 ctx.exports.DownloadCache.fetch()
 4. 内部缓存未命中时重新校验资源和后端快照，以 SigV4 访问 S3，用 If-Match 约束发布 ETag，并校验响应的 ETag
 5. 对外直接复用源响应体，仅保留白名单响应头并发送 private, no-store
```

- `DownloadCache` 是同一 Worker 的命名内部入口。Wrangler 仅通过 `exports.DownloadCache.cache.enabled` 为该入口启用 Workers Cache。默认入口每次执行下载鉴权和状态检查。Cloudflare 先查边缘缓存，未命中再查上层缓存。缓存过期后必须重新验证，回源异常时返回错误。
- 内部缓存按资源 ID、资源修订号、发布 ETag 和后端修订号隔离。内部请求由服务器从已授权状态构造，不携带客户端会话或 Token。仅完整 `200`、长度有效且未超限、无 `Content-Encoding`、`Set-Cookie` 或 `Content-Range` 的内部响应可以设置允许缓存的 `Cache-Control`。凭据和上游标识头不进入缓存。
- HEAD、`cachePolicy` 禁用缓存、已知超限对象，以及有效 Range 与 `If-None-Match` 或 `If-Modified-Since` 同时出现时，直接流式回源。请求含 `If-Range` 时，只在匹配强 ETag 的情况下发送部分响应。HEAD 回源校验同一发布 ETag。
- 合格 Range 交由 Workers Cache 从完整响应生成 206 或 416。冷缓存可能向 S3 读取完整文件。内部入口若收到 Range 可直通 S3。若平台移除了 Range 并返回可识别的不可缓存完整响应，对外入口按原 Range 再回源，文件响应仍标记 `MISS`。部分响应不入缓存。
- 内部入口和对外入口都直接复用源响应体，由 Workers 运行时转发并保留源流的已知传输长度。大文件及 Range 响应不经 JavaScript 逐块读写。`304` 与 `416` 无响应体。
- `src/server/download/diagnostics.ts` 在下载的签名回源层接收 HTTP 错误。`DEBUG_MODE` 开启时，GET 最多读取错误体前 4 KiB，等待上限为 500 ms。HEAD 从响应头读取可用的错误字段。日志事件 `s3_download_error` 只记录方法、状态、可解析的错误码和请求 ID，以及实际发送的条件头与 Range 头名称。有 Range 的 `416` 属于正常协议响应。
- 资源与显式权限存于 D1 同一行。修改使用资源修订号保护。后端由外键保护，已引用后端的对象定位配置固定。永久 Slug 创建后不可修改或复用。

## 凭据安全

- Secret Access Key：AES-256-GCM（Web Crypto）加密入库，随机 IV，密文含密钥版本前缀；主密钥 ENCRYPTION_KEY 存 Worker Secrets。
- 管理接口永不返回 Secret 明文；S3 对象访问用 SigV4 请求头签名，预签名 URL 不生成、不返回。

## 目录结构

```
src/
├── server/            # Worker 后端（Hono）
│   ├── index.ts       # 入口与路由装配
│   ├── types.ts       # Env 绑定类型
│   └── routes/        # 路由模块（health/auth/admin/resources/download）
└── frontend/          # React 前端（Vite）
migrations/            # D1 SQL 迁移
docs/                  # 项目文档
```

## 性能与额度要点

- 外部下载请求每次执行授权和状态查询。调用启用缓存的 `DownloadCache` 额外计一次 Workers 请求，边缘或上层命中时可省去该入口的 Worker CPU 和 S3 请求，未命中时还需校验快照并回源。
- 头号风险：Free 10ms CPU（JWT + SigV4 + AES 组合），官方口径鉴权负载 10–20ms；缓解：算法白名单最小化、复用 JWKS/客户端实例、凭据按次解密不跨请求缓存；阶段 8 实测，确认为瓶颈时将 Workers Paid 作为部署选项而非架构假设。
- D1 索引设计降低 rows read（slug、resource_id、expires_at）。
