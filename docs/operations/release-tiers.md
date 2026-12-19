# 改动分档与发布节奏（L0 / L1 / L2）

> 2026-12-01 用户批准。本文是“一个改动该走多重的流程”的权威来源。分支、候选、测试与生产的完整流程仍以 `branch-strategy.md` 为准；本文决定哪些步骤可以省略。
>
> 思路来源：Claude Code 团队的代码审查实践——审查强度按改动风险决定，不按作者决定；检查分多层、大部分交给机器；回滚越容易，门槛越低。

## 一、先判档，再动手

开始任何改动前先判断档位，并在 PR 描述中写明。拿不准就往高一档走。

| 档位 | 定义（同时满足） |
|---|---|
| **L0 极简** | ① 只改文案、颜色、间距、字号、图片、静态排版，或只改文档；② 不碰下方“高风险清单”；③ 不新增/删除页面和路由，不改 API 调用、请求参数、状态管理、effect、表单提交、权限判断、依赖或配置；④ 最多 10 个文件 |
| **L1 普通** | 不属于 L0，也不碰高风险清单的改动：一般页面逻辑、新增非敏感页面、非敏感后端模块、测试与工具脚本 |
| **L2 高风险** | 碰到高风险清单中的任何一项 |

### 高风险清单（命中任一即 L2）

- **钱与权益**：支付、退款、售后、提现、消费积分/分润（bonus、reward、profit、queue-reward、captain 团长激励）、平台红包/优惠券、数字资产、资金账本、对账（reconciliation、profit-reconciliation、reward-product）、运费计价、价格/加价规则、发票、VIP 礼包与档位（vip-package、vip-gift）、成长/任务/签到等发放权益的模块（growth、task、check-in）；买家端支付入口开关 `src/constants/payment.ts`
- **配置**：`app-config`、管理端/卖家端 `config` 等决定比例、价格、开关的配置读写
- **库存与订单**：库存扣减、CheckoutSession、建单、订单状态机、拼团/团购、自提核销、顺丰面单与物流回调（shipment、shipping）、抽奖与奖品
- **身份、权限与隐私**：买家/管理/卖家认证、JWT、Guard、权限码与角色（roles）、审计日志（audit）、账号注销、推荐码与推荐关系、买家编号（buyer-alias）、隐私脱敏（`backend/src/common/security/`）、虚拟号与风控（virtual-call、risk-control）、商户 `companyId` 隔离、商户入驻（merchant-application）、验证码、文件上传、客服 Socket 鉴权
- **外部回调与定时任务**：支付/物流/微信平台回调与 webhook（含 wechat-mini-program-platform）、cron 重试与过期任务
- **数据**：`backend/prisma/schema.prisma`、`backend/prisma/migrations/`、seed/bootstrap、任何回填或批量改数据脚本
- **发布、基础设施与流程规则**：`.github/` 下所有文件、`scripts/deploy-*`、`scripts/ci-*`、`scripts/sync-*`、`scripts/prepare-*`、环境变量与证书、nginx/PM2 相关；以及流程规则文件 `AGENTS.md`、`CLAUDE.md`、`REVIEW.md`、`docs/operations/release-tiers.md`、`docs/operations/branch-strategy.md`、发布技能 `.claude/skills/release/SKILL.md`、Agent 钩子与项目设置 `.claude/settings.json`、`.claude/hooks/` 及钩子自动执行的 `scripts/check.mjs`（改规则本身不能免审自动合并）
- **客户端原生与运行时**：`app.json`、`eas.json`、`plugins/`、`package.json` / 锁文件、`miniapp/project.config.json`、小程序 `app.config`、权限与隐私授权配置
- **法律文本**：`src/content/legal/`、网站法律页

> 自动判定以 CI 的 `scripts/ci-release-scope.mjs` 为初筛；机器判为 L0 但审查者发现风险时，按高档处理。CI 已按档位分流（2026-12-01 起）：只改文档走 `docs` 模式、L0 网页走 `web-ui` 模式只构建受影响站点，其余走完整检查。

## 二、每档走什么

