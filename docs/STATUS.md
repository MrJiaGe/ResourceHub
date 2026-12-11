# 项目状态

## 下载缓存回源 CPU 修复（2026-12-12）

- 生产 Trace 中，A011 一次完整下载和三次断点续传都对应 `DownloadCache` 的 `exceededCpu`。内部入口现在直接复用 S3 响应流，消除了按文件块执行的 JavaScript 转发。
- 本地经 `/d/` 和内部绑定下载 165.5 MiB 的模拟 S3 文件，各测三次，修复前后的 workerd 进程 CPU 中位数分别约为 3609 ms 和 109 ms。HTTP 测试验证了完整下载、源站中断后的续传、`416`、传输长度和 SHA-256。前后端类型检查、构建和 180 项 workerd 测试通过。
- 待部署后实测 Workers Free 每次调用的 CPU，以及真实分层缓存的冷填充、热命中和 Range。本地测量的是进程 CPU，包含转发及模拟服务开销。

## 下载分层缓存（2026-12-11）

- 合格下载在鉴权后调用同一 Worker 的 `DownloadCache`，由 Cloudflare Workers Cache 提供边缘与上层缓存。内部响应校验发布 ETag，缓存过期后重新验证。
- 前端与 Worker 类型检查、Vite 构建以及 19 个文件中的 176 项 workerd 测试通过。测试覆盖冷缓存回源、传输长度、条件请求及 Range、缓存快照隔离、撤权和下架。
- 提交 `0df8dce` 于 2026-12-11 00:11（北京时间）部署。生产 Worker 版本 `43ff734a-5600-49cb-b139-cd448991a688` 承接 100% 流量，部署 ID `8983e2e2-1c0c-4da0-b4d0-7e67e4785736`。Cloudflare API 确认 `DownloadCache` 入口已启用缓存，现有 `dl.wdtngzs.top/*` Route 生效。
- 生产健康检查与 D1 正常，未发布下载返回 404，受限资源匿名下载跳转登录，管理接口拒绝匿名请求，内部文件入口无公开路由。生产未找到可匿名下载且满足缓存条件的已发布资源，真实 S3 流式下载及跨机房命中待授权联调。

## 下载缓存来源响应头（2026-12-10）

- 永久下载接口新增 `X-ResourceHub-Cache`。`HIT` 表示返回内部缓存内容，`MISS` 表示查询缓存后回源，`BYPASS` 表示跳过缓存查询直接回源。
- 前端与 Worker 类型检查、Vite 构建和 176 项隔离 workerd 测试通过。覆盖完整 GET、HEAD、Range、304、登录跳转及上游同名响应头。
- 提交 `4c1c27e` 于 2026-12-10 23:30（北京时间）部署。Worker `resourcehub` 版本 `5cdd6077-f049-4da6-9668-1348fe9119ca` 承接 100% 流量，部署 ID `364c607f-92b0-4eb8-96e4-b535bbd9f90c`。
- 常规 `wrangler deploy` 在发布新版本后尝试添加同名 Custom Domain，因已有 DNS 记录返回 `100117`。Cloudflare API 确认现有 `dl.wdtngzs.top/*` Worker Route 仍然生效。后续只更新版本时沿用 `wrangler versions upload` 和 `wrangler versions deploy`。
- 生产健康检查与 D1 正常。未发布的探测下载返回 JSON 404，响应没有缓存来源头。生产没有可匿名下载的已发布资源用于验证缓存命中。

## 文件名格式的 Slug（2026-12-10）

- 发布表单、前端详情路由和资源服务共用 Slug 校验规则，支持大写字母、下划线和点，按原大小写匹配。176 项本地测试通过，覆盖示例 Slug 发布、取链接和 GET/HEAD。
- 提交 `0088072` 于 2026-12-10 22:37（北京时间）部署。生产 Worker `resourcehub` 版本 `08a55d17-32d1-466c-8199-ca2c0d9a3b07` 承接 100% 流量，部署 ID `8f98fde5-3331-449e-9b73-3a3d03f7a0f9`。远端 D1 无待应用迁移。
- 线上确认健康检查通过，首页及带 `.opt` 的详情路径加载新脚本，下载和元数据接口对未发布的探测 Slug 返回 JSON 404。生产核验未创建资源。

