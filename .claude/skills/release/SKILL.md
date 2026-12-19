---
name: release
description: 爱买买推送分支、上测试环境、生产发布、App OTA 或打包、小程序上传/提审/发布之前使用：核对授权范围、候选 SHA 和迁移风险，按对应文档执行，并分项报告结果。
---

# 爱买买发布步骤

这些动作会离开本机，而且大多难以撤回，所以每一步都要在用户给的授权范围内。push 的授权不代表上测试或生产的授权，上测试的授权也不代表客户端发布的授权。Codex 同样按本文件执行。

权威流程是 `docs/operations/branch-strategy.md` 和 `.github/workflows/deploy-release.yml`；本文件是操作清单，两者冲突时以它们为准。

## 1. 动手前

- `git fetch --prune origin`，记下 `origin/main`、目标测试分支和线上运行版本的 SHA。
- 只从干净的 worktree 发布。原始项目目录是旧 staging，有历史脏改动，不能当发布源；它里面部分运维文档还写着“staging 开发、整体合并、push main 自动部署”，已经过期。
- 读 `branch-strategy.md`，核对目标 checkout 里的 workflow、远端权限和候选 SHA。缺脚本或缺文档时先查清来源，不拿旧流程代替。
- 改动含 `backend/prisma/migrations/` 时，先醒目地告诉用户：生产后端发布会在停服后自动执行 `prisma migrate deploy`（`scripts/deploy-backend-versioned.sh`），迁移不能靠 revert 撤销，只能 fail-forward 或用发布前备份恢复；同时写清备份点。删字段、改枚举、改利润公式还要写数据回退步骤。

## 2. 按对象执行

| 对象 | 做法 | 依据 |
|---|---|---|
| 测试环境 | 只把本轮批准的候选以 fast-forward 提升到当前测试分支，不现场 merge 出未审查的新 SHA；测试分支不是候选的祖先时先停下重建候选 | `branch-strategy.md` 第四节第 3 步 |
| 固定微信测试目录 | 只在远端候选部署后，用 `scripts/sync-staging-test-checkout.mjs` fast-forward。跨分支切换（`--rebind`）要用户批准，先做 archive 分支 + tag + delivery 分支三重保全，按精确的旧/新 SHA 执行并保留旧目录。完成后该目录 `HEAD` 等于选定的远端测试分支，工作树干净 | `branch-strategy.md` 第三节、第五节第 4、8 条 |
| 生产：后端与网页 | 手动触发 `deploy-release.yml`：`deploy_target` 选对象，`confirm_production` 填 `DEPLOY_PRODUCTION`，main 的 backend/all 还要填 `migration_rehearsal_sha`，它必须等于这次要部署的 main SHA，且这个 SHA 做过生产克隆迁移演练（workflow 会校验，不一致直接失败）；之后由用户点 production approval。L0 网页合入 main 后通常由 `deploy-l0-static.yml` 自动发布，条件不满足时它会拒绝并要求改走手动发布 | `release-tiers.md` 第三节、`branch-strategy.md` 第四节第 4 步 |
| App OTA | 先按手册第二节判断能否走 OTA（原生改动必须重新打包）。按手册第四节的清单从空缓存导出，显式传入目标环境的全部 `EXPO_PUBLIC_*`：漏传会让微信支付入口关闭或支付宝沙箱错配 | `docs/operations/app-发布与OTA手册.md` |
| App 打包 | 每次 `eas build` 前读 `app.json` 的 `expo.version`，告诉用户本次的版本号并问是否先 bump。版本号编进包后改不了；`runtimeVersion.policy = "appVersion"` 下改了版本，新旧包互不通 OTA；版本号改动要先 commit，`eas build` 才会采用 | 同上 |
| 小程序 | 上传、提审、正式发布各自需要授权。正式体验版只用干净的 exact-main 构建 production 产物（`npm run build:production`，再用 `MINIAPP_ARTIFACT_ENV=production npm run verify:artifact` 校验），产物里只能有生产域名；固定微信测试目录是 staging 构建，只用于测试验收，不能拿来上传正式版。快线改动可能还没同步到固定目录，这时在自己的 main 构建上做真机验收 | `docs/operations/frontend-fast-pr.md`「来源、发布和回退」、`docs/operations/miniapp-production-integration-20260821.md` Batch 3 |

## 3. 发布后

- 审计 `main..测试分支` 和 `测试分支..main` 两个方向的差异。hotfix 同步到活跃候选和获准更新的测试分支，不碰冻结分支；没发布的功能留在自己的 feature 分支。
- 服务器部署、数据库、进程、证书、Nginx 或第三方回调有变化时，马上更新本地 `docs/operations/阿里云部署.md`。

## 4. 报告

这些状态分开报告，不把其中任何一项单独说成“上线完成”：PR、CI、测试部署、数据库演练、真机、main 合并、production approval、服务器发布、客户端发布。

SHA 变了，旧的测试结果、attestation 和真机结论都不能沿用到新版本。

每次都附上回滚办法，按 `release-tiers.md` 第五节的表写。