| | **L0 极简** | **L1 普通** | **L2 高风险** |
|---|---|---|---|
| 动手前 | 不复述，直接改 | 一句话复述范围 | 完整复述需求与方案，用户同意后才动手 |
| 设计技能 | 不调用 | 新页面或明显视觉改动时调用 | 按需调用 |
| 自测 | 受影响端类型检查/构建 + 改动页面截图 | 相关单测 + 受影响页面检查 | 全量相关测试；migration 做克隆库演练；资金/状态/鉴权做并发与失败路径 |
| 安全检查清单 | 不适用 | 判断是否涉及，涉及即升 L2 | 按根目录 `REVIEW.md`「什么算出事」逐项自查（`docs/issues/tofix-safe.md` 已转为历史记录） |
| 独立审查 | **不审** | 一轮只读审查；修复后只复核修复点 | 深度审查 + 安全审查；最多 3 轮，第 3 轮仍未通过就停下重新评估方案；后续轮次只看新增 diff |
| CI | 定向检查（受影响端） | 定向检查 | 完整 e2e/quality gate |
| 合并 main | CI 通过即合并，不再询问 | CI 通过即合并，不再询问 | **用户在对话中明确批准后**才合并 |
| 测试环境 | 不需要 | 涉及后端或联调时上 staging-next | 必须上 staging-next 验收 |
| 生产 | 网页：合并后自动上线（见第三节）<br>App：攒批进下一次 OTA<br>小程序：攒批进下一次上传 | 用户点一次 production approval | 测试验收 + 用户批准 production approval；App/小程序优先灰度 |
| 文档 | 不更新 `plan.md`、`frontend.md` | 只更新受影响的设计/进度文档 | 按 AGENTS.md 全部要求 |

**例子**

- 官网首页按钮“立即下载”改成“免费下载” → L0。
- 管理后台订单列表加一列“备注”（已有字段，只读展示） → L1（改了表格列定义和数据读取，不是纯样式）。
- 买家 App 结算页按钮颜色 → L0；结算页“可抵扣积分”的计算展示 → L2（钱）。
- 只改 `docs/` 里的设计文档 → L0。

## 三、L0 网页自动上线

用户已批准：L0 网页改动（`website/`、`admin/`、`seller/`、`huahai-corporate-site/`、`huahai-market-site/`）在 CI 通过并合入 main 后自动部署生产，不需要再点 production approval。条件：

- 部署前保留静态快照，可一键回退（`scripts/deploy-static-with-rollback.sh` 的现有机制）；没有快照能力的站点（当前华海主站）先补快照再纳入。
- 部署后自动检查首页可访问，失败自动回退并报告。
- **状态：已生效（2026-12-01，PR #63）。** 由 `.github/workflows/deploy-l0-static.yml` 执行，只部署 `website`、`admin`、`seller`、`huahai-market-site` 四个站点；华海主站无快照，仍手动发布。
- 自动上线前要求“线上版本 → 本次提交”之间全是 L0 网页改动、线上后端与本次提交一致、人工发布未在运行；任一不满足即拒绝，改走 `deploy-release.yml` 手动发布。各站点人工发布一次、线上版本追平 main 后，后续 L0 改动才会被自动上线。

App OTA、App 打包、小程序上传/提审/发布不在自动范围内，仍需用户明确授权；L0 只决定“攒批”而不是“自动发”。

## 四、所有档位都不变的底线

- 从最新 `origin/main` 开短期干净 worktree；禁止在 main、staging、原始脏目录、固定微信目录写代码。
- 一个逻辑改动一个 commit、一个 PR；PR 模板中的“怎么测的 / 档位与风险 / 怎么回滚”必须填写。
- main 分支保护（PR、checks/e2e、strict、禁止强推/删除）不因档位放松。
- 凭据不入库；部署动作写本地 `docs/operations/阿里云部署.md`。
- Agent 的审查或“批准”不能代替用户对 L2 的批准；由 Agent 发起的改动，用户是负责人。

## 五、回滚

| 对象 | 方法 |
|---|---|
| 网页（admin/seller/website/market） | 部署脚本自动保留快照，失败自动还原；人工回滚：revert 提交 → PR → 合并后重新部署 |
| 华海主站（huahai-corporate-site） | 目前**没有快照**，只能 revert 后重新发布；补上快照前不纳入 L0 自动上线 |
| 后端 | 部署失败自动切回上一版本目录；生产发布会在停服后**自动执行 `prisma migrate deploy`**，迁移不能靠 revert 撤销，只能 fail-forward 或用发布前备份人工恢复（L2 发布前必须写清） |
| App | `eas update:republish` 切回上一组 OTA；原生改动只能重新打包 |
| 小程序 | 微信后台版本回退 |

## 六、持续改进

- AI 审查反复指出同一类问题时，把它写进根目录 `REVIEW.md` 或做成自动检查，而不是每次靠记忆。
- 发生回滚或线上事故时，记录“哪一层本该拦住它”，并据此调整档位定义或高风险清单。
- 判档规则先严后松：有证据表明某类改动一直安全，再考虑降档。
