# 关键架构决策、技术栈与代码约定（原 CLAUDE.md 迁出）

> 2026-12-01 为精简 `CLAUDE.md`（让每次对话和审查加载更少内容），以下段落从原 `CLAUDE.md` **原样迁出**，未改写。
>
> **冲突时以根目录 `AGENTS.md` 第 2 节为准**。已知本文部分条目已被后续决定覆盖，例如：VIP 利润当前本地配置为七项（含直推佣金），不是六分；微信支付入口与可用性按 `AGENTS.md` 第 2 节读取客户端配置和服务状态，不以本文“买家入口关闭”的旧描述为准。各业务的权威设计见 `docs/README.md`。
>
> 原文中的管理后台默认账号密码未迁入本文件；凭据统一见本地 `docs/operations/密码本.md`。

## 关键架构决策

**任何不确定的改动必须先向用户确认，不要自行猜测或创造**

| 决策 | 结论 |
|------|------|
| 分润奖励 vs 平台红包 | **两套完全独立的系统，严禁混淆**。分润奖励（Reward 体系：`RewardAccount`/`RewardLedger`/`VIP_REWARD`/`NORMAL_REWARD`）只能提现；平台红包（Coupon 体系：`CouponCampaign`/`CouponInstance`）只能结算抵扣。部分前端页面功能可沿用，部分不能 |
| 金额单位 | **Float / 元**（Prisma Schema 与前端一致，非 data-system.md 的 Int/分） |
| 推荐码归属 | **只有 VIP 拥有可展示、可分享、可被延迟深链接收的推荐码**。普通用户可绑定推荐人，但 `GET /bonus/member` 对普通用户返回 `referralCode=null`，`useReferralCode` / `deferredLink.create` 对普通用户的历史推荐码统一按"推荐码无效"拒绝；`buildInviterSummary` 用 `nickname + maskedPhone` 摘要，`maskPhone` 走 `backend/src/common/security/privacy-mask.ts` |
| VIP 三叉树根节点 | **A1、A2、A3…为虚拟系统根节点（平台节点，`userId=null`），非真实高管**，每个根独立子树，无推荐人 VIP 直接挂其下、上溯分润归平台；有推荐人时优先落在推荐人直连空位，推荐人直连满后在推荐人子树内按层选择当前层 `childrenCount` 最小节点落位，同数按树顺序（父节点顺序 + position asc）；无推荐人时**从 A1 起依次 找/建 第一个未满（`childrenCount<3`）的根节点，连续编号无空洞**（A3 满则建 A4，依此类推），上限 `10 + MAX_ROOT_NODES`；子树搜索（有推荐人路径）返回 null 视为系统异常直接抛出，严禁降级到系统节点 |
| 管理端认证隔离 | 独立 JWT Secret（`ADMIN_JWT_SECRET`）、独立 Passport Strategy（`admin-jwt`）、独立 Guard |
| 卖家端认证隔离 | 独立 JWT Secret（`SELLER_JWT_SECRET`）、独立 Passport Strategy（`seller-jwt`）、独立 Guard |
| 多商户模式 | `CompanyStaff` 关联表连接 User ↔ Company，角色分 OWNER / MANAGER / OPERATOR |
| 普通用户分润树 | 单棵树、单个平台根节点，轮询平衡插入（无推荐码），分配机制与VIP一致（k次消费→k层祖辈），利润六分（50/16/16/8/8/2） |
| VIP 利润公式 | **与普通用户统一为六分结构**（不再使用 rebatePool 两级分割）。VIP默认：50%平台/30%奖励/10%产业基金/2%慈善/2%科技/6%备用金。100% 利润显式分配，无隐性平台收入 |
| 普通/VIP系统隔离 | 两套独立参数（`NORMAL_*`/`VIP_*`前缀）、独立树结构、**统一六分利润结构但各自独立配比**、独立冻结过期天数 |
| 卖家自动定价 | 卖家设成本，售价=成本×MARKUP_RATE（默认1.3），奖励商品例外（管理员手动设价） |
| 订单流程 | **付款后才创建订单**：引入 CheckoutSession → 支付回调原子建单（PAID），无 PENDING_PAYMENT 状态 |
| 平台运费计价 | **平台统一对接顺丰并承担履约运费**；买家侧保持满额包邮，不满额按平台自定义顺丰风格首重+续重公式收取运费；多商户订单整单只收一次运费，支付后按子订单商品金额比例分摊；顺丰承运实际成本可记录在 `OrderShippingCost` 供平台月结对账，商户协商价不进入代码 |
| 赠品锁定 | THRESHOLD_GIFT 入购物车锁定，按勾选非奖品商品总额实时解锁，解锁后自动包含在订单中 |
| 奖品过期 | 可配置过期时间（小时），从入购物车起算，wonCount 永不回退 |
| 平台公司 | 命名"爱买买app"，Company.isPlatform=true，奖品商品归属平台，用户搜索排除奖励商品 |
| 超卖容忍 | 已知无库存/超当前库存的普通商品在加购、复购、购物车勾选和 CheckoutSession 前拦截；支付回调阶段仍允许并发后的普通商品库存变为负数，卖家收到补货通知，不退款 |
| 奖品不可退 | 清空购物车删奖品为预期行为，wonCount 永不回退，过期名额不释放 |
| VIP 赠品组合 | **一个赠品方案可包含多个商品**（VipGiftItem 子表，一对多）。封面图支持 4 种模式：宫格拼图（默认）/对角线分割/层叠卡片/自定义上传。价格自动计算 `Σ(sku.price × quantity)`，不存储冗余总价 |
| 卖家商品草稿 | 复用 `ProductStatus.DRAFT` 持久化未完成商品，每商户 **5 份**上限，最低门槛**标题必填**，30 秒 debounce 自动保存；DRAFT 在卖家默认列表/管理审核/商品总数统计/买家查询中全部排除；提交审核时手动跑 `CreateProductDto` 全量校验 |
| 多通道支付抽象 | **售后链路 channel-agnostic**：`PaymentChannel` enum 含 WECHAT_PAY/ALIPAY/UNIONPAY/AGGREGATOR；`PaymentService.initiateRefund(orderId, amount, merchantRefundNo)` 签名 provider-agnostic，内部按 `channel` 分支；`AfterSaleRefundService` 完全不知道用的是哪家支付。`AfterSaleShippingPaymentService.provider` 已按原订单 `checkoutSession.paymentChannel` dispatch，微信/支付宝退货运费支付和退款均走对应 provider |
| 微信支付集成 | **支付宝行为不变 + 微信并列分支 + Android-only（v1.0）**：新增 `WechatPayService` 并列于 `AlipayService`，覆盖 APP 下单、主动查单、关单、退款、查退款、支付/退款通知验签解密；`PaymentService.confirmCheckout` 按 channel 派发；取消/过期 CheckoutSession 对 WECHAT_PAY 先查单再关单，已支付则主动建单；售后退款和退货运费支付按原订单 channel dispatch。微信路径由 `WechatPayService.isAvailable()` 守门，`src/constants/payment.ts` 的微信入口保持关闭，等 APP 支付权限和真金联调通过后再开启 |
| 售后退款幂等键 | **4 个独立 key 不冲突**：`AS-${afterSaleId}` 售后退款 / `AS_SHIP_PAY_${afterSaleId}` 买家付退货运费 / `AS_RETURN_${afterSaleId}` 买家退货顺丰面单 / `AS_REJECT_RETURN_${afterSaleId}` 卖家拒收回寄面单。每个 key 对应独立 advisory lock namespace。退款失败时 `Refund.status=FAILED` 但 `AfterSaleRequest.status=REFUNDING`（不降级），cron 10 分钟自动重试 + 管理员手动重试入口（30s 节流） |
| 账号注销 | **即时注销、不可撤销（2026-06-04 改版，取消冷静期）**：通过身份核验后提交即在单个 Serializable 事务 + advisory lock `AD-${userId}` 内同步完成——清零作废全部资产（钱包/积分/红包/优惠券/抽奖/未消费礼包/冻结分润 + **可提现现金，归平台，用户书面接受法律风险**）+ 清关联表（购物车/收藏/关注/AI会话/地址软删）+ 个人资料软删（昵称→"已注销用户"、phone/email/avatar 清空）+ AuthIdentity 改 `deleted:${userId}` 释放手机号 + 强制登出（revoke 所有 Session）+ `status=DELETED`；已付款订单继续履约不退款（依《消保法》§24）、进行中售后继续受理（退款走原支付通道回支付宝/微信）；VIP 节点保留（下级链路不受影响，未发放分润归平台）；OWNER 必须先转让企业；推荐码失效（代码层判 `deletionExecutedAt`）；Order/Invoice/RewardLedger/VipTreeNode/ReferralLink 依法保留（3年/5年/6月）；身份核验：绑手机号用 `SmsPurpose.DELETION` 短信验证，仅微信者弹窗输入"确认注销"；无 cron / 无冷静期横幅 / 无 cancel 接口。详见 `docs/superpowers/specs/2026-06-04-account-deletion-immediate-design.md` |