## 资源发布表单修复（2026-12-10）

- 发布失败时保留草稿并展示服务端错误。存储后端加载完成后，发布表单默认选择首个已启用的后端。应用授权表单的文本输入框统一使用现有样式。

- 前后端类型检查、Vite 构建和 176 项隔离测试通过。本地 Chrome 使用模拟 API 验证了模板保存和复用、两种发布错误后保留草稿，以及修正后重试。
- 提交 `3491fe8` 已于 2026-12-10 21:54（北京时间）部署。生产 Worker `resourcehub` 版本 `ab385105-9a7a-4342-9eda-f2591fa1ea43` 承接 100% 流量，部署 ID `4ea1a3b1-edd6-4f9e-aa33-443a869ac22a`。远端 D1 无待应用迁移，继续使用现有 `dl.wdtngzs.top/*` Route。
- 线上复查确认首页与资源管理页引用新脚本，脚本 SHA-256 与本地构建一致。健康接口返回 200 且 D1 正常，资源、后端和模板管理 API 的匿名请求返回 401。管理员真实发布流程待验证。

## 应用 API 令牌与授权模板（2026-12-10）

- 受限资源可直接验证同一 OIDC Issuer 为指定应用 API 签发的用户 Access Token。取链接与文件传输共同校验应用 Audience、App ID 和 scope。
- 管理页可手动配置或选择模板，资源保存自己的授权配置。D1 迁移 `0006_external_api_access.sql` 新增授权字段和模板表。
- 前端与 Worker 类型检查、Vite 构建、隔离 workerd 回归均通过，共 19 个文件、176 项。联合流程覆盖模板保存、重名、删除，以及应用令牌取链接、GET/HEAD、越权拒绝、下架与修改 scope 后撤权。还验证了旧客户端编辑保留规则及 D1 拒绝把仍绑定应用授权的资源设为公开。
- 生产 D1 已应用迁移 `0006_external_api_access.sql`，远端无待应用迁移。生产 Worker `resourcehub` 版本 `720f7032-33d6-4208-88e9-ad0fc01785e3` 已通过 `wrangler versions deploy` 承接 100% 流量，部署 ID `5763220d-1b88-43ff-a62c-6fd5d61e1ccd`，发布对应代码提交 `d27e503`。
- `dl.wdtngzs.top` 继续通过现有 `dl.wdtngzs.top/*` Worker Route 提供服务，部署时未修改 Route、DNS 或 Custom Domain。线上冒烟已确认首页引用本次构建文件、`/api/v1/health` 返回 `status: ok` 与 `db: ok`、管理模板接口和 `mt-update` 取下载地址匿名请求均返回 401、登录跳转 302 且携带 `resource=https://dl.wdtngzs.top/api`。
- 真实 MT 用户 Token 的授权和 S3 文件下载待联调。

## 跨应用授权审查改进（2026-12-03）

- `OIDC_SCOPE_ROLES` 默认禁用。使用 API scope 判定管理员的部署需显式列出映射。已有角色声明不会回退到 scope。
- 资源创建与全量编辑共用字段映射。跨 appid 白名单在平台自身应用之外追加应用。D1 读取拒绝非规范的 appid 配置，通配仅存储为空数组。
- 前端与 Worker 的 TypeScript 检查及 Vite 构建通过。隔离 workerd 回归 19 个文件、176 项通过。新增覆盖非规范存储值，以及跨 appid 访问详情、取链接、下载和移出白名单后的撤权。模拟 OIDC/S3 联合测试也验证了显式 scope 映射可授予管理员权限。本次改动尚未在真实租户或生产环境复验。

## 阶段 8 审查修复（2026-12-03）

