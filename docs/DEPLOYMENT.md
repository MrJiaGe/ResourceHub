# 部署说明

状态：初稿（阶段 0）。生产部署前需核实配额与流程是否变化。

## 前置条件（硬性要求）

1. **自定义域名**仍是本项目的生产前置条件，路由 Fail mode 设为 fail closed。Workers Cache 由 Worker 入口配置管理。
2. Cloudflare 账号（免费套餐即可）；Node.js 与 npm 本地环境。
3. 禁止在源码与示例文件中包含真实密钥。

## 首次部署步骤

```bash
npm install
npm run build          # 类型检查 + 前端构建
npx wrangler d1 create resourcehub
# 将返回的 database_id 填入 wrangler.jsonc（本地开发可跳过此步）

npx wrangler secret put ENCRYPTION_KEY   # 生成独立随机密钥（如 openssl rand -base64 32）
npx wrangler secret put SESSION_SECRET   # 如架构需要
npx wrangler secret put OIDC_CLIENT_SECRET # 仅机密客户端架构需要

# 生产迁移（必须手动执行，不随部署自动进行，见 DECISIONS.md D8）
npx wrangler d1 migrations apply resourcehub --remote

npx wrangler deploy
# 然后在 Cloudflare 控制台绑定自定义域名，并将路由 Fail mode 设为 fail closed
```

## 本地开发

```bash
npm install
npx wrangler d1 migrations apply resourcehub --local   # 本地 D1
cp .dev.vars.example .dev.vars                          # 填入本地敏感配置
npm run dev        # 构建并启动 wrangler dev（http://localhost:8787）
npm run test       # Vitest（workerd 内执行）
npm run typecheck
```

本地 D1 与生产完全隔离（--local）；.dev.vars 不入库。

## Workers Builds 自动部署

- 在 Cloudflare 控制台连接 GitHub 仓库，Worker 名必须与 wrangler.jsonc `name`（resourcehub）一致，否则构建失败。
- 免费额度：3,000 构建分钟/月、并发 1、单次构建 20 分钟上限。
- 生产分支 main 自动部署；dev 分支生成预览 URL。
- **自动部署不执行生产 D1 迁移**（D8）；发布涉及表结构变更时，部署者手动执行 `wrangler d1 migrations apply resourcehub --remote`。
- 预览/开发分支环境不得连接生产数据库与生产密钥：生产 Secrets 仅绑定生产环境；D1 生产 ID 仅在部署者完成首次部署配置后生效。

## OIDC 提供商配置（以 Logto 为例）

1. 创建 API Resource（resource indicator），其标识即 OIDC_AUDIENCE；不注册则签发不透明令牌，平台将拒绝（Fail closed）。
2. 默认使用 Access Token 中的角色声明，例如用 `getCustomJwtClaims` 注入。若租户使用 Logto API 权限，请在 `OIDC_SCOPES` 中申请所需权限，并用 `OIDC_SCOPE_ROLES` 显式列出映射为同名角色的权限。现有使用 API scope 判定管理员的实例，升级时需在 Worker 配置中提供该白名单。
3. 回调地址：`https://<你的域名>/api/v1/auth/callback`。
4. 签名算法默认 EC/ES384；OIDC_ALLOWED_ALGORITHMS 需包含实际算法。

## 环境变量与 Secrets

清单见 [CONFIGURATION.md](CONFIGURATION.md)。部署前 Worker 启动校验必需配置，缺失时相关功能拒绝服务并输出明确错误。

## 额度与故障行为

- Workers Free 100,000 请求/天，超额返回 Error 1027；建议路由 Fail mode = fail closed。
- D1 Free 500 万 rows read / 10 万 rows written 每天，超额查询直接报错（Fail closed）。
- 多线程下载的每个外部请求均计入 Workers 请求额度。每次调用启用缓存的 `DownloadCache` 额外计一次 Workers 请求，包括缓存命中。命中可省去内部入口的 Worker CPU。
- 下载回源排查可在生产 Wrangler 配置的 `vars` 或 Cloudflare Worker 环境变量中设置文本 `DEBUG_MODE=TRUE`。复现问题后，在 Observability 的日志中查找 `s3_download_error`，也可用 `wrangler tail resourcehub --format json` 实时查看。按日志的入口信息区分直连 S3 与 `DownloadCache` 回源。排查完成后可设为 `FALSE` 或移除变量。

## 下载分层缓存

生产 Wrangler 配置仅启用 `exports.DownloadCache.cache.enabled`（设为 `true`，该导出声明 `type: "worker"`）。`DownloadCache` 由默认入口通过 `ctx.exports` 调用，默认入口保持缓存关闭。沿用现有域名和路由，无需增加 Cache Rules 或执行 D1 迁移。[Cloudflare Workers Cache 配置](https://developers.cloudflare.com/workers/cache/configuration/)

生产双机房验证待提供证据。用同一资源版本先在一处预热，再从另一处请求，保存两处的 `CF-Ray`、`X-ResourceHub-Cache` 及可核对的回源记录。`HIT` 表示平台命中，边缘和上层使用同一值。验收还需核对冷缓存 Range、授权拒绝、下架或停用后端后的访问结果，以及对外 `private, no-store` 和 S3 信息过滤。[Cloudflare Workers Cache 分层与计费](https://developers.cloudflare.com/workers/cache/)

## 现有实例升级到资源完整性迁移

1. 在测试库演练迁移 `0004_resource_integrity.sql`，核对角色为空的资源是否确实公开，并检查资源指向的后端存在。生产升级前备份 D1。
2. 在维护窗口内按部署流程应用 D1 迁移并发布匹配的 Worker。旧版 Worker 与迁移后的资源结构不兼容，回滚旧版代码时同时恢复迁移前数据库。
3. 核对 `/api/*` 和 `/d/*` 都优先进入 Worker。通过浏览器详情页点击下载，再用 Bearer 走「取得地址 → 下载」流程，最后检查改权、同 Key 更新、HEAD 和 Range。
4. 对旧版已在客户端产生的公开缓存，旧响应可能延续到原有过期时间。新版输出禁止下游缓存。

## 现有实例升级到跨 appid 访问控制

1. 备份 D1，列出仍由其他应用下载的受限资源及其 `client_id`。存量资源应用 `0005_cross_app_access.sql` 后默认仅允许平台自身应用。此前成功的跨应用请求将在此版本中返回 403，直到相应资源配置允许的 appid。
2. 在维护窗口先应用尚未执行的 D1 迁移，再部署新版 Worker。`0005` 只新增字段，已运行 `0004` 的实例可在原 Worker 仍运行时先应用 `0005`。使用 API scope 授予管理员权限的实例，发布时同步配置 `OIDC_SCOPE_ROLES`，确保管理员能编辑受限资源。
3. 逐个编辑受影响的资源，开启跨 appid 放行并保存清单中的 appid。用对应应用的用户令牌复验详情、取链接和下载，再核对平台自身应用仍可正常下载。
