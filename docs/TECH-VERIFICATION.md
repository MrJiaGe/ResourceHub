# 技术核实记录

核实日期：2026-12-02。状态分类遵循 AGENTS.md：官方文档已确认 / 源码已确认 / 实际测试已确认 / 理论可行待验证 / 暂无法确认 / 不支持。免费额度数值以官方文档当日版本为准，使用前需复核。

| # | 核实项 | 结论 | 来源 | 状态 |
|---|---|---|---|---|
| 1 | Workers Free 请求额度与超额行为 | 100,000 请求/天（UTC 重置）；超额返回 Error 1027；路由可配 Fail mode（fail open/close），官方建议安全关键 Worker 用 fail closed；静态资产请求免费不计额度；可设 Spending limit | [Workers Limits](https://developers.cloudflare.com/workers/platform/limits/) | 官方文档已确认 |
| 2 | CPU 时间限制 | Free 10 ms/请求（等待 IO 不计入）；官方口径鉴权/SSR 类负载通常 10–20 ms；偶发超限有弹性，持续超限返回 1102 | [Workers Limits](https://developers.cloudflare.com/workers/platform/limits/) | 限额已确认；**本项目完整下载链路 CPU 实测未完成**（阶段 8），属头号架构风险 |
| 3 | jose 兼容性与 JWKS | 官方支持 Cloudflare Workers（Universal ESM 零依赖）；createRemoteJWKSet 内置缓存与 kid 未命中重取；jwtVerify 支持签名/Issuer/Audience/有效期 | [jose](https://github.com/panva/jose)、[Logto 验证指南](https://docs.logto.io/zh-CN/authorization/validate-access-tokens) | 官方文档已确认；真实租户 JWKS 轮换待阶段 8 实测 |
| 4 | Web Crypto API | Workers 完整实现；AES-GCM（encrypt/decrypt/generateKey/importKey/exportKey）、RSASSA-PKCS1 v1.5、ECDSA P-256/384/521、SHA-256 均支持；有 DigestStream、timingSafeEqual 扩展 | [Workers Web Crypto](https://developers.cloudflare.com/workers/runtime-apis/web-crypto/) | 官方文档已确认 |
| 5 | aws4fetch 兼容性 | 官方定位面向 fetch + SubtleCrypto 环境，明确含 Cloudflare Workers；支持 Header 签名与 signQuery；service/region 自动解析 | [aws4fetch](https://github.com/mhart/aws4fetch) | 官方文档已确认；对第三方 S3 后端互操作待阶段 5 实测 |
| 6 | 出站 fetch 与子请求限额 | Free 50 次 subrequest/请求（Paid 10,000）；重定向每一跳计入限额；并发连接 6；出站无域名白名单隔离 | [Workers Limits](https://developers.cloudflare.com/workers/platform/limits/) | 官方文档已确认；SSRF 防护须靠协议限制 + 管理员配置 + redirect manual |
| 7 | 流式响应 | ReadableStream 可直接作 Response body；官方明确可在 128MB 内存内处理多 GB 载荷；HTTP 触发 Worker 无墙钟硬限制；缓冲整个响应体是内存超限主因 | [Workers Streams](https://developers.cloudflare.com/workers/runtime-apis/streams/)、[Workers Limits](https://developers.cloudflare.com/workers/platform/limits/) | 官方文档已确认；端到端大文件实测待阶段 5 |
| 8 | Cache API | 单对象上限 512MB；put/match/delete Free 50 次/请求；**cache.put 拒绝 206**（也拒绝非 GET 与 Vary:\*）；match 支持 Range→206 与条件请求→304；缓存 per-PoP 不跨数据中心复制；不兼容 Tiered Cache；含 Set-Cookie 永不缓存；全局失效需 Purge Everything/Cache-Tag | [Cache Runtime API](https://developers.cloudflare.com/workers/runtime-apis/cache/)、[How the Cache Works](https://developers.cloudflare.com/workers/reference/how-the-cache-works/) | 官方文档已确认；**workers.dev 下 Cache API 是否生效未明确**（需实测），生产必须绑定自定义域名 |
| 9 | D1 免费额度与超额行为 | 500 万 rows read/天、10 万 rows written/天、5GB 总存储、10 库（单库 500MB）；超额查询直接报错拒绝（天然 Fail closed）；rows read 按扫描行计，索引可降低 rows read（写入 +1 row/索引列）；meta 返回 rows_read/rows_written | [D1 Pricing](https://developers.cloudflare.com/d1/platform/pricing/)、[D1 Limits](https://developers.cloudflare.com/d1/platform/limits/) | 官方文档已确认 |
| 10 | D1 调用限额 | Free 50 查询/调用（batch 计 1）；并发连接 6；单查询最长 30s；结果最大 50MB | [D1 Limits](https://developers.cloudflare.com/d1/platform/limits/) | 官方文档已确认 |
| 11 | Logto OIDC | Discovery 端点齐全且不允许自定义 JWKS URI/Issuer；Authorization Code + PKCE（S256）官方支持；**Access Token 仅在授权请求携带 API Resource 时才是 JWT**，否则为不透明令牌 | [Logto 验证指南](https://docs.logto.io/zh-CN/authorization/validate-access-tokens)、[Third-party Applications](https://docs.logto.io/integrate-logto/third-party-applications) | 官方文档已确认；真实租户全流程待阶段 2 实测 |
| 12 | Logto 角色与签名算法 | roles（string[]）默认在 ID Token；Access Token 需 getCustomJwtClaims 注入角色；默认签名算法 EC/ES384（可轮换为 RSA）；校验要点含 scope、organization_id | [Logto Signing Keys](https://developers.logto.io/developers/signing-keys)、[Custom Token Claims](https://docs.logto.io/developers/custom-token-claims) | 官方文档已确认；实际租户 alg 以阶段 2 实测为准 |
| 13 | openid-client 兼容性 | v6.x 为 Universal ESM，官方明确列出 Cloudflare Workers 为支持运行时（依赖 WebCrypto + Fetch） | [openid-client](https://github.com/panva/openid-client) | 官方文档已确认（README）；阶段 2 实测 |
| 14 | Workers Builds | Free 3,000 构建分钟/月、并发 1、单次 20 分钟上限；支持 GitHub/GitLab、生产分支 + 预览分支；Worker 名与 wrangler name 不一致会构建失败 | [Workers Builds](https://developers.cloudflare.com/workers/ci-cd/builds/)、[Limits & Pricing](https://developers.cloudflare.com/workers/ci-cd/builds/limits-and-pricing/) | 官方文档已确认 |

## 待真实环境实测项（不属于文档核实范畴）

1. Free 套餐 10ms CPU 下完整下载链路（JWT + SigV4 + AES + D1）实测（阶段 8）。
2. 真实 S3 后端流式/Range/断点续传端到端（阶段 5）。
3. 真实 Logto 租户令牌、Discovery、签名算法（阶段 2）。
4. workers.dev 域名下 Cache API 行为（阶段 5/8）。