## 技术栈

### 买家 App
React Native 0.81 + Expo 54 / expo-router 6 / TypeScript / Zustand / @tanstack/react-query / react-hook-form + zod / react-native-reanimated

### 卖家后台前端
Vite + React 19 + TypeScript / react-router-dom v7 / Ant Design 5 + @ant-design/pro-components / @tanstack/react-query / @ant-design/charts / Zustand

### 管理后台前端
Vite + React 19 + TypeScript / react-router-dom v7 / Ant Design 5 + @ant-design/pro-components / @tanstack/react-query / @ant-design/charts / Zustand

### 后端
NestJS + Prisma + PostgreSQL / Redis（队列/缓存） / 支付宝已接通（收款沙箱已测通，提现链路按配置启用）/ 微信支付代码链路已接入但买家入口关闭，待 APP 支付权限和真金联调后开放 / 其他第三方服务按模块配置或占位实现（讯飞/高德/阿里云 OSS/SMS）

## 项目结构
```
app/                    # 买家 App 路由页面（expo-router 文件系统路由）
src/
  components/           # UI 组件（cards/feedback/forms/inputs/layout/overlay/ui）
  theme/                # 设计令牌（colors, spacing, radius, typography, shadow）
  types/domain/         # TypeScript 类型定义（每个业务实体一个文件）
  repos/                # Repository 层（16 个对接真实 API，3 个 AI Repo 为 Mock）
  store/                # Zustand 状态（useCartStore, useAuthStore）
  constants/            # 枚举常量
backend/
  prisma/               # Schema（67+ 模型 + 41+ 枚举）+ 种子数据
  src/modules/          # 买家端 20 模块 + 管理端 11 模块（admin/）+ 卖家端 7 模块（seller/）
seller/                 # 卖家后台前端（Vite + React + Ant Design）
admin/                  # 管理后台前端
```