- 资源权限、对象和发布状态改用原子记录。新增 D1 升级迁移、后端引用约束、永久 Slug 注册及发布版本约束。
- Worker 优先处理 `/api/*` 和 `/d/*`。下载统一禁止下游缓存，内部写缓存与客户端流式传输并行。上架和编辑时刷新对象元数据。
- 浏览器换码和刷新显式传递 API Resource，回调在建会话前校验 Access Token。退出通过同源 POST 撤销本地会话。管理写入口校验来源，程序化验签区分用户与机器。
- 实际测试已确认：前端与 Worker TypeScript 检查、Vite 构建通过。隔离 workerd 回归共 19 个文件、152 项通过，包含历史角色迁移、缓存前鉴权、首块流式传输及模拟 OIDC/S3 的发布和受限下载联合流程。
- 本地 Wrangler HTTP 已应用全部 4 个临时 D1 迁移。不存在的 `/d/*` 路径普通 GET、浏览器导航 GET 及 HEAD 均返回 JSON 类型的 404，带 `private, no-store`，HEAD 无响应体。`/f/*` 保持 SPA 回落，`/api/v1/site` 返回 JSON。
- 历史故障见下文。真实 Logto 登录与刷新、真实 S3 下载和断点续传、部署环境大文件及 Workers Free CPU 仍待验证。

更新时间：2026-12-03。本文件为启动报告的持久化载体，随开发持续更新。

## 当前阶段

阶段 0~7 已完成。阶段 8 审查修复已通过隔离回归和本地 Wrangler 路由验证，真实服务联调与部署环境验证待完成。

## 已完成

### 阶段 7（2026-12-02）

- 全局异常兜底：`app.onError` → 统一 500 JSON（server-side 记录堆栈，响应不泄露内部信息）。
- 路由兜底修复：`/api/*` 未匹配一律 404 JSON（原实现回落 HTML，违反需求第 10 节）；非 API 路径维持 SPA 回落。
- 安全响应头：中间件附加 nosniff / Referrer-Policy / X-Frame-Options: DENY（流式响应不可变 headers，采用整体替换实现）；`public/_headers` 为静态资源附加同款头 + HTML CSP（`default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'`——内联样式为玻璃风主题已知取舍，记录于 SECURITY.md）。
- 集成指南 `docs/INTEGRATION.md`：令牌获取（用户/M2M 能力边界如实声明）、download API 调用流程、Bearer 下载与 Range、错误码表、curl 示例。
- README 更新为实际功能状态。
- 决策记录：不做限流（无可靠共享存储；平台额度兜底 + 最少查询设计，见计划决策 3）。
- 测试（累计 139 个全部通过）：新增 404 JSON、安全头、SPA 回落回归 3 例。
- 浏览器冒烟：CSP 上线后首页/详情页渲染正常、无 CSP 违规报错、响应头实测存在（截图验证）。

### 阶段 6（2026-12-02）

- 后端：新增公开接口 `GET /api/v1/site`（站点名/描述/Logo/语言，非敏感字段；测试含敏感键泄露检查）。
- 前端基础设施（不引入 UI 库/路由库/CSS 框架）：
  - `api.ts`：fetch 封装 + ApiError 统一错误解析；登录/登出跳转（return_to 白名单由后端校验）。
  - `router.ts`：手写极简路由（popstate + matchRoute）。
  - `context/`：SiteContext（站点配置）、AuthContext（me 解析，401/503 一律视为未登录，fail closed）。
  - `components/ui.tsx`：GlassCard/Button/Field/Badge/Toast/Confirm/Loading/ErrorState + 集中文案 t（i18n 预留）。
  - `index.css`：CSS 变量设计系统（浅/深主题：跟随系统 + 手动切换 localStorage 记忆；玻璃卡片/按钮/表单/表格/模态/Toast；仅 hover 过渡动画）。
- 页面：
  - `/f/{slug}` 资源详情页：名称/文件名/大小/描述/更新时间/版本/SHA-256 + 权限徽章 + 下载按钮；状态区分（found/forbidden 明确拒绝/not_found 404 语义/加载失败安全提示）。
  - 首页：站点名 + 描述 + 永久链接使用说明（无公开资源目录，决策 #4）。
  - 管理后台 `/admin`：入口卡片（非管理员登录引导）；`/admin/backends` 后端表格 + 新增/编辑（secret 留空保留语义）/测试连接/启停/删除确认；`/admin/resources` 资源表格 + 分页 + 发布/编辑表单（后端下拉/角色逗号分隔/cachePolicy）+ 上下架 + 删除确认（"不删 S3 文件"提示）。
