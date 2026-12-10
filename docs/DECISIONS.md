# 重要技术决策

记录格式：决策内容 / 原因 / 是否经用户确认 / 风险 / 适用范围。核实依据见 [TECH-VERIFICATION.md](TECH-VERIFICATION.md)。

## 已定决策

### D1 OIDC 客户端选型：openid-client v6 + jose

- 内容：浏览器 OIDC（Discovery、Authorization Code + PKCE、令牌换取与刷新）使用 openid-client v6；资源 API 的 Bearer JWT 边缘验证使用 jose（createRemoteJWKSet + jwtVerify）。
- 原因：两库均官方支持 Cloudflare Workers；openid-client 避免自行实现 OIDC 协议细节（符合安全红线第 7 条）。原计划预判 openid-client 不兼容 Workers 已被官方 README 证伪。
- 用户确认：未经确认（默认采纳，阶段 2 实测前如有问题回报）。
- 风险：openid-client 的 Workers 兼容仅 README 宣称，未实测；jose 的 JWKS 轮换行为需真实租户验证。
- 范围：阶段 2+ 认证模块。

### D2 会话方案：D1 服务端会话

- 内容：浏览器登录会话存 D1（sessions 表），HttpOnly + Secure + SameSite Cookie 仅携带随机会话 ID；Refresh Token 加密存 D1，不暴露给浏览器 JS。
- 原因：满足"避免 Refresh Token 暴露给浏览器"与登出/会话吊销需求；D1 读取成本低且免费额度充足（500 万 rows read/天）。
- 用户确认：未经确认（架构设计默认采纳，可在阶段 2 前推翻）。
- 风险：会话查询增加每请求 1 次 D1 读；会话表需索引与过期清理。
- 范围：阶段 2。

### D3 下载缓存原方案：缓存完整 200 响应，Range 由 match 转换

- 内容：内部缓存只写完整 200 GET 响应（cache.put 拒绝 206）；客户端 Range 请求通过 cache.match(request, Range 头) 命中后返回 206；超 512MB 或不符合缓存条件的对象走非缓存流式代理。
- 原因：Cache API 官方约束（put 拒绝 206、单对象 512MB、match 原生支持 Range/条件请求）。
- 用户确认：未经确认（技术约束推导，无替代方案）。
- 风险：缓存 per-PoP 不复制，命中率按单数据中心预期；含 Set-Cookie 响应永不缓存（下载链路禁止 Set-Cookie）。
- 范围：阶段 5。当前下载缓存方案见 D13。

### D4 生产部署必须绑定自定义域名

- 内容：生产继续绑定自定义域名，并将路由 Fail mode 设为 fail closed。
- 原因：沿用项目生产路由约束。Workers Cache 采用 Worker 入口配置，见 D13。
- 用户确认：未经确认（部署硬性前置条件，写入 DEPLOYMENT.md）。
- 范围：阶段 9 部署。

### D5 Logto 必须注册 API Resource

- 内容：授权请求必须携带 resource indicator，否则 Logto 签发不透明令牌，无法边缘离线验证；OIDC_AUDIENCE 即该 resource 标识。
- 原因：官方文档确认（TECH-VERIFICATION 第 11 项）；需求文档第 6.5 节要求 JWT 边缘验证。
- 用户确认：未经确认（部署时需在 Logto 控制台创建 API Resource）。
- 范围：阶段 2。

### D6 Access Token 角色来源

- 默认从 `OIDC_ROLES_CLAIM` 指定的 Access Token 声明读取角色。使用 Logto 自定义 JWT 声明时，可用 `getCustomJwtClaims` 注入所需角色。
- 原因：官方文档确认（TECH-VERIFICATION 第 12 项）。
- 用户确认：未经确认。
- 范围：Worker 角色解析与部署配置。
- 使用 Logto API 权限的部署可通过 `OIDC_SCOPE_ROLES` 明确列出同名映射。只有角色声明路径缺失且 scope 已由签发方授予时才应用映射。管理员和资源访问使用同一解析结果。`OIDC_SCOPES` 用于申请权限，和 Worker 的授权映射分别配置。

