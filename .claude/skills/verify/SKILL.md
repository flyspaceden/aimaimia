---
name: verify
description: 爱买买仓库改动的验收步骤：按受影响的端跑对应检查、启动页面并截图。提交或开 PR 前使用；L0 改动用它代替独立审查。
---

# 爱买买验收说明书

目标：用最少的步骤证明“改动生效、没有弄坏东西”。**没有贴出命令输出和截图，就不能说“验证通过”。**

## 1. 找出受影响的端

```bash
git diff --name-only origin/main...HEAD; git status --short
```

| 路径前缀 | 端 |
|---|---|
| `admin/` | 管理后台 |
| `seller/` | 卖家后台 |
| `website/` | 爱买买官网 |
| `huahai-corporate-site/` | 华海官网（静态 HTML） |
| `huahai-market-site/` | 华海农贸市场网站 |
| `app/`、`src/`、`assets/` | 买家 App |
| `miniapp/` | 微信小程序 |
| `backend/` | 后端 |

只验证受影响的端。worktree 里没有依赖时，只在该端目录装一次：`npm ci --prefer-offline --no-audit --no-fund`（App 在仓库根目录装）。

先跑 `node scripts/check.mjs`：它按改动自动挑下表里的快速检查（类型、相关测试）并做密钥与规则扫描；Claude 结束前的 Stop 钩子也会自动跑它。它不做完整构建和截图，下面第 2、3 步仍按需要做。没装依赖的端会被跳过，报告时要写明。

## 2. 每端的检查命令

| 端 | 检查（在该端目录运行） |
|---|---|
| 管理后台 / 卖家后台 | `npm run build`（含 tsc -b）；改了 `src/` 下逻辑时加 `npm test` |
| 爱买买官网 | `npm run build`（含 prebuild 法律页生成） |
| 华海官网 | 仓库根目录 `node scripts/prepare-huahai-release.mjs` |
| 农贸市场 | `npm test`（含 build 与测试） |
| 买家 App | 根目录 `npx tsc --noEmit`；有相关单测时 `npx jest --findRelatedTests <改动文件> --passWithNoTests` |
| 小程序 | `npm run typecheck`；`npx eslint --max-warnings=0 <改动文件>`；`npx vitest related --run <改动文件> --passWithNoTests`；`npm run build:staging` |
| 后端 | `npx tsc --noEmit -p tsconfig.json`；`npx jest --findRelatedTests <改动文件>`；改了 Prisma 加 `npx prisma validate` |

## 3. 看页面并截图

网页类改动用桌面应用的预览工具启动（配置在 `.claude/launch.json`），打开改动的页面并截图：

| 端 | `preview_start` 名称 | 说明 |
|---|---|---|
| 管理后台 | `admin-test` | 连测试环境接口。需要登录的页面，第一次请用户在浏览器面板里自己登录测试后台，Agent 不输入密码 |
| 卖家后台 | `seller-test` | 同上 |
| 爱买买官网 | `website` | 公开页面，无需登录 |
| 买家 App | `app-web-mock` | 网页版 + 本地 Mock 数据，用于看文案和样式；原生能力（支付、相机、推送）看不了，需要时说明“需真机验证” |
| 农贸市场 | `market` | 先构建再预览 |
| 华海官网 | `corporate` | 先整理公开文件再起静态服务 |

`preview_start` 读的是会话主目录的 `.claude/launch.json`，在 worktree 里工作时可能找不到上表名称，或启动了主目录里的旧配置。这时从本仓库 `.claude/launch.json` 复制对应命令，用后台 Bash 在 worktree 里运行，再用浏览器面板打开 `http://localhost:<端口>`；验收完结束这些进程。

小程序：先 `npm run build:staging`，再只截改动的页面：

```bash
cd miniapp && MINIAPP_RUNTIME_ROUTES=<页面路由，如 pages/index/index> npm run audit:runtime
```

截图在 `miniapp/.runtime-audit/<时间>/screenshots/`。需要微信开发者工具已登录并在“设置 → 安全”中打开服务端口；打不开时说明原因，退回只报告构建结果。

后端没有页面，以测试和类型检查结果为准。

## 4. 报告

按这个格式报告，缺一项就写明“没做 + 原因”：

- 受影响的端
- 跑了哪些命令，各自结果（贴关键输出行）
- 截图（改动前后各一张更好）
- 没能验证的部分（例如需真机、需登录、测试环境数据不同）