- 测试（累计 137 个全部通过）：新增 formatFileSize/formatDate/角色列表纯函数测试 6、site 接口 1（含敏感键检查）。
- 浏览器冒烟（真实页面验证，代理截图）：首页玻璃卡片/导航/主题切换按钮 ✓；`/f/no-such` 错误卡片 ✓；`/admin` 未登录引导 ✓；无 JS error 级报错 ✓（仅预期的认证未配置 warn）。

### 阶段 5（2026-12-02）

- 缓存模块 `src/server/download/cache.ts`：
  - 内部缓存键 `https://cache.resourcehub.internal/v1/{backendId}/{objectVersion|nover}/{encodeURIComponent(objectKey)}`（保留主机名外部不可达，键与用户身份解耦）。
  - `matchCache`（If-* 条件请求由 Cache API 原生处理 → 304）、`matchCacheRange`（Range → 206 原生转换）、`putCache`（仅完整 200 且 ≤512MB/Content-Length 可判定；干净副本剥 x-amz-*；存储级 TTL=CACHE_TTL 默认 86400s；失败静默降级）。
- 下载引擎 `engine.ts` 重构：全量请求先查缓存 → tee 双流（客户端直通 + 写缓存）；Range 请求缓存转换 206、未命中透传上游（Range 头参与 SigV4 签名）、416 透传且剥离 XML；客户端头白名单重写（含 Content-Range/Accept-Ranges）。
- 客户端缓存头策略：受限资源恒定 `private, no-store`（需求 14.2）；公开资源按 `cache_policy`（public → `public, max-age=300`；no-store/存量 private-no-store → 禁缓存）。`cache_policy` 值域校验接入发布/更新接口。
- `getObject` 支持 extraHeaders（Range/If-* 参与签名）；Env 新增 `CACHE_TTL`。
- 测试（workerd 模拟环境，caches.default 真实读写，累计 127 个全部通过）：缓存模块 6（键构建/put→match/Range→206/TTL/超限跳过）、引擎扩展 9（缓存命中 S3 调用数不变/版本变化新键/Range 上游透传与不缓存/缓存转换 Range/超大文件直通/416 无泄露/条件请求 304/下架后 404/受限 no-store 策略）。

### 阶段 4（2026-12-02）

- S3 模块扩展：`headObject`（元数据采集，etag→object_version）、`getObject`（流式响应）、`buildObjectUrl`/`validateObjectKey`（路径穿越防护、路径段编码）。
- 资源模块 `src/server/resources/`：
  - `validate.ts`：slug 规则（3-64 位小写字母/数字/连字符）、objectKey/displayName/sha256/permissions 校验。
  - `service.ts`：发布（HeadObject 采集元数据，失败中止）、修改（对象变更重新 HeadObject、权限全量替换）、上下架、删除（仅 DB 记录，不动 S3）、分页列表。
  - `access.ts`：权限判定唯一实现点——公开/任意角色 OR/管理员自动放行/受限未登录（三项已确认，见 DECISIONS.md D10）。
  - `public.ts`：公开详情（受限未登录 404 语义；公开资源不受 OIDC 配置影响；不含 backend/object_key）。
- 管理路由 `/api/v1/admin/resources`（列表/发布/修改/上下架/删除，requireAnyAuth + requireAdmin）。
- 公开路由 `GET /api/v1/resources/{slug}`（详情）与 `POST /api/v1/resources/{slug}/download`（程序化下载 API，Bearer）。
- 下载引擎 `src/server/download/engine.ts` + 永久下载路由 `GET|HEAD /d/{slug}`：严格流水线（资源 → 后端 → 鉴权 → 权限 → SigV4 → 流式透传）；响应头白名单（无 x-amz-* 泄露）、Content-Disposition（RFC 5987）、`Cache-Control: private, no-store`（阶段 5 引入缓存前统一禁缓存）。
- 测试（workerd 模拟环境，累计 112 个全部通过）：校验 8、权限判定 6、资源服务 10、下载引擎 7（头过滤/泄露检查/防枚举/停用后端/HEAD/上游失败通用错误/URL 编码）、路由 7（公开详情无身份可访问/受限 503 fail closed/404 语义/管理接口 fail closed）。
- 设计备注（用户确认）：管理员判定使用 roles 机制——已验证令牌角色与 `OIDC_ADMIN_ROLES` 环境变量（逗号分隔）取交集，`isAdmin` 为服务端派生字段；代码核查确认无其他判定路径，机制说明已写入 ARCHITECTURE/CONFIGURATION/DECISIONS。