## 开发规则摘录

### Bug 修复纪律
- **同一个 Bug 修改不超过 2 次**：如果修了 2 次还没解决，**必须停止改代码**，转为仔细审查代码、分析根因、向用户说明真正原因，得到确认后才能动代码
- 禁止"试一试"式修复：每次改动前必须理解清楚问题的根本原因，不要猜测性地改代码

### 代码约定

**买家 App：**
- Repository 模式：`src/repos/` → 返回 `Result<T>` → 页面通过 React Query 调用
- 页面用 `<Screen>` 包裹，列表页实现三态（Skeleton/EmptyState/ErrorState）
- 样式用 `src/theme/` 设计令牌，主色调自然绿（#2E7D32）+ 科技蓝
- 文件名：组件 PascalCase，工具/常量 camelCase
- 代码注释使用中文

**管理后台：**
- 使用 ProTable / ProForm / ProLayout 覆盖管理界面
- `PermissionGate` 组件按权限控制 UI 显隐
- API 客户端统一 axios 实例，自动附加 admin JWT
- **🚫 禁止静态 `message` / `Modal.confirm` / `notification`**：`admin/src/main.tsx` 用 `<AntdApp>` 包裹整棵树，antd v5 的静态方法在此场景下会静默失效（点击无反应，toast 不弹）。**必须**在组件内通过 `const { message, modal, notification } = App.useApp();` 拿 hook 实例；`Modal.confirm(...)` → `modal.confirm(...)`；`<Modal>` JSX 组件可以正常用。反面案例：`bonus/vip-config.tsx` / `bonus/normal-config.tsx` 保存按钮无反应（2026-04-21 修复）

**卖家后台：**
- 使用 ProTable / ProForm / ProLayout 覆盖卖家管理界面（与管理后台同技术栈）
- API 客户端统一 axios 实例，自动附加 seller JWT
- 所有数据查询强制 `companyId` 过滤，确保多商户数据隔离
- **🚫 同样禁止静态 `message` / `Modal.confirm` / `notification`**：`seller/src/App.tsx` 同样用了 `<AntdApp>`（cc8146e），规则同上

**后端：**
- 管理端控制器用 `@Public()` 绕过全局买家 Guard，再显式 `@UseGuards(AdminAuthGuard, PermissionGuard)`
- 卖家端控制器用 `@Public()` 绕过全局买家 Guard，再显式 `@UseGuards(SellerAuthGuard, SellerRoleGuard)`
- 卖家端用 `@CurrentSeller()` 装饰器注入 `{ userId, companyId, staffId, role }`
- 写操作用 `@AuditLog()` 装饰器自动记录审计日志（before/after 快照）
- 超级管理员角色绕过所有权限检查

### 注意事项
- 支付通道按当前接入状态迭代：支付宝已接通；微信支付代码链路已接入但买家入口关闭；地图 SDK / AI 语音等第三方能力仍按占位或配置启用方式保留，不要删除

### 服务器部署架构（Node 直装 + PM2）
生产 + 测试服务器宿主机：**Alibaba Cloud Linux 3**（2026-04-18 由 CentOS 7 替换，原因：CentOS 7 EOL + glibc 2.17 太老导致现代 npm 包反复踩坑）。

宿主机直接运行：
- Nginx（反向代理 + SSL，宝塔管理）
- PostgreSQL 18（数据库，宝塔安装）
- Redis 7.x（队列/缓存，宝塔安装）
- Node 20 + PM2（NestJS 后端进程，NodeSource 官方源直装，glibc 无障碍）

**所有 npm 包用最新版本**，无需任何降级或兼容补丁。不再使用 Docker（业务 v1.0 未上线，无必要引入容器化复杂度）。

详细部署流程 + 换 OS 重建清单见 `docs/operations/阿里云部署.md`。
