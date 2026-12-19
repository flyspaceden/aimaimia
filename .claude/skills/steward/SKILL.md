---
name: steward
description: 本仓库照看 PR（修 CI、解冲突、处理审查意见）时的规矩
user-invocable: false
disable-model-invocation: true
---

- 修复前先用 `.claude/skills/verify/SKILL.md` 跑受影响端的检查，推送前必须通过。
- 锁文件只能在对应目录用 `npm install` 重新生成，不手改；锁文件在 `admin/`、`seller/`、`website/`、`miniapp/`、`huahai-market-site/`、`backend/` 和根目录各有一份，不要混。
- 不碰 `backend/prisma/migrations/`、`.github/`、`.claude/settings.json`、`.claude/hooks/`、`scripts/check.mjs`、`.claude/skills/release/`、`AGENTS.md`、`CLAUDE.md`、`REVIEW.md`、`docs/operations/release-tiers.md`；需要改这些时停下来交给作者。
- 同一个问题最多推 3 次修复；第 3 次仍失败就停下，写清尝试过什么，交给作者。
- 审查意见涉及接口设计、需求范围、资金/库存/权限逻辑取舍的，不自行决定，留给作者。
- `e2e` 失败先看日志判断是不是环境问题（数据库/Playwright 启动），确认是环境问题可重跑一次；仍失败按真实失败处理。
