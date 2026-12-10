# 安全边界与威胁分析

状态：初稿（阶段 0 建立框架，随开发迭代补充具体实现细节）。

## 安全原则

1. Fail closed：鉴权异常、D1 故障、JWT 验证失败、权限读取失败时一律拒绝，不降级为放行。
2. 服务端强制校验：所有敏感操作（管理、发布、权限、下载鉴权）由服务端确认；前端隐藏仅是 UX。
3. 不信任客户端提交的角色、邮箱、用户 ID；角色只来自验证后的可信令牌。
4. 复用成熟密码学库（Web Crypto API、jose、aws4fetch），不自造算法。

## 威胁模型与对策

| 威胁 | 对策 |
|---|---|
| OIDC 登录劫持 | Authorization Code + PKCE；state/nonce 经 AES-256-GCM 加密 Cookie 绑定（有效期 10 分钟）；严格校验 Discovery Issuer 与配置一致；回调 redirect_uri 白名单；returnTo 仅接受本站相对路径（防开放重定向） |
| CSRF | 会话 Cookie 使用 SameSite；Cookie 鉴权的管理写请求和退出校验精确 Origin，有 JSON 请求体的管理入口要求 application/json |
| XSS | React 默认转义；不使用 dangerouslySetInnerHTML 渲染用户内容；严格 CSP（`default-src 'self'`，HTML 路径经 _headers 下发；`style-src 'unsafe-inline'` 为玻璃风主题的已知取舍）；全局安全响应头（nosniff / Referrer-Policy / X-Frame-Options: DENY） |
| SSRF（S3 Endpoint 配置） | 仅 HTTPS，拒绝 IP 字面量、局域网名称及 URL 用户信息。可通过 S3_ALLOWED_HOSTS 将基础 Endpoint 限于可信存储域名，每次回源校验并拒绝重定向。URL 校验无法限制 DNS 最终解析地址 |
| SQL 注入 | D1 参数化查询，禁止字符串拼接 SQL |
| JWT 签名算法混淆 | 仅接受 OIDC_ALLOWED_ALGORITHMS 白名单（默认 RS256/ES256），拒绝 none 与 HS 混淆 |
| JWT Audience 混淆 | RH 管理与会话使用 `OIDC_AUDIENCE`。下载可按资源显式绑定独立应用 API Audience，应用令牌只可匹配一个独立 Audience，同时校验同一 Issuer、指定 `client_id` 和确切 scope |
| ID Token / Access Token 混用 | API 强制 RFC 9068 Access Token 类型、独立 Audience、exp、sub、client_id；登录回调校验用户主体和客户端一致 |
| M2M 与用户身份混用 | 依赖可信 IdP 的 RFC 9068 主体约定或签发的凭据类型声明。机器身份无用户角色和管理权限，内部授权只允许访问公开资源 |
| 角色伪造 | 从已验证令牌解析 OIDC_ROLES_CLAIM 路径。仅在路径缺失且显式配置 OIDC_SCOPE_ROLES 时，使用已授予且命中白名单的 API scope |
| 管理 API 越权 | 每个管理接口独立校验 RH Audience 和 `OIDC_ADMIN_ROLES`。应用 API 下载规则不产生 RH 身份或管理角色 |
| IDOR | 资源操作按权限表校验，不信任对象引用顺序 |
| 路径/对象 Key 解析 | 规范化 Object Key，拒绝 `..`、绝对路径与编码绕过 |
| 缓存绕过鉴权 | `/d/{slug}` 每次检查发布状态、身份、权限和后端启用状态，通过后才可调用同 Worker 的 `DownloadCache`。只为该内部入口启用 Workers Cache。默认入口始终执行校验，读取或校验异常时拒绝 |
| 缓存投毒/污染 | 内部调用依据服务端已授权数据构造，按资源 ID、资源修订号、发布 ETag 和后端修订号隔离。未命中时重新校验快照及发布 ETag。仅完整且符合 `Cache-Control` 条件的 `200` 可缓存，过滤上游标识头和 `Set-Cookie` |
| 权限修改/下架后继续放行 | 发布状态、授权模式、角色和对象来自 D1 同一记录。权限及元数据原子更新，受限无角色时拒绝。对外下载发送 `Cache-Control: private, no-store` |
| S3 凭据泄露 | D1 内 AES-256-GCM 加密（purpose=s3-credentials）；主密钥存 Worker Secrets（ENCRYPTION_KEY，与 SESSION_SECRET 隔离）；API/日志/前端不返回 Secret（列表仅标记 hasSecret）；密文格式含版本前缀（v1）；密钥轮换机制待办 |
| S3 地址/预签名 URL 泄露 | 全部下载经 Worker 流式转发。禁止向用户透传 Endpoint、Bucket、Object Key、凭据和预签名 URL。对外响应使用白名单，过滤 `x-amz-*`、Location、S3 XML 错误体及内部 `CF-Cache-Status` |
| 开放重定向 | 登录回跳地址白名单校验（仅本站路径） |
| Token 重放/泄露 | JWT 有效期控制；禁止 Token 进 URL；nbf 校验 |
| 临时 Ticket 泄露 | MVP 不实施；若未来实施需绑定资源/版本/有效期/使用策略并经用户确认 |
| 恶意请求耗尽免费额度 | 下载路径最少 D1 查询 + 索引；不为每次下载写日志；错误响应轻量 |
| 不安全生产配置 | 启动时配置校验；禁止默认密钥；本地/生产环境隔离；.dev.vars 不入库 |
| 依赖供应链 | 锁定依赖版本；发布前复核许可证与已知漏洞 |

## 已知限制（如实声明）

1. 离线 JWT 验证：用户角色被撤销后，已签发且未过期的 JWT 在有效期内仍可能被接受。浏览器会话场景下角色从会话内的 Access Token 实时解析并随刷新更新，风险窗口受 IDP 令牌有效期约束。
2. 已开始的下载无法即时中断；权限修改与下架对后续请求生效。
3. 简单 URL 字符串检查不能完整防御 SSRF；Workers 环境下的网络隔离能力以官方文档核实结果为准。
4. 免费额度耗尽时由 Cloudflare 平台拒绝请求；Worker 仍可执行时返回 503。
5. 登录 CSRF 残余风险：攻击者可诱导受害者用攻击者的 IDP 账号完成登录（login CSRF）。缓解依赖 state/nonce 随机性与加密状态 Cookie；如需进一步防护，可在登录成功页展示账号确认信息。
6. 登录状态加密 Cookie 的安全性依赖 SESSION_SECRET 的强度与保密；密钥泄露等同于会话劫持风险，需通过 Worker Secrets 管理。
