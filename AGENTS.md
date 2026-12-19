# 爱买买 — 项目规则

多商户农业电商平台：买家 App、微信小程序、卖家后台、管理后台，共用 NestJS 后端；仓库里还有爱买买官网、华海官网和农贸市场网站。Claude 与 Codex 共用本文件。完整文档索引在 `docs/README.md`，按任务读取。

## 0. 先判档

每个任务先按 `docs/operations/release-tiers.md` 判 L0 / L1 / L2，并写进 PR；拿不准就往高一档走。复述、设计技能、自测、审查、测试环境、合并和文档更新做到什么程度，都以那份文档的档位表为准，本文件不再重复。审查重点见根目录 `REVIEW.md`。

## 1. 做事方式

- 新需求先复述范围和方案（L0 免，L1 一句话）；用户已明确授权的范围不重复确认。业务规则、资金口径、数据删除或发布范围不清楚时先问用户，给出选项和推荐；普通实现细节按现有约定自己定。
- 买家端功能，用户没限定 App 或小程序时，两端都检查、实现和验证，并各走各的发布门禁，因为两端是两套代码。某端不适用要说明理由。
- 先读相关代码和设计再改，不做猜测性修复。同一个 Bug 连续两次修复失败就停手，先分析根因并告诉用户，确认后再继续。
- 保留用户已有的改动，不覆盖、不夹带无关修改。扩大范围要先确认；历史数据迁移、回填和重算要有明确授权。
- 独立且不冲突的任务可以并行，但两个 Agent 不同时改同一个文件，有依赖的步骤按顺序做。
- L1/L2 做完后找独立的只读 Agent 审查（分级按 `REVIEW.md`）：严重必须修，一般要修或说明怎么处理，小问题可以记下暂缓。审查工具用不了时如实说明缺了这一步，不说已审。
- 仓库是公开的，凭据不写进任何会提交的文件，其他文件只写占位符。新增或变更的凭据记到本地 `docs/operations/密码本.md`，提交前确认它仍被 gitignore。
- 实际改了服务器部署、数据库、进程、证书、Nginx 或第三方回调后，马上更新本地忽略的 `docs/operations/阿里云部署.md`，下次排查才有据可查。

## 2. 核心业务边界

这些规则从代码里看不全，改相关逻辑前以此为准；具体数值以 Schema、配置和对应设计文档为准。

- Reward、Coupon、数字资产独立：消费积分支持提现及普通商品部分抵扣；平台红包可叠加；VIP 礼包禁止消费积分抵扣。数字资产不与奖励余额或分润计数混用。
- 金额口径：现有业务金额存储/API 主要为 Float/元，具体字段以 Schema 为准；计算复用现有金额工具及舍入规则，不据此直接做浮点资金累计，也不擅自改为分单位存储。
- 身份与权限：内部 `User.id` 不变；买家展示/复制/搜索使用 `buyerNo=AIMM+14位数字`。解析公开编号后仍须执行原权限校验；纯卖家员工、管理员不生成买家编号。
- 认证隔离：买家、管理端、卖家端使用独立认证链路；管理与卖家分别使用独立 JWT Secret、Strategy、Guard。商户身份来自认证上下文，查询必须按 `companyId` 隔离。
- 推荐与分润：只有 VIP 可展示、分享有效推荐码；普通用户可绑定推荐人。普通树、VIP 树、VIP 直推及订单队列奖励保持各自规则与配置，不合并计算链路。
- 树结构：VIP 为 A1–A10 独立子树；有推荐人落入其子树，直连满后按层选 `childrenCount` 最少节点，同数按树顺序。普通树为单个平台根节点、轮询平衡插入；两套层级、冻结及过期参数独立。
- 利润结构：普通树为六项；当前本地 VIP 配置为七项，含直推佣金。分配比例须合计 100%，实际值读取配置；不能套用旧六分摘要删除直推项。队列奖励的实施/启用状态另行核实。
- 定价与订单：普通商品售价按成本乘平台加价配置计算，奖励商品由管理员定价。CheckoutSession 在支付成功后原子建单为 PAID，不恢复 PENDING_PAYMENT 订单模型。
- 库存：加购、复购、勾选和结算前拦截已知库存不足；支付回调并发后允许普通商品负库存并通知补货，不自动退款。
- 赠品与奖品：THRESHOLD_GIFT 按勾选非奖品金额解锁并随单包含。奖品从入购物车计时过期；删奖品为预期行为，`wonCount` 不回退、过期名额不释放。奖品归平台公司，普通搜索排除奖励商品。
- VIP 赠品与草稿：一个赠品方案可含多个商品，价格由 SKU 数量汇总，不存冗余总价；DRAFT 不进入默认商品列表、审核及买家查询，提交必须完整校验。局部 UI、配额和保存时序见功能设计。
- 运费：平台统一对接顺丰并承担履约运费；买家满额包邮，否则按平台首重/续重规则整单计费一次，支付后按子订单金额分摊；商户协商价不进入代码。自提改动按对应设计核对适用范围。
- 支付：新增支付通道保留已有通道行为；退款及退货运费按原订单通道处理。微信取消/过期先查单再关单，已支付则主动建单；入口及可用性读取对应客户端配置和服务状态，不从历史开关推断上线。
- 数字资产：累计消费、V2 和冻结消费资产存在后续覆盖关系，不再按“第一版仅累计消费”概括全部功能；按 `docs/README.md` 中 V2/冻结设计读取，确认收货释放、退款作废或扣回，不把冻结余额当正式余额。

