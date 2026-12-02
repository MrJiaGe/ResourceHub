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
| CSRF | Cookie 使用 SameSite；状态变更接口校验来源/令牌 |
| XSS | React 默认转义；不使用 dangerouslySetInnerHTML 渲染用户内容；严格 CSP（`default-src 'self'`，HTML 路径经 _headers 下发；`style-src 'unsafe-inline'` 为玻璃风主题的已知取舍）；全局安全响应头（nosniff / Referrer-Policy / X-Frame-Options: DENY） |
| SSRF（S3 Endpoint 配置） | endpoint 强制 https（URL 解析校验）；端点由管理员配置而非用户输入；连接测试与后续请求一律 `redirect: "manual"`（3xx 直接判失败，不跟随）；真实环境的网络隔离能力以官方文档核实结果为准（TECH-VERIFICATION 第 6 项） |
| SQL 注入 | D1 参数化查询，禁止字符串拼接 SQL |
| JWT 签名算法混淆 | 仅接受 OIDC_ALLOWED_ALGORITHMS 白名单（默认 RS256/ES256），拒绝 none 与 HS 混淆 |
| JWT Audience 混淆 | 严格校验 OIDC_AUDIENCE |
| ID Token / Access Token 混用 | 仅接受 Access Token 访问资源 API；ID Token 不用于鉴权 |
| M2M 与用户身份混用 | 区分令牌来源；M2M Token 不自动视为用户身份；按 Subject 与角色声明区分处理 |
| 角色伪造 | 仅解析 OIDC_ROLES_CLAIM 指定的可信路径；缺失/格式错误默认拒绝 |
| 管理 API 越权 | 每个管理接口独立校验 OIDC_ADMIN_ROLES |
| IDOR | 资源操作按权限表校验，不信任对象引用顺序 |
| 路径/对象 Key 解析 | 规范化 Object Key，拒绝 `..`、绝对路径与编码绕过 |
| 缓存绕过鉴权 | 下载流水线固定顺序：鉴权 → 查缓存（engine.ts 步骤保证）；下架/停用后端在缓存查询之前拒绝 |
| 缓存投毒/污染 | 缓存键 = 内部保留主机名（cache.resourcehub.internal，外部不可达）+ backendId + objectVersion + objectKey；键与用户身份解耦；仅缓存自上游 SigV4 获取的完整 200（干净副本，剥离 x-amz-*）；206/304/错误响应不写入 |
| 权限修改/下架后继续放行 | 每次请求实时查 D1 的发布状态与权限（缓存查询在鉴权之后）；对象内容更新依赖 ETag 版本键控产生新缓存键 |
| S3 凭据泄露 | D1 内 AES-256-GCM 加密（purpose=s3-credentials）；主密钥存 Worker Secrets（ENCRYPTION_KEY，与 SESSION_SECRET 隔离）；API/日志/前端不返回 Secret（列表仅标记 hasSecret）；密文格式含版本前缀（v1）；密钥轮换机制待办 |
| S3 地址/预签名 URL 泄露 | 全部下载经 Worker 流式转发；过滤响应头（含 x-amz-*）、Location、S3 XML 错误体；不使用 302 跳转 |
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
