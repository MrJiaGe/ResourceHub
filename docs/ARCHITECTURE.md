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
 5. cache.match（键见下）             → 【阶段 5 实现】
 6. 未命中：aws4fetch SigV4 请求头签名 GET 对象（redirect: manual）
 7. response.body 直接透传为 Response body（流式，不整读入内存）
 8. 过滤响应头（保留 Content-Type/Length/ETag/Last-Modified，剥离 x-amz-* 等）；附 Content-Disposition
```

- 阶段 4 现状：步骤 5（缓存）未实现，响应统一 `Cache-Control: private, no-store` 防止中间层缓存绕过鉴权；Range/206/416 由阶段 5 引入。
- 鉴权/权限读取失败一律拒绝，不降级（Fail closed）。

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