## 3. 开发与验证

- 金额、库存、奖励、支付的数据库状态写入放在 Serializable 事务里，CAS 条件写在事务内，并有幂等键和重试；少一样，并发时就可能多发钱或重复扣减。例外按第 2 节：支付回调对普通商品允许负库存，不在那里加库存 CAS。纯展示或格式调整不适用。
- 改动涉及并发、资金、库存、状态机或认证时，按 `REVIEW.md`「什么算出事」逐条自查。`docs/issues/tofix-safe.md` 是历史问题记录，只作背景参考，不再当检查清单。
- UI 改动（L1/L2）先读对应端的设计和响应式规范（入口见第 6 节），可借助 `ui-ux-pro-max` 等设计技能；技能不可用时按项目规范做，不说调用过。界面少放次要标签和说明文字，让布局本身说明含义。
- 按受影响的端验证，各端命令见 `.claude/skills/verify/SKILL.md`。后端跑类型检查和相关测试，改 Prisma 加 `npx prisma validate`，迁移另做演练；前端跑类型检查并看页面。按影响范围检查 API、类型、状态、路由和跨端兼容。纯文档改动检查引用、规则一致性和敏感信息。自动化通过不等于真机验收。
- App 新页面、代码审查和 OTA 前，按 `docs/architecture/responsive-design.md` 做适用的检查。
- L1/L2 做完更新受影响的设计文档和 `plan.md` 对应进度，并说明下一步；L0 不更新，没有变化不追加重复记录。客服改动同步 `docs/features/智能客服.md`，AI 改动同步 `docs/ai/ai.md`。

## 4. Git 与发布

- `origin/main` 是唯一长期基线，测试分支只放测试候选。写代码前从最新 main 建短期干净 worktree（`codex/*`、`claude/*` 或指定 feature 分支）。不在 main、staging、原始目录或固定微信测试目录里写代码：原始目录有历史脏改动，固定目录绑着测试环境。
- 不整体 merge 或覆盖长期分叉的 staging 与 main，不用目录级 ours/theirs 掩盖语义冲突。旧 staging 的保全引用、锁定和测试候选绑定不擅改，解锁或强推要单独授权。
- 一个逻辑改动一个 commit，格式 `type(scope): 描述`；PR 模板的档位、怎么测的、怎么回滚都要填。
- push、上测试、生产部署、App OTA/打包、小程序上传/提审/发布，各按用户给的授权范围执行；push 的授权不等于发布的授权。执行前说明改了什么、影响哪里，已有授权不重复问。
- 用户已长期授权：L0/L1 改动（含 `docs/operations/frontend-fast-pr.md` 的 App/小程序简单前端快线）按档位做完审查、CI 通过后直接合入 main，不逐次询问；L2 要用户在对话里明确批准才合并。这项授权只管代码合入，不包括服务器、OTA、打包和小程序发布；但 L0 网页改动合入 main 后会由 `deploy-l0-static.yml` 自动上线生产（条件见 `release-tiers.md` 第三节），合并前要清楚这一点。main 的 PR、checks/e2e、strict 和禁止强推/删除等保护不放松。
- 生产后端发布会在停服后自动执行 `prisma migrate deploy`（`scripts/deploy-backend-versioned.sh`），迁移不能靠 revert 撤销，只能 fail-forward 或用发布前备份恢复。含迁移的改动在推送和发布前要醒目提示；删字段、改枚举、改利润公式还要写清数据回退步骤。
- 每次 `eas build` 前先读 `app.json` 的 `expo.version`，告诉用户本次版本并问是否先 bump：版本号编进包后改不了，改了版本新旧包互不通 OTA。
- App 范围是 `app/` 和根 `src/`，小程序是 `miniapp/`。改共享后端要检查两端兼容，不夹带另一端的代码或发布。GitHub push 不等于 App 或小程序已发布。
- 发布、测试环境同步、OTA 和打包的操作步骤与报告格式见 `.claude/skills/release/SKILL.md`（Codex 也照此执行）；权威流程是 `docs/operations/branch-strategy.md` 和 `.github/workflows/deploy-release.yml`。旧文档里“push main 自动部署”“在 staging 开发后整体合并”等写法已过期，不要照做。

