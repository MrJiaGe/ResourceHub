# ResourceHub

基于 Cloudflare Workers、标准 OIDC 身份认证和 S3 兼容对象存储的开源资源下载与分发平台。

主要场景：应用程序安装包发布、软件更新包分发、公共/私有资源下载、基于身份角色的文件访问控制、应用程序通过 API 自动获取下载地址。

## 核心特性（规划中）

- 通用 OIDC 登录（不绑定特定身份提供商），JWT 边缘验证
- 可配置角色解析与管理员权限
- 多 S3 兼容存储后端动态绑定，凭据加密存储
- 永久资源页面与永久下载链接
- S3 安全流式代理：不向用户暴露真实 S3 地址与凭据
- CDN 缓存、HTTP Range 支持、断点续传
- 程序化下载 API
- 基于 Cloudflare 免费套餐，用完即停（Fail closed）

## 状态

项目处于初始化阶段，尚未发布。当前进度见 [docs/STATUS.md](docs/STATUS.md)，开发路线见 [docs/ROADMAP.md](docs/ROADMAP.md)。

## 文档

| 文档 | 说明 |
|---|---|
| [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) | 已确认需求 |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | 架构设计 |
| [docs/SECURITY.md](docs/SECURITY.md) | 安全边界及威胁分析 |
| [docs/DATABASE.md](docs/DATABASE.md) | 数据库结构 |
| [docs/API.md](docs/API.md) | API 接口规范 |
| [docs/CONFIGURATION.md](docs/CONFIGURATION.md) | 环境变量及 Secrets |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | 部署说明 |
| [docs/ROADMAP.md](docs/ROADMAP.md) | 开发路线图 |
| [docs/DECISIONS.md](docs/DECISIONS.md) | 重要技术决策及理由 |
| [docs/STATUS.md](docs/STATUS.md) | 当前进度 |

## 许可证

[Apache-2.0](LICENSE)
