# 爱买买 - AI赋能农业电商平台

多商户农业电商平台：买家 App（Expo）、微信小程序、卖家后台、管理后台，共用 NestJS 后端；仓库内另有爱买买官网与华海官网/农贸市场网站。

**项目规则与 Codex 共用一份：以下导入的 `AGENTS.md` 是全局纪律、业务边界和发布门禁的权威来源。本文件只补充 Claude 专用事项。**

@AGENTS.md

本地 `/code-review` 只读 CLAUDE.md、不读 REVIEW.md，因此在此导入审查要点：

@REVIEW.md

## Claude 专用事项

- 每个任务第一步按 `AGENTS.md` 第 0 节和 `docs/operations/release-tiers.md` 判档（L0/L1/L2），流程轻重随档位；审查要点见根目录 `REVIEW.md`。
- 文档总索引在 `docs/README.md`；新增正式文档登记到那里，不再登记到本文件。原本文件中的架构决策、技术栈和代码约定已原样迁至 `docs/architecture/key-decisions.md`，与 `AGENTS.md` 冲突时以 `AGENTS.md` 为准。
- UI 改动（L1/L2）先用可用的设计技能（`ui-ux-pro-max` 等）获取指导；L0 不需要。
- 发布与回滚以 `.github/workflows/deploy-release.yml` 和 `docs/operations/branch-strategy.md` 为准。旧文档中“push main 自动部署”“staging 开发后整体合并”等描述已过期，不得照做。