## 5. 代码约定

- App：`src/repos/` 返回 `Result<T>`，页面通过 React Query 调用；使用 `<Screen>`、设计令牌和 Skeleton/Empty/Error 三态。组件 PascalCase，工具/常量 camelCase，注释用中文。
- 管理/卖家后台：使用 ProTable/ProForm/ProLayout，各用统一 axios 客户端与对应 JWT；管理端 `PermissionGate` 控制 UI，后端仍执行权限校验。
- 两个 Web 后台通过 `App.useApp()` 获取 message、modal、notification，不用静态调用，否则拿不到主题和上下文；`<Modal>` JSX 可正常使用。
- 管理 Controller 用 `@Public()` 跳过买家 Guard 后，必须显式挂 `AdminAuthGuard`、`PermissionGuard`；卖家同理挂 `SellerAuthGuard`、`SellerRoleGuard`。只留 `@Public()` 等于对外完全公开。
- 卖家使用 `@CurrentSeller()` 注入认证上下文；写操作按现有 `@AuditLog()` 约定记录 before/after。保留超管权限豁免的现有范围，不扩大到跨端认证或商户身份。
- 依赖版本以 package.json 和锁文件为准；升级需明确范围并验证兼容性。支付、地图、AI 等占位或配置控制的能力，不因暂未启用而删除。

## 6. 文档入口

技术栈：App 为 React Native/Expo；卖家与管理端为 React/Vite/Ant Design；后端为 NestJS/Prisma/PostgreSQL/Redis。具体版本查各 package.json。

| 任务 | 先读（路径相对仓库根目录） |
|---|---|
| 数据/API | `docs/architecture/data-system.md`、`docs/architecture/backend.md`，对照实际 Schema/API |
| App UI | `docs/architecture/frontend.md`、`docs/architecture/responsive-design.md` 及其大字体补充方案 |
| 卖家/管理 UI | `docs/architecture/seller.md`、`docs/architecture/admin-frontend.md`；seller 覆盖 sales 的前端/隐私部分 |
| 业务功能 | `docs/README.md` 中相应 features、specs、plans；按明确覆盖关系读取 |
| 架构决策 | `docs/architecture/key-decisions.md`（与本文件冲突时以本文件为准） |
| 安全/审查 | `REVIEW.md`、`docs/testing/code-review-checklist.md` |
| Git/部署/OTA | `.claude/skills/release/SKILL.md`、`docs/operations/branch-strategy.md`、`docs/operations/github操作.md`、`docs/operations/版本管理.md`、`docs/operations/app-发布与OTA手册.md` |

## 7. 文档维护

- 新增正式文档只登记到 `docs/README.md`，写清用途、范围和替代关系；本文件只在全局纪律、业务边界或入口变化时更新。
- Schema/API/配置说明当前实现，批准的设计说明目标要求，计划和报告分别说明步骤与版本证据。发现冲突时报告偏差，不擅自覆盖业务规则；新文档只在明确范围内替代旧文档。
- 法律文本以 `src/content/legal/` 原文为准，变更后重新导出审核 Word。
- 本文件不写数量统计、完成状态、开关值、服务器版本、历史 SHA 和凭据，这些会过时，由对应计划、配置与运维记录维护。
- 本文件每次加载都占上下文，保持精简；局部细节放到对应文档或技能，这里只留入口。
