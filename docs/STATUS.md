# 项目状态

更新时间：2026-12-02。本文件为启动报告的持久化载体，随开发持续更新。

## 当前阶段

阶段 0（启动）与阶段 1（骨架）已完成，启动报告已提交，**等待用户批准后进入阶段 2（OIDC 认证）**。

## 已完成

### 阶段 0

- Git 仓库初始化（main + dev 分支，远程 origin 已关联，未推送）。
- 文档体系：README、AGENTS、LICENSE（Apache-2.0，署名留空）、REQUIREMENTS、SECURITY、DATABASE、API、CONFIGURATION、ROADMAP、ARCHITECTURE、DECISIONS、DEPLOYMENT、TECH-VERIFICATION、STATUS。
- 技术核实 14 项完成，全部标注确认状态（见 TECH-VERIFICATION.md）。
- 需求文档第 21 节 13 项未确认需求已逐项给出推荐方案（见 DECISIONS.md 待确认表），均未经用户批准。

### 阶段 1

- 项目骨架：Workers + Hono + React + Vite + D1，前后端同仓同 Worker。
- 实际版本：hono 4.13.23 / react 19.3.1 / vite 8.4.1 / vitest 5.1.2 / TypeScript 7.0.2 / wrangler 4.170.0 / @cloudflare/vitest-plugin 1.10.2。
- 测试方案调整：原计划 @cloudflare/vitest-pool-workers 已弃用，改用官方更名后的 @cloudflare/vitest-plugin（测试跑在真实 workerd 内）。
- 完成条件验证（实际执行结果）：
  - `npm run build` 通过（tsc + vite build）。
  - `npm run typecheck` 通过。
  - `npm test`：2 个测试通过（health + D1 连通、SPA 路由回落），模拟环境（workerd/miniflare）。
  - D1 baseline 迁移本地应用成功。
  - `wrangler dev` 冒烟通过：/api/v1/health 返回 `{"status":"ok","db":"ok"}`，首页 200。
- 本地提交：ae3902a（阶段 0 文档）、c19aa4d（阶段 1 骨架）；未推送远程。

## 关键技术结论（详见 TECH-VERIFICATION.md）

1. 免费额度 Fail closed 有平台级支持（Workers 超额 Error 1027 + 路由 Fail mode；D1 超额直接报错）。
2. 头号风险：Free 10ms CPU 与鉴权链路负载（官方口径 10–20ms），需阶段 8 实测。
3. Cache API 硬约束：put 拒绝 206、单对象 512MB、per-PoP、Set-Cookie 永不缓存 → 缓存方案按 D3 设计。
4. Logto 约束：必须注册 API Resource 才有 JWT；角色需 getCustomJwtClaims 注入。
5. openid-client v6 官方支持 Workers（推翻原预判）；浏览器 OIDC 用 openid-client，API 验签用 jose。

## 未完成 / 待验证假设

| 项 | 阶段 |
|---|---|
| Free 10ms CPU 下完整下载链路实测 | 阶段 8 |
| 真实 S3 后端流式/Range/断点续传端到端 | 阶段 5 |
| 真实 Logto 租户全流程（登录/令牌/Discovery/算法） | 阶段 2 |
| workers.dev 下 Cache API 行为 | 阶段 5/8 |
| jose JWKS 轮换与 aws4fetch 第三方 S3 互操作 | 阶段 2/5/8 |

## 已知缺陷

无（当前无业务功能实现）。

## 需要用户决定的事项

1. **批准启动报告与架构设计**（ARCHITECTURE.md + DECISIONS.md D1–D9），进入阶段 2。
2. **13 项未确认需求**逐项确认或调整（DECISIONS.md 待确认表，含推荐方案）。
3. **批准后是否推送远程仓库**（当前仅本地提交，推送由用户执行或明确授权）。
