# ResourceHub

基于 Cloudflare Workers、标准 OIDC 身份认证和 S3 兼容对象存储的开源资源下载与分发平台。

主要场景：应用程序安装包发布、软件更新包分发、公共/私有资源下载、基于身份角色的文件访问控制、应用程序通过 API 自动获取下载地址。

## 核心特性

- 通用 OIDC 登录（不绑定特定身份提供商，首个实测 Logto），JWT 边缘验证
- 可配置角色解析（`OIDC_ROLES_CLAIM`）与管理员判定（`OIDC_ADMIN_ROLES`，与角色取交集）
- 多 S3 兼容存储后端动态绑定，凭据 AES-256-GCM 加密存储
- 永久资源页面 `/f/{slug}` 与永久下载链接 `/d/{slug}`，权限规则实时生效
- S3 安全流式代理：不向用户暴露真实 S3 地址与凭据（无 302 跳转、响应头白名单过滤）
- Cloudflare Cache API 内部共享缓存（身份解耦键控）+ HTTP Range/断点续传/多线程下载
- 程序化下载 API（Bearer Token），见 [集成指南](docs/INTEGRATION.md)
- 玻璃风前端：资源详情页 + 管理后台，浅色/深色主题，简体中文（i18n 预留）
- 基于 Cloudflare 免费套餐，用完即停（Fail closed）

## 快速开始

```bash
npm install
npx wrangler d1 migrations apply resourcehub --local   # 本地 D1
cp .dev.vars.example .dev.vars                         # 填入本地配置（OIDC 等）
npm run dev                                            # http://localhost:8787
```

完整部署（含生产 D1、Secrets、自定义域名、Workers Builds）见 [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md)。程序化客户端接入见 [docs/INTEGRATION.md](docs/INTEGRATION.md)。

## 状态

阶段 0~6 已完成并验证（模拟测试 137+ 例 + 浏览器冒烟）；当前进行阶段 7（API 加固与配置优化）。当前进度见 [docs/STATUS.md](docs/STATUS.md)，开发路线见 [docs/ROADMAP.md](docs/ROADMAP.md)。

## 文档

| 文档 | 说明 |
|---|---|
| [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | 已确认需求 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 架构设计 |
| [docs/SECURITY.md](docs/SECURITY.md) | 安全边界及威胁分析 |
| [docs/TECH-VERIFICATION.md](docs/TECH-VERIFICATION.md) | 技术核实记录（含确认状态） |
| [docs/DATABASE.md](docs/DATABASE.md) | 数据库结构 |
| [docs/API.md](docs/API.md) | API 接口规范 |
| [docs/INTEGRATION.md](docs/INTEGRATION.md) | 程序化客户端集成指南 |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | 环境变量及 Secrets |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | 部署说明 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | 开发路线图 |
| [docs/DECISIONS.md](docs/DECISIONS.md) | 重要技术决策及理由 |
| [docs/STATUS.md](docs/STATUS.md) | 当前进度 |

## 许可证

[Apache-2.0](LICENSE)