### 阶段 3（2026-12-02）

- 依赖：aws4fetch 1.0.20（SigV4 签名，阶段 5 下载代理复用）。
- 迁移 `migrations/0003_storage.sql`：s3_backends + resources + resource_permissions（资源表提前建表供引用检查），本地应用成功。
- S3 模块 `src/server/s3/`：
  - `url.ts`：endpoint 强制 https（SSRF 基础防护）；path-style / virtual-hosted 两种寻址 URL 构建；virtual-hosted 强制 bucket DNS 规范。
  - `crypto.ts`：凭据 AES-256-GCM 加解密（purpose=s3-credentials，与 SESSION_SECRET 隔离）；ENCRYPTION_KEY 缺失拒绝。
  - `client.ts`：aws4fetch AwsV4Signer 请求头签名 HeadBucket 连接测试；`redirect: "manual"` 不跟随重定向；失败信息通用化不回显 S3 细节。
  - `service.ts`：CRUD + 引用检查（resources 引用的后端禁止删除）+ 密钥唯一冲突映射；列表永不返回 Secret（仅 hasSecret 标记）。
- 管理路由 `/api/v1/admin/backends`（GET 列表 / POST / GET :id / PUT / POST :id/test / PATCH :id/enabled / DELETE :id），统一 requireAnyAuth + requireAdmin；新增 requireAnyAuth 复合认证（Bearer 优先，否则会话）。
- 测试（workerd 模拟环境，累计 74 个全部通过）：URL 与寻址 10、凭据加密 5、连接测试签名/寻址/重定向/通用错误 6、后端 CRUD/引用保护/管理员中间件/路由 fail-closed 12+。
- 冒烟验证（真实 wrangler dev）：health 200；未配置认证时 `/api/v1/admin/backends` 503（fail closed）。

### 阶段 2（2026-12-02）

- 依赖：openid-client 6.9.1（浏览器 OIDC）、jose 6.2.19（API 验签）。
- 迁移 `migrations/0002_sessions.sql`：sessions 表（本地应用成功）。
- 认证模块 `src/server/auth/`：
  - `config.ts`：配置校验，缺失/非法配置抛 ConfigError → 503 fail closed（禁 none/HS*、Issuer 必须 https）。
  - `crypto.ts`：AES-256-GCM + HKDF 按用途派生密钥（auth-state / session-tokens 隔离）。
  - `roles.ts`：OIDC_ROLES_CLAIM 点号路径解析，支持 `resource_access.*.roles` 通配；缺失/格式错误默认无角色。
  - `oidc.ts`：Discovery（校验 Issuer 一致、缓存复用）、登录 URL（state/nonce/PKCE S256/resource indicator）、回调换码、刷新、End Session。
  - `jwt.ts`：jose createRemoteJWKSet 边缘验签（算法白名单/Issuer/Audience/exp/nbf/sub/kid），区分过期以便刷新。
  - `session.ts`：D1 会话 CRUD，令牌加密存储，过期/损坏即删即拒。
  - `middleware.ts`：requireSession / requireBearer / requireAdmin，异常一律拒绝。
