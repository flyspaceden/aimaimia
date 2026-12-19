# 爱买买

项目规则与 Codex 共用，写在 `AGENTS.md`：

@AGENTS.md

## 只对 Claude 生效

- 推送、上测试、生产发布、App OTA/打包、小程序上传前先加载 `release` 技能；验收用 `verify` 技能。
- `/code-review` 和 GitHub Code Review 会自己读根目录 `REVIEW.md`。自己派审查子代理时，在提示里让它先读 `REVIEW.md`。
