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
│  ├─ cache/    下载缓存（Cache API）          │
│  └─ proxy/    S3 流式代理（aws4fetch）       │
└──────┬──────────────┬──────────────┬────────┘
       ▼              ▼              ▼
   Cloudflare D1   Cache API     外部 OIDC (Logto)
  （元数据/会话）  （文件缓存）   （身份/角色/JWKS）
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
- 下载路由可选择资源记录中显式绑定的应用 Audience。应用 JWT 校验沿用同一 Issuer、JWKS 和算法规则，下载权限独立于 RH 身份，详见 D12。
- Logto 约束（D5/D6）：授权、换码和刷新传递同一 API Resource。回调在写会话前验证 Access Token 的用户主体和客户端与本次登录匹配。角色经 getCustomJwtClaims 注入 Access Token。
- 用户唯一身份：issuer + subject（idp_sub_pair）。
- **管理员判定**：与普通角色同一机制——从已验证令牌的角色声明（OIDC_ROLES_CLAIM）解析出的角色，与部署环境变量 `OIDC_ADMIN_ROLES`（逗号分隔，可配置多个）取交集即视为管理员；不存在独立的 admin 声明或硬编码角色名。`AuthUser.isAdmin` 为服务端派生字段，不来自令牌直接读取。

## 下载流水线（对应需求第 14 节，顺序不可变）

```
GET/HEAD /d/{slug}
 1. 读取资源单行快照（发布状态、公开/受限模式、角色、对象版本）
 2. 受限资源要求用户令牌，同时校验客户端和角色。客户端须为平台应用或获资源放行。任一角色匹配或管理员可通过角色校验
 3. 检查后端启用状态，查询内部缓存
 4. 缓存未命中：SigV4 请求头签名访问 S3，用 If-Match 约束发布 ETag
 5. 流式转发，限制透传响应头，全部发送 private, no-store
```

- 缓存键由后端 ID、后端修订号、Key 和发布 ETag 编码得到。每次下载重新读取授权，公开/受限资源均可共享内部缓存。资源策略 `no-store` 禁用内部缓存。
- 完整 200、长度有效、无 Content-Encoding/Set-Cookie 时可尝试写缓存。缓存流和客户端流使用 `FixedLengthStream`，后台写入由 `waitUntil` 持有。缓存最多挂起一个受限大小的块，遇到慢写入时放弃镜像。超限文件直接转发。
- Range 继续支持缓存生成 206 和回源。请求含 `If-Range` 时，只在匹配强 ETag 的情况下发送部分响应。HEAD 回源校验同一发布 ETag。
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

- 单次受限下载预算：约 3–5 次 D1 查询 + 1 次 S3 subrequest + 缓存读写，远低于 Free 50 subrequest / 50 查询限额。
- 头号风险：Free 10ms CPU（JWT + SigV4 + AES 组合），官方口径鉴权负载 10–20ms；缓解：算法白名单最小化、复用 JWKS/客户端实例、凭据按次解密不跨请求缓存；阶段 8 实测，确认为瓶颈时将 Workers Paid 作为部署选项而非架构假设。
- D1 索引设计降低 rows read（slug、resource_id、expires_at）。