- 路由 `/api/v1/auth/{login,callback,logout,me}`；returnTo 白名单防开放重定向。
- 工程调整：`npm run types`（wrangler types）生成 `worker-configuration.d.ts`（运行时类型），移除 @cloudflare/workers-types 依赖引用。
- 测试（workerd 模拟环境，41 个全部通过）：角色解析 9、JWT 验签 10（含过期/错 Issuer/错 Audience/缺 sub/alg=none/HS 混淆/nbf/未知 kid/ES384）、会话 6、OIDC 流程 9（mock IDP：发现/登录地址/换码/state 或 nonce 不匹配/刷新/登出）、路由 fail-closed 与 returnTo 白名单 7。
- 冒烟验证（真实 wrangler dev）：/api/v1/health 200；未配置 OIDC 时 /api/v1/auth/login 503（fail closed）。

### 阶段 0 / 阶段 1（同前次记录，略）

### 阶段 0 / 阶段 1

- Git 仓库初始化（main + dev 分支，远程 origin 已关联，未推送）；文档体系与技术核实见 git 历史（ae3902a、c19aa4d、fa40216）。
- 项目骨架：Workers + Hono + React + Vite + D1，前后端同仓同 Worker；hono 4.13.23 / react 19.3.1 / vite 8.4.1 / vitest 5.1.2 / wrangler 4.170.0 / @cloudflare/vitest-plugin 1.10.2。
- 阶段 1 验证当时全部通过（build/typecheck/test/迁移/冒烟），现状由阶段 2 测试覆盖。

## 关键技术结论（详见 TECH-VERIFICATION.md）

1. 免费额度 Fail closed 有平台级支持（Workers 超额 Error 1027 + 路由 Fail mode；D1 超额直接报错）。
2. 头号风险：Free 10ms CPU 与鉴权链路负载（官方口径 10–20ms），需阶段 8 实测。
3. Cache API 硬约束：put 拒绝 206、单对象 512MB、per-PoP、Set-Cookie 永不缓存 → 缓存方案按 D3 设计。
4. Logto 约束：必须注册 API Resource 才有 JWT；角色需 getCustomJwtClaims 注入。
5. openid-client v6 官方支持 Workers（推翻原预判）；浏览器 OIDC 用 openid-client，API 验签用 jose。

## 未完成 / 待验证假设

| 项 | 阶段 |
|---|---|
| Free 10ms CPU 下完整下载链路实测 | 阶段 8（需测试部署） |
| Cache API per-PoP 行为与 workers.dev 域名下是否生效（生产须自定义域名） | 阶段 8（需测试部署） |
| 真实 Logto 全流程（登录/管理员判定）与真实 S3 下载/Range/受限访问 | ✅ 已验证（2026-12-03，见"当前真实联调状态"） |
| jose JWKS 轮换 | 阶段 8 安全审计复核 |

## 已知缺陷

1. **已修复且本地复验通过**：浏览器导航曾触发 SPA 回落并截获 Worker 路由。`wrangler.jsonc` 已将 `/api/*` 和 `/d/*` 配置为 Worker 优先。生产部署使用相同配置。
2. **已修复且真实租户复验通过（2026-12-03）**：历史 `TokenVerifyError`（回调 302 后 `/auth/me` 401）根因为换码/刷新未显式传递 API Resource，Logto 对未声明 resource 的换码请求签发不透明令牌。已在回调建会话前校验 Access Token、换码与刷新显式传 `resource` 修复；真实 Logto 浏览器登录闭环复验通过（`/auth/callback` 302 → `/auth/me` 200，subject 正常）。
3. **测试环境隔离（已修复）**：`@cloudflare/vitest-plugin` 会无条件加载根目录 `.dev.vars`，导致真实联调配置泄漏进测试环境，fail closed 用例（`/login` 503、登出本地重定向）失败。已在 `vitest.config.ts` 用测试绑定（优先级最高）固定 `OIDC_ISSUER` 为空，测试结果与 `.dev.vars` 是否存在无关。152 项测试全部通过。

## 当前真实联调状态（2026-12-03，实际测试已确认）