### D7 签名算法白名单默认值：RS256,ES256,ES384

- 内容：OIDC_ALLOWED_ALGORITHMS 默认值改为含 ES384（Logto 默认 EC/ES384）；实际以 Discovery 宣告 + 部署配置为准。
- 原因：修正原默认值 RS256,ES256 与 Logto 实际行为不匹配的问题。
- 用户确认：未经确认。
- 范围：CONFIGURATION.md。

### D8 生产数据库迁移不自动执行

- 内容：Workers Builds 自动部署仅构建发布代码；生产 D1 migration 由部署者手动执行（wrangler d1 migrations apply --remote），避免未经授权的结构变更直达生产。
- 原因：需求文档第 20 节"未经明确授权禁止执行生产数据库迁移"。
- 用户确认：未经确认。
- 范围：阶段 9 DEPLOYMENT.md。

### D9 多线程下载按并发请求计额度

- 内容：每个并发 Range 都计一次外部 Workers 请求。经 `DownloadCache` 时另计一次内部 Workers 请求，含缓存命中。Workers Cache 可使用合格 Range 请求触发的完整 `200` 响应填充缓存。
- 用户确认：未经确认。
- 范围：部署文档与对外说明。

### D10 三项待确认需求获用户批准（2026-12-02）

- 内容：#8 受限资源元数据未登录不可见（详情接口 404 语义）；#9 管理员自动拥有所有资源下载权限；#11 多角色任意匹配（OR）。
- 机制备注（用户明确要求记录）：**管理员判定同样使用 roles**——已验证令牌角色（按 D6 解析）与 Worker 环境变量 `OIDC_ADMIN_ROLES`（逗号分隔，部署者可配置角色名）取交集即管理员；实现位于 `src/server/auth/roles.ts` 的 `isAdmin()`，`AuthUser.isAdmin` 为派生字段。不得引入独立 admin 声明、硬编码角色名或前端判定。
- 用户确认：**已确认**（阶段 4 计划审批时逐项确认；机制备注为用户后续补充要求）。
- 风险：#8 会损失"引导登录"的详情页 UX（未登录用户看到资源不存在）；#9 管理员权限过大（集中于 access.ts 单点，未来可加开关）。
- 范围：阶段 4+ 资源详情与下载。

### D11 资源发布跨 appid 访问控制（2026-12-03）

- 内容：受限资源新增可选 `allowedClientIds` 配置（三态：`null` 未勾选 = 仅平台自身应用 `OIDC_CLIENT_ID` 的用户令牌可访问；`[]` 通配 = 本身份服务签发的任何应用用户令牌；非空数组 = 在平台自身应用的基础上追加 appid 白名单）。与角色校验**双重条件**（均需满足）；M2M 机器令牌（client_credentials）一律拒绝；公开资源禁止配置（应用层校验）。UI 层 `*` 通配符存储时规范化为 `[]`。
- 原因：平台定位为 App 更新包权限分发，需要按签发应用（appid）划分可获取更新包的程序化客户端；用户明确选择双重校验与仅用户令牌。
- 用户确认：**已确认**（三态语义、双重校验、M2M 拒绝、未勾选仅本 app 均逐项确认）。
- 范围：migration 0005、access.ts `clientAllowed`/`resolveAccess`、AuthUser.clientId、validate/service 序列化、管理后台表单、INTEGRATION.md。
- 状态：实际测试已确认（172 项单测通过 + 本地 dev 浏览器实测）。

### D12 复用原生应用 API Access Token（2026-12-10）

