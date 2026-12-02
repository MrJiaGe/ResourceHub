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
- API：jose + createRemoteJWKSet 边缘验签，校验算法白名单/Issuer/Audience/有效期/Subject/角色声明/nbf；不透明令牌不支持（不透明则拒绝，Fail closed）。
- Logto 约束（D5/D6）：授权请求携带 API Resource 才得到 JWT；角色经 getCustomJwtClaims 注入 Access Token。
- 用户唯一身份：issuer + subject（idp_sub_pair）。
- **管理员判定**：与普通角色同一机制——从已验证令牌的角色声明（OIDC_ROLES_CLAIM）解析出的角色，与部署环境变量 `OIDC_ADMIN_ROLES`（逗号分隔，可配置多个）取交集即视为管理员；不存在独立的 admin 声明或硬编码角色名。`AuthUser.isAdmin` 为服务端派生字段，不来自令牌直接读取。

## 下载流水线（对应需求第 14 节，顺序不可变）

```
请求 /d/{slug}（GET/HEAD）
 1. D1 查资源记录（slug 索引）        → 不存在/未发布 → 404（不区分语义）
 2. 检查后端 enabled                  → 停用 → 503
 3. 鉴权（如受限资源）：会话 或 Bearer → 失败/无角色行匹配 → 401/403；浏览器未登录 → 302 登录
 4. 权限：公开（无权限行）或角色匹配    → 任意匹配策略（已确认）；管理员自动放行（已确认）
 5. 内部缓存查询（Cache API，键与用户身份解耦）
    ├─ 全量请求：cache.match → 命中 200/304 直接返回
    └─ Range 请求：带 Range 头 match → 命中 206（Cache API 原生转换）
 6. 未命中：aws4fetch SigV4 请求头签名 GET/HEAD 对象（redirect: manual；Range/If-* 头参与签名透传）
 7. response.body tee：一份直通客户端（流式，不整读入内存），一份写缓存
 8. 完整 200 且 ≤512MB（Content-Length 判断）→ cache.put（干净副本 + 存储级 TTL）；
    206/416/304 不写缓存；>512MB 或无 Content-Length 直通
```

- **缓存键**：`https://cache.resourcehub.internal/v1/{backendId}/{objectVersion|nover}/{encodeURIComponent(objectKey)}`——内部保留主机名外部不可达；键与用户身份/令牌完全解耦，不同合法用户共享同一份缓存；对象内容更新依赖 ETag 版本键控自然淘汰（不做主动全局失效）。
- **客户端 Cache-Control**：受限资源恒定 `private, no-store`（需求 14.2）；公开资源按 `cache_policy`（public → `public, max-age=300`；no-store → 禁缓存）。内部缓存头与客户端头分离（wrapHeaders 重写）。
- **降级规则**：缓存读写失败降级直通（权限已检查为前提）；鉴权/权限失败永不降级。
- HEAD 请求仅回元数据头（SigV4 HEAD + 白名单头）。
- Cache API 约束依据：TECH-VERIFICATION 第 8 项（put 拒绝 206、单对象 512MB、per-PoP、workers.dev 域名行为未承诺）。

## 缓存设计

- 缓存键：自定义内部 URL（含后端标识 + 对象键哈希 + 对象版本 + 策略版本），外部用户无法构造有效内部键命中他人资源。
- 约束（TECH-VERIFICATION 第 8 项）：只缓存完整 200；Range 由 match(request) 返回 206；≥512MB 走直通；响应链路禁止 Set-Cookie；失效依赖对象版本变化而非全局清除；per-PoP 存储。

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