1. **真实 Logto 登录闭环：通过**。登录 → Logto 认证 → 回调建会话 → `/auth/me` 200，subject 正常。
2. **管理员判定：前次联调通过**。部署租户 IDP 采用 Logto RBAC 模型：API Resource 注册权限（`all`）→ 角色包含权限 → 用户分配角色，授权请求显式申请该权限后 Access Token 的 `scope` claim 含权限名。服务端角色解析为 `roles` claim 优先、`scope` claim 兜底（`resolveRoles`），与 `OIDC_ADMIN_ROLES` 交集判定管理员；浏览器实测 `/auth/me` 返回 `isAdmin: true`。标准 Logto 的 API Resource Access Token 不含 `roles` claim（实测确认），Custom JWT/getCustomJwtClaims 为可选替代方案。新版要求用 `OIDC_SCOPE_ROLES` 显式配置该权限，见配置说明。
3. **真实 S3 端到端：通过**。ihep 测试桶（path-style）经管理后台配置（凭据 AES-256-GCM 加密入库），HeadBucket 连接测试 200；10MB 测试对象验证：公开全量下载 200（Content-Length/ETag 与源对象一致）、Range `bytes=0-1023` 返回 206 + 正确 Content-Range、HEAD 200、受限资源未登录 302 跳登录（`return_to` 保留目标）、管理员会话受限下载 200、不存在 slug 返回 404 JSON、详情 API 不泄露后端配置与 objectKey；Range 区间内容与直连 S3 同区间逐字节一致（sha256 相同）。
4. **本地 D1 迁移运维发现**：`wrangler dev` 不自动应用 migration，本地库曾停留在 0003（缺 `resource_slugs` 表与 `revision` 列），发布资源时报 D1_TYPE_ERROR。已用 `wrangler d1 migrations apply resourcehub --local` 补齐 0004。部署生产时须记得执行 `wrangler d1 migrations apply`（DEPLOYMENT.md 已含）。
5. **跨 appid 访问控制（2026-12-03 新增功能，实际测试已确认）**：受限资源可选配置 `allowedClientIds` 三态（null=仅本平台应用 / []=通配 / appid 白名单），与角色校验双重条件，M2M 恒拒（DECISIONS.md D11）。172 项单测通过；本地 dev 实测：白名单/通配 UI 保存与回填、列表展示、本平台应用会话下载 200、未登录 fail closed（302/401）、admin 路由字段提取缺陷（PUT 遗漏 allowedClientIds）已修复。

## 待办：Logto 配置清单（真实联调前置，由用户在 IDP 操作）

1. 创建 Traditional Web 应用（机密客户端）：Redirect URI `http://localhost:8787/api/v1/auth/callback`；Post-logout URI `http://localhost:8787/`。✅ 已完成
2. 创建 API Resource，其标识填入 `OIDC_AUDIENCE`（不注册则签发不透明令牌，平台拒绝）。✅ 已完成
3. RBAC：在 API Resource 下注册管理员权限（本部署为 `all`），将权限加入管理员角色并分配给用户；授权 scope 须包含该权限名（`OIDC_SCOPES`）。✅ 已完成
4. 将 `SITE_URL / OIDC_ISSUER / OIDC_CLIENT_ID / OIDC_CLIENT_SECRET / OIDC_AUDIENCE / OIDC_ADMIN_ROLES / SESSION_SECRET` 填入本地 `.dev.vars`（参照 .dev.vars.example）。✅ 已完成

## 待办：S3 测试桶清单（真实联调前置，由用户提供）

1. 测试桶信息：Endpoint、Region、Bucket、Access Key ID、Secret Access Key（建议仅 HeadBucket/List 读权限）。
2. 寻址模式：path-style 或 virtual-hosted。
3. 信息仅在管理后台（或联调时手工调用管理 API）配置，凭据经 ENCRYPTION_KEY 加密入库，不写入任何文件。

## 需要用户决定的事项

1. **阶段 8 剩余（代码与真实联调已完成）**：安全审计（security review）→ 自动化测试补全 → 测试部署中测量大文件传输与 Workers Free 10ms CPU（需换正式 App Secret）。
2. **13 项未确认需求**剩余 10 项逐项确认或调整（DECISIONS.md 待确认表）。
3. 是否推送远程仓库（当前仅本地提交，推送由用户执行或明确授权）。
4. 最新提交 `54b3362` 的提交信息开头含一个不可见 BOM 字符（工具写入问题，内容正确）；如需修正需 amend 提交历史，由用户决定。