- RH 的下载接口可作为指定应用 API 的下载入口。每条受限资源最多绑定一条 `{ audience, clientId, scope }`，其他资源的授权配置相互独立。
- 沿用部署配置的可信 Issuer 和 JWKS。应用 Access Token 须为用户主体，且单一 `aud`、`client_id` 和已授予 scope 精确匹配。取链接、GET 和 HEAD 共用授权，管理与 RH 浏览器会话沿用 RH Audience。正式接入前应由应用方确认共享这项 API 权限的资源范围，令牌有效期内可在两个服务使用。
- 管理后台支持从模板带入应用 API 授权，也支持手动填写。模板独立存储，选择模板会复制字段，已发布资源持有各自的权限快照。
- 用户确认于本轮。新增 D1 migration `0006_external_api_access.sql`。

### D13 下载文件采用 Workers Cache 分层缓存

- 用户已确认。默认入口逐次检查发布状态、身份、权限及后端状态，仅在通过后以 `ctx.exports` 调用同一 Worker 的命名入口 `DownloadCache`。Wrangler 仅为该入口启用 `exports.DownloadCache.cache.enabled`。
- 内部缓存按资源 ID、资源修订号、发布 ETag 和后端修订号隔离。未命中时校验快照及发布 ETag，再流式回源。仅符合 `Cache-Control` 条件的完整 `200` 可入缓存。合格 Range 交给平台处理，冷缓存可能读取完整文件，内部入口收到 Range 时可直通回源。HEAD、禁用缓存的资源、已知超限对象及 Range 与普通条件头并存时走直连。
- 下游使用 `private, no-store` 并过滤 S3 信息。文件响应按内部 `CF-Cache-Status` 的 `HIT` 标记边缘或上层命中，其余经内部入口的路径标记 `MISS`，直连标记 `BYPASS`。认证失败和下载错误响应省略该标签。
- 沿用现有下载 API 和域名路由，无需新增域名规则或数据库迁移。内部调用额外计 Workers 请求，生产双机房验证待提供证据。[Cloudflare Workers Cache](https://developers.cloudflare.com/workers/cache/)

## 待用户确认事项（需求文档第 21 节 13 项 + 推荐）

以下均**未经确认，不视为必须实现**；推荐方案仅为建议：

| # | 事项 | 推荐 | 理由 |
|---|---|---|---|
| 1 | 网页上传文件至 S3 | MVP 排除，仅发布已存在 S3 对象 | 降低复杂度与凭据权限面（无需写权限） |
| 2 | 应用/版本独立数据模型 | MVP 不做，资源表预留 version 字段 | 避免过度设计；可后补 |
| 3 | latest 链接与自动更新清单 API | MVP 排除 | 属第 2 项衍生功能 |
| 4 | 公开资源目录 | MVP 不做，仅按链接访问 | 与"不是网盘"定位一致 |
| 5 | 临时下载 Ticket | MVP 排除，配置预留 DOWNLOAD_SIGNING_KEY | 需求文档明确未定 |
| 6 | 下载统计/日志 | MVP 不做同步写库日志 | 省额度；可后续加采样统计 |
| 7 | 审计日志范围 | 仅管理操作最小集（发布/权限/删除/后端变更） | 满足追责需要，量可控 |
| 8 | ~~受限资源元数据未登录可见性~~ | 已确认：默认不可见（见 D10） | 用户已确认 |
| 9 | ~~管理员自动拥有下载权限~~ | 已确认：是（见 D10） | 用户已确认 |
| 10 | 定时发布/下架 | MVP 排除 | 需定时触发能力，违背轻量原则 |
| 11 | ~~多角色匹配策略~~ | 已确认：任意匹配 OR（见 D10） | 用户已确认 |
| 12 | 后台浏览 S3 对象列表 | MVP 排除 | 依赖 ListObjects 权限，扩大凭据面 |
| 13 | 完整对象版本管理 | MVP 排除，仅记录 ETag/版本标识字段 | 缓存键已含版本，可满足失效需求 |
