# 爱买买 — 安全与并发一致性问题追踪

> 2026-12-19 起本文件转为历史记录：不再作为现行检查清单，也不要求每次改动对照或追加。现行自查要点见根目录 `REVIEW.md`「什么算出事」；下文“每次代码变更时必须对照检查”的要求随之失效。

## 2026-10-14 华海官网测算页访问保护

- 范围仅独立 `/jjxmx`：服务端密码校验、签名会话、HttpOnly/Secure/SameSite Cookie、同源 POST、原子限流、禁缓存和直接文件路径保护；凭据不提交。
- 未认证不下发测算内容；首次发布先安装门禁，再上传页面。缺凭据或页面返回 503，避免认证失败时回退为公开页面。
- 不写商城金额/库存/奖励/订单数据，Serializable、数据库 CAS、跨客户端 Token/OTP 和迁移要求不适用。公式计算只用于报价情景，效果需真实批次验证。

> 本文档记录所有时序安全、并发竞态、数据一致性相关问题及修复计划。
> 每次代码变更时必须对照检查，发现新问题需追加到本文档。

---

## 2026-05-10 售后链路收口安全检查

- **状态**: ✅ 已收口，待真机/沙箱联调验证
- **售后退款幂等**: 退款单号统一使用 `AS-${afterSaleId}`，创建与状态推进在 Serializable 事务内执行，seller/admin/timeout 均走统一 `AfterSaleRefundService`。
- **买家退货运费支付幂等**: 支付单号使用 `AS_SHIP_PAY_${afterSaleId}`，支付回调与主动查询复用同一校验路径，防止重复支付写回。
- **买家退货运费退款幂等**: 已支付退货运费在面单未揽收且售后关闭时使用 `AS_SHIP_REFUND_${afterSaleId}` 原路退回，先 CAS 置 `REFUNDING`，再写回 `REFUNDED/FAILED`。
- **退货面单幂等**: 买家退货面单使用 `AS_RETURN_${afterSaleId}`，重复生成返回既有面单，不重复向顺丰下单。
- **拒收回寄面单幂等**: 卖家拒收回寄面单使用 `AS_REJECT_RETURN_${afterSaleId}`，拒收回寄与仲裁路径分离，避免重复回寄。
- **退款双向一致性巡检**: 每日扫描 `Refund.afterSaleId` 与 `AfterSaleRequest.refundId` 的错链/孤儿/重复关系，发现异常写管理端告警，人工处理前不静默修正资金状态。

## 问题严重程度说明

| 级别 | 含义 | 要求 |
|------|------|------|
| 🔴 CRITICAL | 可直接导致资金损失或安全漏洞 | 上线前必须修复 |
| 🟠 HIGH | 可能导致数据不一致或用户体验严重受损 | 尽快修复 |
| 🟡 MEDIUM | 边界情况下的一致性风险 | 计划修复 |

---

## 🔴 CRITICAL 问题（6 个）

### S01: createFromCart 事务隔离级别不足
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `backend/src/modules/order/order.service.ts` — `createFromCart` 方法
- **问题**: 订单创建事务（含库存扣减、奖励核销、订单写入）使用默认 `READ COMMITTED` 隔离级别，而 `payOrder`、`batchPayOrders`、`cancelOrder` 均已使用 `Serializable`。这是整个系统最高频的关键操作，却用了最弱的隔离级别。
- **后果**: 奖励双重使用（S02）、库存超卖（S03）的根因。
- **修复内容**:
  1. `$transaction` 加上 `{ isolationLevel: Prisma.TransactionIsolationLevel.Serializable }`
  2. 添加序列化冲突重试逻辑（当前实现为最多 3 次尝试，指数退避 200ms/400ms）

### S02: 奖励（RewardLedger）可被并发双重使用
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `backend/src/modules/order/order.service.ts:429-466`
- **问题**: 两个并发订单请求使用同一 `rewardId`，在 READ COMMITTED 下两个事务都能读到 `status: 'AVAILABLE'`，CAS updateMany 都返回 `count=1`，同一奖励被两个订单各扣一次。
- **后果**: 平台直接亏钱——用户用一个 ¥50 奖励下两个订单，各减 ¥50。
- **修复内容**:
  1. 依赖 S01 修复（Serializable 隔离级别）
  2. 过期检查移入 `updateMany` 的 `where` 条件：`createdAt: { gte: thirtyDaysAgo }`
  3. 增加 `refId: null` 条件确保未被其他订单使用
  4. CAS 失败时给出精确错误提示（已被使用/已过期）

### S03: 库存超卖 — 无数据库层约束
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `backend/prisma/migrations/20260224_security_constraints/migration.sql`
- **问题**: 库存扣减用了 CAS（`stock >= quantity` 才扣），但 READ COMMITTED 下并发事务可读到相同旧值导致超扣。且数据库层没有 `CHECK (stock >= 0)` 约束作为最后防线。
- **后果**: 库存变为负数，用户下单成功但实际无货。
- **修复内容**:
  1. 依赖 S01 修复（Serializable 隔离级别）
  2. 添加数据库 CHECK 约束：`chk_product_sku_stock_non_negative CHECK (stock >= 0)`

### S04: 支付回调 Webhook 无 IP 白名单
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `backend/src/modules/payment/payment.controller.ts` + `backend/src/common/guards/webhook-ip.guard.ts`
- **问题**: `/payments/callback` 是 `@Public()` 端点，没有 IP 白名单限制。
- **后果**: 攻击者可伪造支付成功回调 → 0 元购。
- **修复内容**:
  1. 新建 `WebhookIpGuard`，支持 IP 精确匹配和 CIDR 匹配
  2. 生产环境未配置 `WEBHOOK_IP_WHITELIST` 时 fail-closed（拒绝所有请求）
  3. 签名验证已是 fail-closed（生产环境无 secret 返回 false）
  4. 环境变量：`WEBHOOK_IP_WHITELIST`（逗号分隔的 IP/CIDR 列表）

### S05: VIP 三叉树并发插入位置冲突
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `backend/src/modules/bonus/bonus.service.ts` + `backend/prisma/schema.prisma`
- **问题**: 新节点 `position` 使用内存中的 `parentNode.childrenCount`（旧值），两个并发插入会创建同一 position 的两个子节点。
- **后果**: VIP 树结构损坏，影响所有下游奖金分配。
- **修复内容**:
  1. `purchaseVip` 事务升级为 Serializable 隔离级别
  2. 改为先原子 increment `childrenCount`，再用 `updatedParent.childrenCount - 1` 作为 position
  3. 添加 `@@unique([parentId, position])` 唯一约束 + migration SQL

### S06: 订单自动取消与支付回调竞争
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `backend/src/modules/payment/payment.service.ts`
- **问题**: 订单自动取消定时器和支付回调之间存在竞争窗口。自动取消后支付回调到达，用户钱被扣但订单已取消。
- **后果**: 用户付了钱但订单被取消，需要手动退款。
- **修复内容**:
  1. 自动取消已有 Serializable + 支付状态检查（已实现）
  2. 支付回调侧：发现订单已 CANCELED 时自动创建退款申请（`Refund` 记录）
  3. 记录 `OrderStatusHistory` 标记自动退款

---

## 🟠 HIGH 问题（9 个）

### S07: OTP 验证码可被并发重复使用
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `backend/src/modules/auth/auth.service.ts` — `verifyCode` 方法
- **问题**: 验证码验证（`findFirst` 查未使用记录）和标记已使用（`update usedAt`）不在原子操作中。
- **修复内容**: 改用 CAS 模式 `updateMany({ where: { id, usedAt: null }, data: { usedAt: now } })`，检查 `count === 1` 才放行。
- **补充（2026-02-25）**: 卖家端验证码消费逻辑已对齐为 CAS；管理员端当前无 OTP 登录流程。

### S08: 奖金分配失败后无补偿机制
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `backend/src/modules/order/bonus-compensation.service.ts`（新建）
- **问题**: 确认收货后奖金分配是 fire-and-forget，3 次重试都失败后只写日志，用户永远拿不到奖金。
- **修复内容**:
  1. 新建 `BonusCompensationService`，每 30 分钟扫描死信记录
  2. 自动重新尝试分润分配
  3. 检查订单状态和已有分润记录，避免重复分配
  4. 注册到 `OrderModule`

### S09: 退款后奖金未回滚
- **状态**: ✅ 已修复（确认已存在）
- **文件**: `backend/src/modules/seller/refunds/seller-refunds.service.ts:232` + `backend/src/modules/admin/refunds/admin-refunds.service.ts:234`
- **问题**: 当订单已确认收货（奖金已分配），退款后已发放的奖金没有被回收。
- **确认**: 卖家端和管理端退款审批都已调用 `bonusAllocation.rollbackForOrder(order.id)`，回滚逻辑完整。

### S10: Token 刷新竞态条件
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `backend/src/modules/auth/auth.service.ts` — `refresh` 方法
- **问题**: 两个设备同时用同一 refreshToken 调用刷新，都通过验证并生成新 token。
- **修复内容**: 改用 `updateMany` CAS 原子撤销，`count === 0` 则拒绝，确保同一 refreshToken 只能刷新一次。
- **补充（2026-02-25）**: 卖家端与管理员端 refresh 逻辑已对齐为 CAS 语义（基于 `expiresAt` 原子失效）。

### S11: 前端购物车与服务端不同步
- **状态**: ✅ 已修复（2026-02-25 完成补齐）
- **文件**: `app/checkout.tsx`
- **问题**: 购物车是纯前端 Zustand 状态，商家下架商品/改价后购物车不会更新。用户到结算时才发现不一致。
- **修复内容**:
  1. 结算页已有 `previewOrder` 调用获取服务端最新价格
  2. 新增价格变更检测：比对 preview 返回的 `unitPrice` 与购物车的 `price`，差异时 toast 提示「部分商品价格已变更，请确认最新金额」
  3. 下架商品由 previewOrder 后端抛出 400 错误（后端侧已具备）
- **补齐（2026-02-25）**: `app/checkout.tsx` 已新增 `previewOrder` 失败时的显式 toast 提示（并做去重，避免重复弹出）。
- **补齐（2026-05-07）**: 商品/SKU 下架级联问题按 `docs/issues/app-tofix4.md` 修正：购物车项返回 `unavailableReason`，普通下架商品仍在结算 preview 硬拦截；下架奖品先识别为奖品后软排除到 `excludedItems[]`，并允许用户删除/清空时退出 stuck 状态。外审补强：软排除奖品写入 `CheckoutSession.bizMeta.excludedPrizeItems`，支付成功时一并删除 cartItem 并将对应 LotteryRecord 转 `EXPIRED`；孤立 prizeRecordId 视为不可用奖品。

### S12: 前端价格预览与实际下单不一致
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `app/checkout.tsx` + `src/repos/OrderRepo.ts` + `backend/src/modules/order/dto/create-order.dto.ts` + `backend/src/modules/order/order.service.ts`
- **问题**: `previewOrder` 展示的价格和 `createFromCart` 实际创建的价格之间没有锁定机制。商家在用户查看结算页时改价，用户看到 ¥100 但实际被收 ¥120。
- **修复内容**:
  1. `CreateOrderDto` 新增 `expectedTotal` 字段
  2. 前端提交订单时传入 `preview.summary.totalPayable` 作为 `expectedTotal`
  3. 后端 `createFromCart` 事务内先计算所有子订单实际合计，与 `expectedTotal` 比对
  4. 差异超过 ¥0.01 时拒绝下单，返回「价格已变更」错误提示新金额

### S22: 红包锁定与 CheckoutSession 创建非原子（v1.1 待重构）
- **状态**: ⏸️ **v1.0 决策延后**（2026-05-28 识别 + cron 缓解）
- **文件**: `backend/src/modules/order/checkout.service.ts:604-617` + `backend/src/modules/coupon/coupon.service.ts` (validateAndReserveCoupons)
- **问题**: 红包预留与订单 CheckoutSession 创建跨两个独立 Serializable 事务执行：
  1. 第一个事务（line 604）调 `couponService.validateAndReserveCoupons()` 把 `CouponInstance.status` CAS 改为 `RESERVED`
  2. 中间执行业务逻辑（计算订单金额等）
  3. 第二个事务（line 649）`prisma.$transaction()` 创建 CheckoutSession
  4. 第二个事务失败 → catch（line 792）释放红包；进程崩溃 → **僵尸 RESERVED 记录**
- **设计意图**：红包预留应该与订单链路原子绑定，违反则有 race window 暴露在 ACID 之外
- **v1.0 缓解措施**：2026-05-28 在 `coupon.service.ts` 加 `cronRecoverStuckReservations`（每 5 min 扫 `status=RESERVED AND updatedAt < now-10min`，按关联 Order 状态自动 confirm/release），把僵尸记录恢复时间从"永久卡死"压到"最多 15 分钟内自动恢复"。
- **剩余风险**（cron 缓解后还有的）：
  1. 中间 race window 期间，并发用户看到 RESERVED 红包不可领（**几百毫秒级，UX 影响微乎其微**）
  2. 架构上违反"红包预留必须在订单链路内"原则（**代码 smell，非业务 bug**）
- **v1.1 重构方案**: 把 `validateAndReserveCoupons` 改成接受 `tx` 参数，或在 `checkout.service.ts` inline coupon CAS 直接写进 session 事务。**触及资金核心路径，重构有回归风险，先在 v1.1 集中处理。**
- **决策记录**: 2026-05-28 用户明确选择 v1.0 跳过重构（cron 已缓解 + 改动风险大于收益）

### S21: 顺丰沙箱旧路由事件污染当前订单状态
- **状态**: ✅ 已修复（2026-05-08）
- **文件**: `backend/src/modules/shipment/shipment.service.ts` + `backend/src/modules/shipment/sf-express.service.ts`
- **问题**: 顺丰沙箱「全流程调测」会把早于当前面单生成时间的历史路由样例一并推送或查询返回；其中包含已签收/已放门口等终态文案时，当前订单可能被错误推进到 `DELIVERED`，并开始退货窗口倒计时。
- **修复内容**:
  1. `handleCallback()` / `queryTracking()` 按 `Shipment.shippedAt ?? Shipment.createdAt - 1h` 过滤旧路由事件，全旧事件批次直接跳过状态更新和轨迹写入；选 `shippedAt` 优先是因为它是真正的"发货时刻"，与"发货前的事件不可信"的语义对齐
  2. 丢弃旧事件后不再信任原始 `DELIVERED/EXCEPTION` 终态，避免旧终态污染当前状态机
  3. OrderState 仅作为调度补充事件，保持 `SHIPPED`，不推进为运输中或已送达；常见 SF 黑话文案规范化（调度失败/等待 → 等待调度、调度成功/收派员信息 → 已派单 等）
  4. 状态更新仍在 Serializable 事务内执行，Order `SHIPPED → DELIVERED` 保持 CAS 来源状态限制
  5. **窗口期保护**（审计 HIGH）：`Shipment.status='INIT' && shippedAt=null` 时（卖家已生成面单但未点确认发货），SF 推真实路由仅写轨迹不推进 Shipment/Order，防止抢跑 `seller-orders.service.ts:321` 的 CAS where status=INIT 卡死卖家发货

---

## 🟡 MEDIUM 问题（9 个）

### S13: Serializable 事务无重试逻辑
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `backend/src/modules/order/order.service.ts`
- **问题**: 使用 Serializable 隔离级别但没有序列化冲突重试。
- **修复内容**:
  1. `createFromCart` 添加指数退避重试（当前实现为最多 3 次尝试）
  2. `payOrder` 序列化冲突转为友好错误提示

### S14: 支付无真正幂等键
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `backend/src/modules/order/order.service.ts` — `payOrder` 方法
- **问题**: `merchantOrderNo` 用随机 UUID 生成，不基于业务语义。
- **修复内容**:
  1. 改为 `hash(orderId + amount + channel)` 生成 merchantOrderNo
  2. 事务前先查已有 Payment，命中则直接返回（真正幂等）

### S15: 拆单幂等键不完整
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `backend/src/modules/order/order.service.ts`
- **问题**: 多商户拆单的幂等键用 `${key}:${companyId}` 拼接。如果重试时 companyGroups 因商品变动而改变，幂等键不匹配可能导致部分重复创建。
- **修复内容**:
  1. 幂等键改为 `${idempotencyKey}:${cartContentHash}:${idx}` 格式
  2. `cartContentHash` = `SHA-256(sorted(skuId:quantity))` 的前 16 位
  3. 子订单用序号 `idx` 而非 `companyId`，不受商户归属变动影响
  4. 查找关联子订单改用 `startsWith` 前缀匹配

### S16: 奖励过期检查顺序错误
- **状态**: ✅ 已修复（2026-02-24，随 S02 一起修复）
- **文件**: `backend/src/modules/order/order.service.ts`
- **问题**: 先将奖励状态改为 VOIDED，再检查是否过期。
- **修复内容**: 过期条件 `createdAt: { gte: thirtyDaysAgo }` 已加入 `updateMany` 的 `where` 子句。

### S17: 奖金账户余额可能出现负数
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `backend/prisma/migrations/20260224_security_constraints/migration.sql`
- **问题**: 退款回滚扣减奖金余额时没检查 `balance >= amount`，理论上可出现负余额。
- **修复内容**: 添加数据库 CHECK 约束 `chk_reward_account_balance_non_negative CHECK (balance >= 0)`

### S18: 奖金 Ledger 无状态机校验
- **状态**: ✅ 已修复（2026-02-25 补齐）
- **文件**: 多处 `rewardLedger.updateMany` 调用
- **问题**: 状态转换没有集中式合法性校验。
- **复核发现（2026-02-25）**:
  1. `backend/src/modules/bonus/engine/bonus-allocation.service.ts` 批量作废未限定来源状态
  2. `backend/src/modules/bonus/engine/vip-upstream.service.ts` 批量释放未限定 `FROZEN → AVAILABLE`
- **修复内容（2026-02-25）**:
  1. 为 `updateMany` 增加来源状态条件（`AVAILABLE/FROZEN → VOIDED`、`FROZEN/FREEZE → AVAILABLE/RELEASE`）
  2. 退款回滚中将 `WITHDRAWN` 流水保留为 `WITHDRAWN`，记录日志等待后续追缴流程处理（不再直接改写状态）
- **后续建议**: 抽象统一的 Ledger 状态机封装，避免散落更新。

### S19: 退款数量未在事务内二次校验
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `backend/src/modules/order/order.service.ts` — `applyAfterSale` 方法
- **问题**: 退款商品数量校验在事务外进行。两个并发退款可能各自通过校验，导致总退款数量超过购买数量。
- **修复内容**: 事务内查询 `RefundItem` 累计退款数量，校验 `alreadyRefunded + newQuantity <= purchasedQuantity`。

### S20: 运费硬编码
- **状态**: ✅ 已修复（2026-02-24）
- **文件**: `backend/src/modules/order/order.service.ts`
- **问题**: `>=99 免运费，否则 8 元` 写死在代码里，没走 ShippingTemplate 配置。
- **修复内容**:
  1. 新增 `calculateShippingFee(companyId, goodsAmount, tx?)` 私有方法
  2. 查询商户的 `ShippingTemplate`，从 `rules` JSON 提取 `freeThreshold` 和 `baseFee`
  3. 无模板或查询失败时 fallback 到默认值（满 99 免运费，基础运费 8 元）
  4. `previewOrder` 和 `createFromCart` 均调用该方法

### S21: 发票 Provider 预占期间管理端可覆盖状态
- **状态**: ✅ 已修复（2026-05-15）
- **文件**:
  - `backend/src/modules/admin/invoices/admin-invoices.service.ts`
  - `backend/src/modules/admin/invoices/admin-invoices.controller.ts`
  - `admin/src/pages/invoices/index.tsx`
  - `admin/src/pages/invoices/detail.tsx`
- **问题**: 自动/Mock 开票先 CAS 预占 `providerRequestId` 再事务外调用 Provider。预占成功后、Provider finalize 前，管理端“标记失败”或“人工开票”原本只校验 `status=REQUESTED`，可能覆盖飞行中的 Provider 调用，导致上游已开票但本地状态被改写。
- **修复内容**:
  1. `failInvoice()` 和手工开票 CAS 均增加 `providerRequestId: null`，预检时对开票中记录返回冲突。
  2. 新增 `resetProviderReservation()`，仅允许超过保护窗口的 `REQUESTED + providerRequestId` 记录被管理员审计重置。
  3. 管理端读权限只返回脱敏抬头和开票快照，完整电话、邮箱、银行账号、地址等仅对 `invoices:issue` / 超管返回。
  4. 管理后台将 `REQUESTED + providerRequestId` 显示为“开票中”，隐藏普通开票/失败操作，仅保留重置入口。
  5. 手工开票 `pdfUrl` 增加平台上传 / OSS URL 白名单校验，避免任意外部链接写入发票记录。

### S23: 退款补偿双调度同秒撞车（write conflict / deadlock）+ 永久失败退款无终态
- **状态**: ⏳ 未修复（2026-05-30 发现于 staging，按决策「先跑通微信联调、回头单独修」暂缓）
- **文件**:
  - `backend/src/modules/after-sale/after-sale-timeout.service.ts:784`（`retryStaleRefunds`，`@Cron('0 */10 * * * *')`）
  - `backend/src/modules/payment/payment.service.ts:939`（`retryStaleAutoRefunds`，`@Cron('0 */10 * * * *')`）
  - 撞点：`backend/src/modules/after-sale/after-sale-refund.service.ts:588`（`acquireProviderRetryLeaseInTx` 内 `tx.refund.updateMany` FAILED→REFUNDING）
- **问题**:
  1. **双调度同秒撞车**：两个退款补偿 cron 都是 `0 */10 * * * *`（每 10 分钟同一秒触发），且都扫同一批 `status ∈ {FAILED, REFUNDING}` 的退款。同一笔退款被两者同时领取时，Serializable 隔离下 Postgres 判一方 `Transaction failed due to a write conflict or a deadlock`，该轮该方回滚。数据安全 ✅（不会重复退款），但报 ERROR 刷日志。
  2. **永久失败退款无终态/无重试上限**：staging 上 `afterSaleId=cmp05l40b002et7sh6hwts53a` 的退款因底层支付宝交易不存在（`ACQ.TRADE_NOT_EXIST`）永远退不成功，一直停在 FAILED，于是两个 cron 每 10 分钟反复重试 + 反复撞车，日志无限刷。
- **影响**: 数据无损（Serializable 阻止了重复退款），但：① 日志被 deadlock + 退款失败刷屏，掩盖真问题；② 永久失败的退款无 max-retry / 终态，补偿任务永不收敛；③ 双调度对同批退款冗余加锁，徒增锁竞争。
- **建议修复（方向，待确认）**:
  1. **单一所有权**：退款重试只归一个 cron（建议留 `PaymentService.retryStaleAutoRefunds`），`AfterSaleTimeoutService` 不再直接重试退款；或两者错峰（不同秒/分）。
  2. **序列化失败视为可重试信号**：`acquireProviderRetryLeaseInTx` 捕获 write-conflict/deadlock 时按「本轮跳过、下轮再来」处理（warn 而非 error），参考 S13。
  3. **失败上限 + 终态**：自动退款补偿加最大重试次数 / 指数退避，超限翻 FAILED 终态并告警转人工，避免 `ACQ.TRADE_NOT_EXIST` 这类永不成功的单子无限刷。
  4. **清 staging 脏数据**：把 `cmp05l40b002et7sh6hwts53a` 那笔退款手动置终态，立刻止血日志（治标）。
- **关联**: S13（Serializable 事务无重试逻辑）、S19（退款数量未在事务内二次校验）

---

### S24. 售后 REFUNDING 手动重试可能重新发起渠道退款（2026-06-01 新增，已修复）
- **级别**: 🟠 HIGH
- **状态**: ✅ 已修复
- **范围**: 售后退款重试 / 管理后台售后列表 / 微信退款 pending 闭环
- **发现**: 管理后台允许 `Refund.status=REFUNDING` 的售后退款点击“重试”。旧逻辑在 `AfterSaleRefundService.retryRefund()` 中先调用 `PaymentService.reconcileWechatRefundBeforeRetry()`，但当该方法返回 `false`（例如非微信渠道或无法进入微信查单路径）时会继续调用 `initiateRefund()`。如果渠道退款实际仍在 pending，只是本次查单未闭环，存在重复发起渠道退款的资金风险。
- **修复**:
  1. `REFUNDING` 退款重试路径改为**只查单、不重发**：调用 `reconcileWechatRefundBeforeRetry()` 后立即返回，不再落到 `initiateRefund()`。
  2. 微信 pending 售后退款新增 15s / 45s / 90s 短延迟查单，缩短“渠道已成功但业务仍显示退款中”的窗口；查单仍复用既有金额校验和 `handleRefundSuccess()` 闭环。
  3. 管理后台把 `REFUNDING` 操作文案从“重试”改为“查单”，确认弹窗明确“不重新发起退款”；`FAILED` 才保留“重试”语义。
  4. 新增单测锁定：`REFUNDING` reconcile 未处理时不得调用 `initiateRefund()`；pending 后短延迟查单不得重复发起退款。
- **验证**: `npm test -- after-sale-refund.service.spec.ts --runInBand` 通过；`npx prisma validate` 通过；后端 build 通过。

---

## 修复统计

| 级别 | 总数 | 已修复 | 未修复 |
|------|------|--------|--------|
| 🔴 CRITICAL | 6 | 6 | 0 |
| 🟠 HIGH | 9 | 8 | 1 ⏸️ |
| 🟡 MEDIUM | 9 | 8 | 1 ⏳ |
| **合计** | **24** | **22** | **2** |

⏸️ S22（红包锁定 atomicity）v1.0 决策延后到 v1.1，cron 已缓解实际影响，详见对应条目。
⏳ S23（退款补偿双调度撞车 + 永久失败退款无终态）2026-05-30 发现于 staging，按「先跑通微信联调、回头单独修」决策暂缓；数据无损（Serializable 阻止重复退款），主要是日志刷屏 + 永久失败退款不收敛。

原 22 个安全问题中 21 个已修复、S22 延后至 v1.1；2026-05-30 新增 S23 待修；2026-06-01 新增 S24 并已修复（详见条目）。

---

## 2026-07-10 客服实时会话安全与一致性检查

| 编号 | 风险 | 级别 | 修复/边界 | 状态 |
|------|------|------|-----------|------|
| CS01 | Socket 只验 JWT 签名，注销会话、禁用账号或撤销权限后仍可保持客服连接 | 🟠 HIGH | 新增 `CsSocketAuthService`，握手成功前校验账号与有效登录会话；加入/发送/会话变更前再次查库。管理员角色和 `cs:read/cs:manage` 不信任 JWT 旧值；撤销管理权限时立即退回已占会话，只读管理员不进入可分配坐席池 | ✅ 已修复 |
| CS02 | 关闭、转接、定时清理并发时可能重复释放席位，或把已关闭会话重新改回处理中 | 🟠 HIGH | 工单+转排队、坐席名额+会话归属、手动接入+容量、释放/断线+后续副作用均事务化；关闭与清理使用行锁/来源状态 CAS；AI 回复在行锁内校验后落库；重复关闭幂等返回 | ✅ 已修复 |
| CS03 | 同一管理员开多个标签页时，一个标签页断开会把另一个标签页仍在处理的会话退回排队 | 🟠 HIGH | 单进程内按管理员跟踪全部 Socket ID，仅最后一个连接断开并超过 30 秒宽限期后执行离线回收 | ✅ 已修复 |
| CS04 | 多进程部署时管理员连接计数和 30 秒断线定时器仍是进程内状态 | 🟡 MEDIUM | 当前生产为单 PM2 进程，现状安全；扩容到 PM2 cluster/多实例前必须把管理员连接计数和断线租约迁移到 Redis/数据库。Socket.IO Redis Adapter 只同步房间事件，不能替代共享 presence/租约 | ✅ 当前部署边界已确认 |

---

## 安全检查清单

> **每次代码变更时，对照以下清单检查是否引入新的安全问题：**

### 并发安全
- [ ] 涉及金额计算的事务是否使用 Serializable 隔离级别？
- [ ] CAS 操作（updateMany + count 检查）是否在事务内？
- [ ] 是否有 TOCTOU（Time-of-Check to Time-of-Use）漏洞？
- [ ] 关键资源（库存、余额、奖励）是否有数据库层约束（CHECK / UNIQUE）？

### 幂等性
- [ ] 接口重复调用是否安全（返回已有结果而非重复执行）？
- [ ] 幂等键是否基于业务语义而非随机值？

### 状态机
- [ ] 状态转换是否受限于合法路径？（不能从任意状态跳到任意状态）
- [ ] 并发状态变更是否用 CAS 保护？（where 条件含来源状态）

### 前后端一致性
- [ ] 前端展示的金额/库存是否在提交前与后端重新校验？
- [ ] 前端传入的价格/数量是否被后端忽略并重新计算？

### 认证安全
- [ ] Token/OTP 的消费操作是否原子性？
- [ ] 买家端 / 卖家端 / 管理端是否都做到一致的 Token 刷新与 OTP CAS 语义？
- [ ] 公开端点（@Public）是否有额外的安全防护（IP 白名单、签名验证）？

---

## 2026-07-28 全平台订单队列奖励资金安全检查

| 编号 | 风险 | 级别 | 修复/边界 | 状态 |
|---|---|---|---|---|
| QR01 | 并发确认收货导致位置顺序重复、超发或平台重复扣减 | 🔴 CRITICAL | 队列分配与现有树/平台分割在同一 Serializable 事务；全平台 advisory xact lock 固定顺序；序列化冲突最多 3 次；位置 sequence 唯一、订单状态和全部幂等键唯一 | ✅ 已检查 |
| QR02 | 浮点误差导致红包总额大于利润预算 | 🔴 HIGH | 计算器统一使用整数分；名义预算取 `min(利润×比例, 平台利润份额)`；实际发放额才从平台分成扣除；分币尾差使用可重放轮换，测试断言资金守恒 | ✅ 已检查 |
| QR03 | 同一大单拆成多个位置后突破订单支付金额上限 | 🔴 HIGH | 所有位置以 `orderStateId` 共享物理订单上限；分配器校验同一封顶组剩余额度一致；账户、订单累计和分配流水同事务更新 | ✅ 已检查 |
| QR04 | 只按来源订单退款，遗漏该订单历史位置收到的红包 | 🔴 HIGH | 售后成功按 `sourceOrderId OR beneficiaryPositionOrderId` 双向查询；内部待结算/可用记录、队列账户、订单累计、位置状态和平台回收同一 Serializable 事务 CAS 更新 | ✅ 已检查 |
| QR05 | 内部待结算记录被提前放入用户钱包 | 🔴 HIGH | 确认收货仅写内部 distribution 和订单封顶占用，不创建 RewardAccount/RewardLedger；专用释放同时校验来源与受益订单均已收货、两个售后窗口都结束且没有进行中/成功售后，缺失窗口 fail-closed，通过后才原子创建 AVAILABLE 钱包流水 | ✅ 已检查 |
| QR06 | 到账通知/响铃重复或单页截断导致漏响 | 🟠 MEDIUM | 每笔实际到账在释放事务内使用 distribution 幂等键写统一持久化通知 outbox；App 用 `createdAt + id` 复合游标分页追赶全部新队列消息，同一消息成功播放后才推进游标 | ✅ 已检查 |
| QR07 | 新队列记录误让旧树补偿任务认为分润已完成 | 🟠 MEDIUM | 补偿任务判断已有收货分润时显式排除 `GLOBAL_QUEUE`；队列重复执行自身幂等，不会阻断普通/VIP树补偿 | ✅ 已检查 |
| QR08 | 配置比例把平台利润扣成负数，或管理员保存前看不到队列叠加后的真实利润影响 | 🔴 HIGH | 单项允许 1%–100%；配置快照最终态校验队列比例不得超过普通与 VIP 平台比例；利润安全预览把启用的队列比例纳入所有买家/推荐人组合。平均分配模式会用已保存值补齐未挂载的正态随机字段，避免候选预检永久停在 saved；预检未完成、失败或不安全时禁用保存并显示原因；后端 Serializable 校验继续作为不可绕过的最终闸门 | ✅ 已检查 |
| QR09 | 队列积压时一次新位置奖励并推进全部历史位置 | 🔴 CRITICAL | 历史位置查询按全局 `sequence ASC, id ASC` 固定排序并强制 `take=N-1`；同一物理订单位置仍互不奖励、互不推进，窗口完成后才按 FIFO 取下一批；回归测试覆盖 `N=3` 时只推进最前 2 位 | ✅ 已修复 |
| QR10 | 拆单单元过小导致单订单生成海量位置、事务和通知失控 | 🔴 HIGH | 新增 `QUEUE_MAX_POSITIONS_PER_ORDER`，默认 100、后台限制 1–500；位置数、预算切分和订单规则快照使用同一上限，避免只限制展示而未限制资金计算 | ✅ 已修复 |
| QR11 | 连续部分退款或可用余额不足时重复计算平台回流、阻断售后 | 🔴 CRITICAL | 分配记录保存实际回收额、平台累计回流额和累计剩余利润比例；后续退款只记目标差额且以 refundId 幂等。钱包余额不足、已提现或提现处理中均不阻断退款；能回收多少记多少，剩余进入可审计追偿 | ✅ 已修复 |
| QR12 | 提现处理中退款后，付款失败退回用户造成追偿资金再次可提 | 🔴 CRITICAL | 追偿记录关联处理中 withdrawal；付款失败时先用冻结款偿还队列追偿，只把剩余金额恢复余额；付款成功保留欠款。后续提现先从队列可用额中预留所有 `RETURN_FROZEN` 未偿债务 | ✅ 已修复 |
| QR13 | 注销时先清空钱包再作废队列奖励，导致资产无去向或误撤来源奖励 | 🔴 HIGH | 注销事务先按“受益人维度”作废该用户收到的队列奖励，不撤销其历史订单发给其他用户的奖励；再将剩余账户余额全额归平台并清零，使用 Serializable 和幂等流水 | ✅ 已修复 |
| QR14 | 释放任务固定扫描第一页，失败或未到期记录长期饿死后续记录 | 🔴 HIGH | 释放器采用稳定 `updatedAt + id` 游标多批次扫描；延后和失败记录会 touch 到队尾，单轮有明确时间预算，失败不阻塞后续记录，重复运行仍由状态 CAS 和唯一幂等键保护 | ✅ 已修复 |
| QR15 | 只看天数售后窗口，生鲜小时窗口更长时提前到账 | 🔴 HIGH | 手动确认、自动确认和两条物流签收路径统一取 `RETURN_WINDOW_DAYS`、`NORMAL_RETURN_DAYS`、`FRESH_RETURN_HOURS` 的最长毫秒值生成保护截止时间；配置校验拒绝无效窗口 | ✅ 已修复 |
| QR16 | 状态页/到账铃声分页不稳定，软删除消息重新响或失败 outbox 永久丢失 | 🟠 MEDIUM | 状态页按位置 `sequence + id` 稳定游标，App 无限分页；铃声按 `createdAt + id` 追赶且排除 `deletedAt`；通知调度器会重驱到期 FAILED outbox，每笔成功播放后才推进本地游标 | ✅ 已修复 |
| QR17 | 未偿队列追偿只在提现校验扣除，钱包仍显示为可提现 | 🔴 HIGH | 提取整数分追偿汇总函数；钱包、队列状态接口和提现分账统一扣除 `GLOBAL_QUEUE_VOID` 未偿额，避免用户看到或再次申请实际上已被预留的余额 | ✅ 已修复 |
| QR18 | 首次铃声游标使用设备时间，设备时钟偏快会永久漏报 | 🟠 MEDIUM | 新增服务端铃声基线接口；首次启用读取服务端最后一条已持久化消息或 epoch，App 不再以设备当前时间建游标 | ✅ 已修复 |
| QR19 | 老 FAILED 通知长期占满批次，或保留配额后批次容量闲置 | 🟠 MEDIUM | 新通知/崩溃恢复记录优先，FAILED 最多预留 10% 配额；主队列不足时再用其余 FAILED 候选补满批次，单条批次不会让毒消息饿死新通知 | ✅ 已修复 |
| QR20 | 利润规则快照损坏时仍以零资金推进队列，挤出正常位置 | 🔴 HIGH | 只有“缺少成本”允许可信零资金入队；买家路径、七分比例或直推快照不完整以及金额守恒异常全部 fail-closed，不建位置也不推进队列 | ✅ 已修复 |
| QR21 | 队列改造顺带给旧普通/VIP树生成新追偿债务，但旧钱包/提现不识别 | 🔴 HIGH | 旧树恢复原有严格回收语义；队列按账户类型和 scheme 独立查询、作废与追偿，禁止新规则改变普通树、VIP树和直推奖励的资金行为 | ✅ 已修复 |
| QR22 | 绕过管理页面可在没有生效时间时直接开启队列，或手工数据突破追偿上限 | 🔴 HIGH | 快照保存与运行时读取均要求启用状态必须有合法生效时间；迁移增加 `recoveredAmount ≤ amount`、`platformReturnedAmount ≤ recoveredAmount` 数据库 CHECK | ✅ 已修复 |
| QR23 | `N=100` 且单单 500 位置的极端组合导致 Serializable 事务耗时过长 | 🟠 MEDIUM | 代码设置单笔位置硬上限和 30 秒资金/售后事务超时，默认保持关闭；合并不等于启用，Staging 必须以后台允许的极端参数完成数据库负载测试后才能灰度 | ⏳ 待 Staging 压测 |
| QR24 | 平均分配模式隐藏正态参数后，预检虽通过但最终保存把隐藏字段作为空值提交 | 🟠 MEDIUM | `validateFields` 后使用与候选预检相同的补值函数，以当前已保存参数补齐未挂载字段；只提交完整、已验证的 10 参数快照，后端 Serializable 利润安全校验保持不变 | ✅ 已修复 |

---

## 普通用户系统改造 — 新增安全检查项

> 以下为 plan-treeforuser.md Phase A-G 引入的新安全风险点，需在各 Phase 实施时逐项检查。

| 编号 | 风险 | 级别 | 说明 | 状态 |
|------|------|------|------|------|
| N01 | 普通树并发插入 | 🔴 HIGH | 轮询平衡插入时多用户争抢同一位置，需 Serializable + @@unique([parentId, position]) + P2034 重试 | ⬜ Phase B |
| N02 | 冻结奖励双重释放 | 🔴 HIGH | 消费解锁与 Cron 过期并发时可能重复操作余额，需 CAS + Serializable | ⬜ Phase B |
| N03 | 冻结奖励过期与释放竞态 | 🟡 MEDIUM | Cron 过期和用户消费解锁同时发生，需确保只有一个操作成功 | ⬜ Phase B |
| N04 | 抽奖防刷 | 🟡 MEDIUM | 时区处理（统一 UTC+8）、@@unique([userId, drawDate]) + IP 限制 | ⬜ Phase C |
| N05 | 奖品超发 | 🔴 HIGH | dailyLimit/totalLimit 原子检查，wonCount 并发递增需 CAS 保护 | ⬜ Phase C |
| N06 | 换货申请重复提交 | 🟡 LOW | 同一订单/商品项的换货申请幂等校验 | ⬜ Phase E |
| N07 | 自动定价绕过 | 🟡 MEDIUM | 后端强制校验 price = cost × markupRate，拒绝前端传入的 price | ⬜ Phase D |

---

## 2026-05-25 账号身份绑定（方案 A）安全检查

| 编号 | 风险 | 级别 | 说明 | 状态 |
|------|------|------|------|------|
| B01 | **AuthIdentity 唯一约束在 NULL 上失效** | 🟠 HIGH | Schema `@@unique([provider, identifier, appId])` 在 `appId=null` 时 PostgreSQL `NULLS DISTINCT` 让两条 `(WECHAT, openId, NULL)` 不冲突，P2002 不触发。当前所有微信身份 `appId=null`，意味着登录注册/绑定的 schema 层防并发是**纸面约束**。本次 `bindPhone`/`bindWechat` 已用 Serializable 事务在应用层兜底，但根治需改 migration（候选：`@@unique([provider, identifier])` 移除 appId、或 partial index `WHERE appId IS NULL` 等价处理）。**注意：修这个 schema 会影响 `loginWithWeChat`、`register`、`loginByPhone` 的并发行为，需要整组回归** | ⬜ 单独开 PR |
| B02 | 绑定身份成功后不清 session | 🟡 LOW | 与卖家端 `changePhone` 不同：本次是**新增身份**而非修改现有身份，当前 session 应保持有效。已在代码注释中说明决策。无需修复，仅记录避免后续误改 | ✅ 设计内 |
| B03 | sendBindPhoneCode 不应泄露占用信息 | 🟠 HIGH | 发码端点若预检"目标号已被占"并拒绝，会成为攻击者枚举注册号的渠道。已修：sendBindPhoneCode 只检查当前账号是否已绑，占用判断推迟到 bindPhone（OTP 消费后） | ✅ 已修 |

---

## 2026-06-04 账号注销（即时）分润资金安全（Task 5）

| 编号 | 风险 | 级别 | 说明 | 状态 |
|------|------|------|------|------|
| D01 | **分润上溯/直推给已注销用户入账** | 🔴 CRITICAL | 即时注销后用户节点保留在 VIP/普通树里（不剔除、不重排）。若不拦截，下游订单的分润上溯或历史下级购买 VIP 的直推奖励会写进已注销用户的 RewardAccount，事实上把"已清零归平台"的资产又发回去。已修：`vip-upstream` / `normal-upstream` / `normal-broadcast` 入账前调用 `resolveActiveRewardRecipient(tx, userId)`；`BonusService.grantVipReferralBonus()` 也在同一 Serializable 激活事务内读取推荐人 `User.status`/`deletionExecutedAt`。为 null 则走平台留存通道，绝不碰已注销用户账户。 | ✅ 已修 |
| D02 | 已注销份额/遗留流水导致利润或资产复活 | 🔴 HIGH | 跳过注销用户份额若丢失，则 100% 利润分配出现缺口；注销前已有 `AVAILABLE/FROZEN/RETURN_FROZEN` ledger 若继续保留，后续 cron/退款状态机可能把资产转回账号。已修：跳过份额全额进入 PLATFORM_PROFIT 留存账户并写可审计 ledger；注销事务内将该用户既有可逆 RewardLedger 统一置为 `VOIDED/VOID`，再清零 RewardAccount，防止 `freeze-expire`/退款回滚继续处理。单测覆盖守恒、直推归平台、旧 ledger 作废断言。 | ✅ 已修 |
| D03 | 遗留 NORMAL_BROADCAST 队列残留注销受益人 | 🟡 LOW | `NORMAL_BROADCAST` 仅对迁移日期（2026-02-28）前旧订单生效，新订单不再进入；但桶队列里仍可能残留已注销用户。已补强：广播循环内对每位受益人 `resolveActiveRewardRecipient`，注销者其单笔份额（含 remainder 仍按原规则归最后一位）路由到平台 `creditToPlatform(variant='DELETED_BENEFICIARY')`，`totalDistributed` 照计，守恒不变 | ✅ 已修 |
| D04 | 注销成功后 App 残留请求 403 不自动登出 | 🟡 LOW | 已修：`app/me/deletion.tsx` 在 execute 成功后立即调用 `logoutAndClearClientState()` 并 `router.replace('/(tabs)/home')`，不再等待用户点击成功页按钮；仍不在 `ApiClient` 做全局 403 登出，避免误伤正常权限 403。 | ✅ 已修 |
| D05 | 地址软删 `deletedAt` 过滤靠人工逐查询添加 | 🟡 LOW | 现状：`address.service.ts` 全部 17 处面向用户查询均已加 `deletedAt: null`（已审查确认无遗漏）。隐患：Prisma 无全局 soft-delete where 约束，未来新增地址查询易漏过滤导致读到已注销用户的已删地址。建议：PR 检查项/封装统一查询 helper | ⏳ 待办（防护） |

---

## 2026-07-03 VIP 直推佣金资金安全

| 编号 | 风险 | 级别 | 说明 | 状态 |
|------|------|------|------|------|
| VDR01 | VIP直推佣金提前释放或重复释放 | 🔴 HIGH | `VIP_DIRECT_REFERRAL` 在普通商品支付成功时立即进入推荐人钱包，但必须保持 `FROZEN` 到确认收货后售后期结束；确认收货本身不释放。`VIP_DIRECT_REFERRAL` 冻结流水必须排除在通用冻结过期Cron之外，只能由“收货 + 售后期结束 + 无有效/成功售后”的专用逻辑释放；取消、退款、退货或换货成功必须在 Serializable 事务内作废或扣回。 | ✅ 已修 |
| VDR02 | 直推佣金变成平台额外补贴 | 🟠 HIGH | `VIP_DIRECT_REFERRAL_PERCENT` 必须纳入VIP七分比例合计校验，七项总和必须等于100%；生产兼容默认50/30/0/10/2/2/6，运营推荐模板50/25/5/10/2/2/6，直推佣金从原利润比例中拆出，不额外增加平台支出。 | ✅ 已修 |
| VDR03 | 普通直推佣金重复入账或提前释放 | 🔴 HIGH | `NORMAL_DIRECT_REFERRAL` 从普通七分比例中拆出后，必须在普通商品支付成功时按直推关系单独冻结；没有有效邀请人时用 `NORMAL_DIRECT_REFERRAL_PLATFORM` 明确路由平台。普通树确认收货拆账不能再创建 `NORMAL_DIRECT_REFERRAL_HOLDING`，否则会和支付时直推流水重复；通用冻结过期 Cron 必须排除 `NORMAL_DIRECT_REFERRAL`，避免绕过售后期专用释放条件。 | ✅ 已修 |
| VDR04 | 统一推荐关系改造误删付费 VIP 礼包一次性推荐奖 | 🔴 HIGH | 2026-07-05 为避免“累计消费自动升级 VIP”发一次性推荐奖时，错误地从 `activateVipAfterPayment()` 删除了付费 `VIP_PACKAGE` 的授奖调用，而持续直推佣金又只处理 `NORMAL_GOODS`，形成资金断档。2026-07-10 已恢复：有效 VIP 推荐人按 `VipPurchase` 金额/比例快照在原 Serializable 激活事务内立即获得 `VIP_REFERRAL`；激活 CAS 负责主幂等，授奖函数再按 `refType=VIP_REFERRAL + refId=VipPurchase.id` 防御性查重；自动升级路径继续不发一次性奖。 | ✅ 已修 |

---

## 2026-06-14 数字资产累计消费资金安全检查

| 编号 | 风险 | 级别 | 说明 | 状态 |
|------|------|------|------|------|
| DA01 | 累计消费重复入账或扣成负数 | 🔴 HIGH | 数字资产账户写入统一收口到 `DigitalAssetService`；所有 credit/debit/adjust/backfill 写入均在 Serializable 事务内完成；`DigitalAssetLedger.idempotencyKey` 唯一约束保证重复确认收货、重复退款通知和重复回填不会重复变更账户；扣回和负向调整会检查 `cumulativeSpendAmount - amount >= 0`。 | ✅ 已检查 |
| DA02 | 订单/退款主链路被数字资产失败阻断 | 🟠 MEDIUM | 确认收货、自动确认收货、售后退款成功和未发货取消退款成功后异步调用数字资产记账；记账失败不回滚订单/退款终态，避免衍生资产系统影响履约和资金退款主链路。退款已成功但数字资产扣回失败时写 `DigitalAssetRefundReversalFailure`，cron 每 10 分钟按 `refundId` 重试同一个幂等 `reverseRefund()`；成功标记 `RESOLVED`，连续失败超限标记 `FAILED` 转人工核查。 | ✅ 已检查 |
| DA03 | 后台人工调整滥用 | 🔴 HIGH | 调整接口要求 `digital_assets:adjust` 权限，并额外校验管理员角色名为“超级管理员”；所有调整写 `DigitalAssetLedger`，带 `adminUserId`、description 和 `AdminAuditLog`，禁止直接改账户值。 | ✅ 已检查 |
| DA04 | 未来股权/期权/工资规则被提前写入 | 🟠 MEDIUM | 第一版设置接口只允许资产/等级/兑换/股权期权模块占位配置，DTO/service 会拒绝 `conversionRate`、`equityRatio`、`salaryRate`、`optionRatio` 等实际兑换字段；买家端 V2 文案按用户类型展示：普通用户只显示累计消费金额并给出 VIP 激活引导，VIP 用户显示数字资产总额、种子资产、消费资产、累计消费金额、等级/种子规则/待用资产等分区。无论哪一类，都必须保留“不可暗示现金、股权、固定收益、可兑现或保本回报”的法务与安全警告。 | ✅ 已检查 |
| DA05 | 历史回填误写或重复回填 | 🟠 MEDIUM | 回填脚本默认 dry-run，必须显式传 `--execute` 才写库；执行时仍走 `DigitalAssetService` 幂等键，回填后再次运行会跳过已存在流水。 | ✅ 已检查 |
| DA06 | 整单/无明细部分退款重复扣回 | 🔴 HIGH | 审查发现无 `RefundItem` 明细的部分退款 fallback 分支会把同一 `refund.amount` 逐行复用，导致本应扣回 30 元时可能按多行扩大扣回。已修：fallback 分支维护 `remainingRequested`，每行扣回后同步递减，显式 0 元商品退款直接跳过；新增 `reverseRefund without item rows caps the whole refund amount once across allocations` 与 `explicit zero product amount does not debit the whole order` 回归测试。 | ✅ 已修 |
| DA07 | VIP 激活与数字资产发放脱节 | 🔴 HIGH | V2 要求 VIP 会员升级、自购种子资产、历史累计消费转消费资产、直邀种子资产在同一激活事务内完成，避免“已升 VIP 但资产没发/重复发”。已检查：`BonusService.activateVipMembership()` 先用 CAS 抢占 `VipPurchase.activationStatus`，再在同一个 Serializable 事务内调用 `grantVipActivationAssets()`；数字资产流水使用 `vip-purchase:*` / `user:*:historical-consumption-credit-grant` 幂等键，失败可重试且不会重复发放。 | ✅ 已检查 |
| DA08 | 后台直接改总额导致快照失真 | 🔴 HIGH | 管理端容易把“数字资产总额”误当可编辑字段。已检查：后端 DTO 只允许 `subjectType` 为 `SEED_ASSET` 或 `CREDIT_ASSET` 的带原因调整；前端也只暴露这两类 subject 的调整入口。总额始终由 `seedAssetBalance + creditAssetBalance` 汇总，所有人工改动都落 `DigitalAssetLedger` 和 `AdminAuditLog`，禁止直改总额。 | ✅ 已检查 |
| DA09 | 历史规则被新配置回溯污染 | 🟠 MEDIUM | V2 中消费资产倍率和 VIP 种子资产数值可配置，如果没有历史快照，旧流水会被新规则误解释。已检查：消费资产流水写 `ruleSnapshot`（倍率档位/分段/原始值），VIP 激活和直邀入账在 `meta` 中写入 `packageId`、`vipAmount`、`sourceUserId` 等上下文；文档和法务文案明确“后台改数通常只影响后续行为，历史以流水快照解释”。 | ✅ 已检查 |
| DA10 | 非 VIP 展示或持有资产余额 | 🟠 MEDIUM | 产品边界要求普通用户只有累计消费，没有数字资产余额。已检查：买家 `getSummary()` / `listBuyerLedgers()` 对非 VIP 仅返回 `cumulativeSpendAmount` 和 `CUMULATIVE_SPEND` 流水，种子资产/消费资产余额对外强制为 0；管理后台可看到账户底座，但普通用户详情按“未激活/0”解释，不把后台查询结果暴露成前台持有权益。 | ✅ 已检查 |
| DA11 | 法务文案暗示固定收益或可兑现 | 🟠 MEDIUM | 数字资产 V2 只定义记账与展示，不定义现金、股权或收益承诺。已检查：`termsOfService.ts`、`privacyPolicy.ts`、`memberServiceAgreement.ts` 明确数字资产不是现金/储值/证券，不可转让交易赠送倒卖；未来使用、折现、收益、股权/期权/工资转换均为待定规则，不承诺固定价值、固定回报或即时兑现。 | ✅ 已检查 |
| DA12 | VIP 历史回填漏补直邀种子资产 | 🟠 MEDIUM | 2026-06-17 首次生产回填只给 VIP 购买人补了自购种子资产和历史消费资产，没有把购买人的 `inviterUserId` 传入 `grantVipActivationAssets()`，导致像“王永志推荐新用户买 VIP”这类历史记录缺少推荐人的 `REFERRAL_VIP_PURCHASE` 流水。已修：回填脚本按购买人的直接推荐人识别待补项，校验推荐人仍为 ACTIVE VIP 后在 Serializable 事务内用 `vip-purchase:*:referral-seed` 幂等键补发；dry-run/execute 统计新增 `referralWouldCredit` / `referralCredited`，重复执行不会重复入账。 | ✅ 已修 |
| DA13 | 付款后冻结消费资产重复释放或误计总额 | 🔴 HIGH | 2026-06-21 新增付款冻结口径后，风险是支付成功重复回调重复冻结、确认收货重复释放、确认前退款与确认收货竞态导致冻结资产和正式消费资产同时存在，或把未履约冻结资产计入数字资产总额。已检查：冻结、释放、作废都在 `DigitalAssetService` 的 Serializable 事务内执行，分别使用 `order:{orderId}:credit-asset-frozen` / `order:{orderId}:credit-asset-release` / `refund:{refundId}:digital-asset-frozen-void:credit` 等业务幂等键；释放前按订单冻结流水扣除已释放/已作废部分，账户更新禁止冻结余额扣成负数；正式退款扣回只查询已释放流水，排除 `CONSUMPTION_PAID_FROZEN`；`totalAssetBalance` 仍只汇总 `seedAssetBalance + creditAssetBalance`，冻结资产单独展示。 | ✅ 已检查 |

## 2026-06-22 团购分享回馈资金安全检查

| 编号 | 风险 | 级别 | 说明 | 状态 |
|------|------|------|------|------|
| GB01 | 分享码名额超发 | 🔴 HIGH | 团购分享码最多按发起人本次团购锁定的档位快照接收直接推荐订单。已补前置校验：创建团购支付会话前统计 `CANDIDATE/VALID` 记录，名额已满则拒绝创建；支付回调建 `GroupBuyReferral` 时仍二次统计兜底。2026-06-23 补强：名额唯一约束改为仅约束 `CANDIDATE/VALID` 的 partial unique index，`INVALID/VOIDED` 不再占位；支付回调按最小可用序号分配，P2002 并发冲突会重新扫描空位，确实无位才写无效审计。相关写入走 Serializable 事务。 | ✅ 已检查 |
| GB02 | 发起次数绕过 | 🟠 HIGH | 每人每月最多发起次数不再硬编码，`GroupBuyCheckoutService` 从 `RuleConfig.GROUP_BUY_MAX_MONTHLY_LAUNCHES` 读取，默认 4；检查与支付会话创建在同一 Serializable 事务内完成。 | ✅ 已检查 |
| GB03 | 返还提前释放或异常作废后仍释放 | 🔴 HIGH | 团购付款成功同一 Serializable 事务内立即生成分享码；被推荐人付款后写 `PENDING_REBATE` 冻结流水，确认收货后才释放为可用。被推荐人先创建付款会话、发起人随后终止分享、被推荐人再付款时，支付回调会重新确认推荐实例仍为 `SHARING`，否则只写 `INVALID` 审计，不计入推荐名额。团购用户侧不支持退款/退货/换货，系统异常、风控或管理员作废路径仍通过幂等键和状态 CAS 防止已作废返还释放。 | ✅ 已检查 |
| GB04 | 团购购买被抵扣导致返还基数失真 | 🔴 HIGH | 团购 checkout 明确拒绝消费积分、平台红包、团购返还余额和旧 `rewardId`；返还金额按后台配置团购价快照计算，不按被抵扣后的实付金额计算。 | ✅ 已检查 |
| GB05 | 团购返还余额重复入账或抵扣 | 🔴 HIGH | 团购返还账户写入收口到 `GroupBuyRebateService` / `GroupBuyRebateDeductionService`；释放流水使用 `GROUP_BUY_REBATE:<referralId>` 幂等键，抵扣预占/确认/释放/退款走独立 ledger 和 groupId。 | ✅ 已检查 |
| GB06 | 后台展示形成多层关系或敏感导向 | 🟡 MEDIUM | App 和管理后台只展示本人直接推荐记录、团购记录和流水；不展示二级关系链、排行榜或团队图。文案扫描未发现团购新增文件包含合规禁用词。 | ✅ 已检查 |
| GB07 | 统一消费积分提现与旧团购提现串线 | 🔴 HIGH | `/bonus/withdraw` 可自动拆 Reward / GroupBuyRebate / IndustryFund，旧团购返还提现入口仍兼容。`WithdrawRequest.accountSnapshot.source` 标记 `UNIFIED_POINTS` 或 `GROUP_BUY_REBATE_LEGACY`，钱包提现历史、旧团购提现历史和 Idempotency-Key 冲突判断均按来源区分；扣款和失败恢复仍在 Serializable 事务内按各自 ledger 回滚。 | ✅ 已检查 |
| GB08 | ACTIVE 团购待支付会话绕过单团约束 | 🟠 HIGH | 审查发现用户已创建团购支付会话但尚未付款时，还没有 `GroupBuyInstance` 占位，可能再次创建新的团购 checkout。已修：`GroupBuyCheckoutService.createCheckout` 在 Serializable 事务内检查同用户 ACTIVE 且未过期的 `GROUP_BUY` CheckoutSession；同幂等键返回原会话，不同幂等键拒绝。 | ✅ 已修复 |
| GB09 | 推荐码容量竞态导致已付款订单回滚 | 🔴 CRITICAL | 审查发现被推荐人付款前推荐码仍可能被其他付款占满，原支付回调会在创建 `GroupBuyReferral` 前抛错并回滚已付款订单。已修：支付回调保留买家的团购订单、团购实例和本人分享码；推荐码失效/满额/档位异常时只跳过本次推荐返还并记录日志。 | ✅ 已修复 |
| GB10 | 非包邮团购运费少收 | 🔴 HIGH | 审查发现后台活动可配置“非包邮/按配置运费”，但真实团购 checkout 无论是否包邮都写 0 运费。已修：包邮活动仍为 0，非包邮团购按地址地区与 SKU 重量调用平台 `ShippingRuleService.calculateShippingDetail`，失败时降级为系统默认运费，并锁定到 checkout/order 快照。 | ✅ 已修复 |
| GB11 | 历史 `QUALIFICATION_PENDING` 团购实例无法分享 | 🟠 HIGH | 审查发现新订单付款即生成码已满足，但历史已付款待生成码实例缺少上线补偿脚本。已修：新增 `group-buy:backfill-instant-codes`，默认 dry-run，`--execute` 写入；在 Serializable 批次内为合格历史实例生成 ACTIVE 码并切到 `SHARING`，同时补缺失 `PENDING_REBATE` 并对已收货推荐调用现有释放逻辑，重复执行不覆盖现有码或重复记账。 | ✅ 已修复 |

## 2026-07-08 预包装海鲜团长经营资金安全检查

| 编号 | 风险 | 级别 | 说明 | 状态 |
|------|------|------|------|------|
| CAP01 | 团长配置关闭仍可绑定关系 | 🟠 HIGH | 审查发现 `CAPTAIN_SEAFOOD_CONFIG.enabled=false` 时，订单归因会跳过，但买家仍可通过 `/c/{code}` 绑定团长关系，可能在默认关闭或回滚期间沉淀新关系。已修：`CaptainBuyerService.bindByCode()` 后端读取配置并在关闭时拒绝绑定；App `/c/[code]` 同步展示“团长经营暂未开放”。 | ✅ 已修复 |
| CAP02 | 已到账佣金多次退款冲回可能超过原佣金 | 🔴 HIGH | 审查发现 `AVAILABLE` 佣金遇到多笔部分退款时，原佣金流水金额不会像 `FROZEN` 流水一样递减，若不累计历史 `VOID` 流水，后续退款可能按同一原金额再次冲回并超过原佣金。已修：`CaptainCommissionService.voidForRefund()` 按 `meta.originalLedgerId` 汇总历史 VOID 金额，按剩余可冲回金额封顶；新增回归测试覆盖。 | ✅ 已修复 |
| CAP03 | 月度结算标记已支付未同步账户余额 | 🔴 HIGH | 审查发现 `markPaid()` 只把结算流水状态改为 `WITHDRAWN`，没有把 `CaptainAccount.balance` 转入 `withdrawn`，会造成可用余额虚高并带来重复支付风险。已修：标记支付在 Serializable 事务内按账户汇总本结算 AVAILABLE 流水，校验余额后扣减 `balance`、递增 `withdrawn`，再置流水为 `WITHDRAWN`；新增回归测试覆盖。 | ✅ 已修复 |
| CAP04 | 团队池结算总额与实际出账流水不一致 | 🔴 HIGH | 原二级团队池存在 40%/60% 多人出账，易造成结算金额与流水不一致。已在一层直推改造中移除成员分配：1% 改为直接团长独享的经营绩效奖，结算金额与单一团长流水一一对应。 | ✅ 已修复 |
| CAP07 | 二级团长关系被继续用于新订单或月结 | 🔴 CRITICAL | 原关系、订单归因和月结会按间接团长/下级销售额计佣。已修：绑定不再上溯；新订单只建 `DIRECT_ORDER`；月结只聚合直接客户；历史字段改名为 `legacyIndirect*`、历史账本枚举改名为 `LEGACY_INDIRECT_ORDER`，仅保留冻结账本收尾与审计查询。相关写入仍使用 Serializable、唯一幂等键和余额对账。 | ✅ 已修复 |
| CAP08 | 生效时间与有效新增客户配置未按实际规则执行 | 🔴 HIGH | 审查发现 `effectiveFrom` 只被保存，支付前订单仍会归因；同时在当月没有有效订单时，新绑定关系会被错误计为有效客户。已修：归因按订单实际支付时间与 ISO 生效时间裁决；月度有效/新增客户必须同时命中正向直接净 GMV，不再由纯绑定关系计数。 | ✅ 已修复 |
| CAP09 | 同设备/同地址阈值是无执行路径的伪风控参数 | 🟠 HIGH | 审查发现配置页、默认配置和校验接受两个阈值，但订单归因、月结和风控没有任何读取路径，容易造成“已防刷”的误判。已修：从活跃配置契约和后台页面移除；读取或保存旧 V2 配置时自动清理，保留已实际执行的月退款率和暂停结算控制。 | ✅ 已修复 |
| CAP05 | 已审核结算可被批量生成或重算打回草稿 | 🔴 HIGH | 审查发现 `createDraftSettlements()` 会无条件 upsert 并把已审核结算重置为 `DRAFT`，而已审核时已经生成 `AVAILABLE` 月度流水，后续重算可能造成流水与结算金额脱节。已修：批量生成跳过 `APPROVED/PAID` 结算；后台重算只允许草稿、待审核、已驳回，已审核/已支付直接拒绝；管理后台按钮同步禁用。 | ✅ 已修复 |
| CAP06 | 结算可用流水缺失仍能标记已支付 | 🔴 HIGH | 审查发现若数据库出现已审核结算但对应 `AVAILABLE` 月度流水缺失或金额不一致，`markPaid()` 仍会把结算置为 `PAID`，造成后台显示已付但账户未正确出账。已修：标记支付前校验本结算可用流水合计必须等于 `CaptainMonthlySettlement.totalAmount`，不一致则拒绝支付状态转换；新增回归测试覆盖。 | ✅ 已修复 |
| CAP10 | VIP/普通/团长叠加配置突破单品利润底线 | 🔴 CRITICAL | 新增 `ProfitSafetyService`：将 VIP/普通七分、直推、团长最高利润比例、标准履约/风险/目标净利与所有在售 SKU 成本放在同一候选快照中验证。所有相关 RuleConfig、商品成本/售价、上下架和审计回滚写入共用 Serializable + PostgreSQL advisory lock，任一场景不安全时整笔拒绝。 | ✅ 已修复 |
| CAP11 | V3 退款漏冲或跨快照重复冲回 | 🔴 CRITICAL | 退款按订单项累计比例冲回 VIP/普通奖励、平台/产业/慈善/科技/备用金全利润桶、团长逐单/月奖和 funding 镜像台账。每个来源绑定自己的利润快照，连续退款使用未退款原始基线一次缩放，未追回金额保留为 clawback，不当作已回收。 | ✅ 已修复 |
| CAP12 | 利润对账与团长月结互相永久阻断 | 🟠 HIGH | 对账使用不可变 revision 和显式补差草稿；非 `PAID` 月结允许对账审批后重开为待审、重算订单利润与月奖流水。未解决对账/待审补差在后端和管理页双重阻断月结审核/支付，已支付月结保持不可改。 | ✅ 已修复 |
| CAP13 | 团长配置审计不可回滚与 seed 覆盖生产配置 | 🟠 HIGH | 审计装饰器支持固定 `targetIdValue`，团长设置明确捕获 `CAPTAIN_SEAFOOD_CONFIG` 前后快照并经利润安全锁回滚；`prisma:seed` 对已存在团长配置只读不覆盖，避免绕过版本与安全校验。 | ✅ 已修复 |
| CAP14 | 连续利润修订重新纳入已作废 Reward 来源 | 🔴 CRITICAL | 审查发现同一订单第二次利润纠错时，上一版已 `VOIDED` 的 Reward 流水仍会进入 canonical 分组，可能错误扣可用余额、生成追偿并让最新活动来源小于目标。已修：source-basis 查询、组件来源查询和 Reward 组件构建入口三处排除 `VOIDED`；连续两次审批回归同时覆盖冻结来源与“已提现 + 可用补发差额”，验证旧来源保持作废、活动来源总额等于最新目标、第二次只产生正确净差且不误追偿。 | ✅ 已修复 |
| CAP15 | 草稿自产预留释放流水误判月结过期 | 🔴 HIGH | 审查发现月结草稿创建时会写入 `CAPTAIN_MONTHLY_RELEASE`，而审核时的来源指纹又把该派生流水纳入比较，造成正常草稿被错误拦截为“数据已变化”。已修：指纹排除仅由草稿自身派生的 release 流水，保留冻结和退款补差流水；嵌套流水和订单行同时排序，避免数据库返回顺序导致误判。 | ✅ 已修复 |
| CAP16 | 团长月度展示与后台订单筛选按 UTC 跨月 | 🟠 HIGH | 买家团长中心和管理后台默认月份原来按 UTC，上海 00:00-07:59 会读到上月；后台订单月份按归因创建时间而非实际支付时间。已修：统一使用 Asia/Shanghai 自然月，订单筛选按 `order.paidAt` 归属，并校验月份数值范围。 | ✅ 已修复 |
| CAP17 | 最低计佣商品实付被错误按利润 C 判断 | 🟠 HIGH | 配置字段和说明约定按团长范围内“优惠后净商品实付”设置门槛，但 V3 实现错误以利润 C 比较，导致实付足够但毛利较低的订单被漏记团长佣金。已修：门槛比较统一使用 `eligibleGoodsAmount`，逐单金额仍只按利润 C 计算；新增正反门槛回归测试。 | ✅ 已修复 |
| CAP18 | 团长服务注入异常时支付/收货链路静默漏记 | 🔴 HIGH | `OrderModule` 已显式导入团长模块，但归因或佣金释放服务意外缺失时原来只记录 warning 并继续启动，会造成新订单不归因或冻结佣金永不释放。已修：两项服务作为团长资金链路必备依赖，缺失立即终止启动。 | ✅ 已修复 |

## 2026-08-17 商品自动定价与配置变更安全检查

| 编号 | 风险 | 级别 | 修复/边界 | 状态 |
|---|---|---|---|---|
| APC01 | 修改加价率只改配置、不改 SKU，后台编辑预览与 App/结算真实售价分裂 | 🔴 HIGH | `MARKUP_RATE` 单项、批量和版本回滚统一先生成带数据指纹的影响预览；确认 token 未过期后，在利润安全 advisory lock + Serializable 事务内同时写配置、重算非平台非草稿 SKU，并同步 `Product.basePrice/cost`。 | ✅ staging / production 已验收 |
| APC02 | 审计日志单项回滚加价率绕过价格影响确认 | 🔴 HIGH | 禁止从通用审计日志回滚 `MARKUP_RATE`，必须进入平台设置版本历史，按目标版本加价率重新预览并同步商品价格。 | ✅ staging / production 已部署 |
| APC03 | 卖家创建读取 60 秒缓存或客户端 `basePrice`，管理端普通商品手填 `price`，平台员工又从卖家端覆盖奖励价 | 🔴 HIGH | 卖家创建与配置更新共用利润安全事务锁并直接读事务快照；普通商品 DTO 不再接受客户端 `basePrice/price`，管理端按成本自动计算并展示当前价/保存后价；平台公司所有卖家商品写入口 fail-closed，只能走独立奖励商品模块人工定价。 | ✅ staging / production 已部署 |
| APC04 | 删除最低价 SKU 前先汇总 `basePrice`，留下已停用规格的旧最低价 | 🟠 HIGH | SKU 更新先完成新增/更新与旧规格停用，再从剩余 ACTIVE SKU 汇总最低售价和最低成本。 | ✅ staging / production 已部署 |
| APC05 | 批量重算追溯覆盖历史订单或已创建付款会话 | 🔴 HIGH | 重算只修改商品与 SKU 当前价；`CheckoutSession.itemsSnapshot` 和 `OrderItem.unitPrice` 不变。旧会话在有效期内继续按锁价支付，新会话读取新价。管理端确认框明确披露。 | ✅ 边界已锁定 |
| APC06 | 一次性数据修复误触生产、预览与执行集合漂移或失败后留下半套价格 | 🔴 HIGH | `products:reprice` 默认 dry-run，逐 SKU 输出新旧价格、回滚 SQL 和 preview token；执行必须显式携带当前加价率与 dry-run token，在共享利润安全 lock 内重建同一集合并校验最终 SKU 经济数据，token 不一致即拒绝；MARKUP_RATE 缺失/非法一律 fail-closed。ACTIVE/INACTIVE SKU 一起重算，写后再次扫描必须为 0 不一致。 | ✅ staging / production 已执行，剩余不一致为 0 |

> 2026-08-17 最终独立复核：Critical / High 均为 0；测试 PostgreSQL 已在 Serializable + advisory lock 下真实执行两条批量 SQL，并在同一会话强制 `ROLLBACK`，事务内不一致数为 0，数据库未保留变更。

> 2026-08-17 生产验收：`main` 部署 SHA `f52b82a4`，workflow `32057943962` 的 admin / seller / backend 全绿；部署后 dry-run token 与授权清单一致，17 个商品 / 27 个 SKU 原子更新后复扫为 0 不一致，生产 API health=200。


## 2026-09-07 App 自提接入安全检查

| 编号 | 风险与根因 | 本地修复与证据 | 状态 |
|---|---|---|---|
| APP-PICKUP-01 | 履约或点位变化后误用旧报价；未知创建请求换键可能重复结算 | 报价按完整履约隔离，等待新报价；未知请求保留幂等键和输入锁，明确拒绝才允许新请求；Repo/选择测试与浏览器请求断言 | 本地已修，原生真机待验收 |
| APP-PICKUP-02 | 创建/续付等待响应期间换账号或离页，旧响应继续调用 SDK | 焦点代次、账号检查及共享支付确认 isCurrent，在异步返回/SDK前/导航前检查；4 项 ownership guard 测试 | 本地已修，原生真机待验收 |
| APP-PICKUP-03 | 短时凭证缓存或旧异步图片覆盖导致显示失效码 | 凭证只存当前页面内存；切用户/失焦/网络失败/过期撤码；15秒轮询及generation隔离；320/390浏览器有效/损坏/失效fixture验证 | 本地已修，真实核销待验收 |
| APP-PICKUP-04 | 待支付页忽略目标ID，或将小程序/VIP会话当普通App恢复 | sessionId匹配、服务端APP VIP专用过滤、跨scene按钮门禁；错误后重新发现原目标；backend及浏览器fixture验证 | 本地已修，真实支付待验收 |


## 2026-09-07 App 自提二轮系统复审

| 编号 | 风险 | 修复与验证 | 状态 |
|---|---|---|---|
| APP-PICKUP-05 | 团购未知请求及普通订单弹窗残留到另一账号 | owner 绑定、同步认证清理、渲染/导航校验；4 项状态隔离回归 | 本地已修 |
| APP-PICKUP-06 | QR 生成期间核销/取消后仍返回旧 READY 凭证 | 生成后复查订单/履约/owner；5 项 barrier 单测及真实 PG 核销竞争 | 本地已修 |
| APP-PICKUP-07 | 卖家降权后旧JWT继续操作点位 | 每请求从staff读取当前role；6项strategy/实际role guard回归 | 本地已修 |
| APP-PICKUP-08 | VIP支付后崩溃导致权益永久未激活 | 回调上下文重放、缺失/PENDING补偿、事务内账号有效性、支付/退款检查；两渠道真实PG故障恢复、注销不重建权益 | 本地已修，历史生产数据未核对 |
| APP-PICKUP-09 | VIP并发激活失败覆盖SUCCESS，坏记录饿死后续补偿 | 非SUCCESS条件更新、合法支付过滤、DELIVERED覆盖、missing分页游标；单测和PG验证 | 本地已修 |

详见 `docs/superpowers/reports/2026-09-07-app-pickup-system-reaudit.md`。线上真实数据和原生支付仍属于后续验收。

## 2026-09-08 基金账本安全验收

本次新增公司资金计提/付款/冲回：并发预留不能超额；银行流水防重复；请求完整指纹防错重放；售后冻结不能支付；已真实付款不以删除记录冒充收回；待追偿阻止新付款。平台审计与原账户变动同事务；不覆盖旧账。实现和本地验证记录见 `docs/superpowers/plans/2026-09-08-platform-fund-ledgers.md`，尚未作线上验收结论。

## 2026-09-09 资金管理页面拆分安全复核

| 编号 | 风险与根因 | 修复与验证 | 状态 |
|---|---|---|---|
| FUND-UI-01 | 服务器 5xx 或断网可能发生于记账完成后，误当明确失败会允许改动原请求 | 客户端保留 HTTP 状态；结果未知锁定表单、原输入与幂等键，原键重试；Playwright 覆盖 503 后同键同内容重试 | 本地已修 |
| FUND-UI-02 | 更正旧付款单取消成功、新单创建失败时可能误认为全部失败 | 显示两阶段实际状态；旧单已取消后重试只创建新单，不再次取消；用明确 409 拒绝覆盖失败路径 | 本地已修 |
| FUND-UI-03 | 只读管理员通过银行流水搜索推断敏感凭证 | 精确流水筛选与统一关键词银行流水匹配均使用付款/冲正权限裁决；PostgreSQL 覆盖只读拒绝 | 本地已修 |

| FUND-UI-04 | 付款详情的确认/取消/冲正/回款在未知响应后重开窗口会换键 | 保留各操作完整输入及原键，请求中与未知态禁改表单/凭证和关闭操作，未知态只允许原请求重试；四种动作均补 503 回归 | 本地已修 |

本轮仅增加读查询与界面操作，写入仍调用既有 Serializable/幂等资金服务，不变更资金核心或历史数据。

## 2026-09-15 微信自提交易发货安全检查

| 编号 | 风险与根因 | 本地修复与边界 | 状态 |
|---|---|---|---|
| WX-PICKUP-01 | 商城核销已把自提订单改为 `PICKED_UP/RECEIVED`，但微信交易发货 outbox 明确排除 `PICKUP`，导致微信支付单长期停在“待发货”、资金无法进入结算 | 最后一个有效自提子订单核销时，在同一 Serializable 事务创建 `logistics_type=4` 的统一发货 outbox；HTTP 仍在事务外重试。未全部核销不提前上报，混合履约/缺关系 fail-closed，快递上报不变 | 本地已修并通过独立审查，待发布验收 |
| WX-PICKUP-02 | 直接开放自提“重新上报”会把已经在微信后台手工处理的历史订单再次发货，消耗仅有的重新发货机会 | 只有系统已创建且 `FAILED` 的自提 outbox 可从管理端重试；历史无 outbox 订单不自动回填、不提供通用补报 | 本地已修并通过独立审查，待发布验收 |
| WX-PICKUP-03 | `WechatShippingOutbox.payload` 存入 JSONB 后对象键顺序变化，直接 `JSON.stringify` 哈希会把同一快照误判为篡改并阻止发送 | 哈希统一改为递归排序对象键的规范化 JSON；数组顺序保持业务语义。真实 PostgreSQL 写入/读回和 worker 发送测试锁定该行为，旧算法任务会先按权威数据重建为新哈希 | 本地已修并通过独立审查，待发布验收 |

独立复审未发现新增 Critical/High/Medium。真实 PostgreSQL 18 在完整 126 条迁移上验证：同一支付会话两个子订单并发核销经 Serializable/P2034 重试后最终恰好一个 outbox；JSONB 写入读回后完整性哈希稳定，worker 成功收口。

## 2026-10-11 企业官网五语资料与媒体时序

- 已修复：语言资料加载失败恢复上一有效状态；取消旧请求、校验请求版本号，失效语言不覆盖新选择。浏览器断网/快速切换与上一语言继续切章通过。
- 已修复：局部影片补片前核验父片、背景、分镜与renderer Hash，替换前复核输入；逐帧25fps PTS/DTS与原AAC位流/音轨时间保持一致。日语实际帧数由PCM时钟计算，拒绝把浮点伪多帧误判为丢帧。
- 本次只涉及静态公司站与离线媒体生成，不写商城数据库、资金/库存/奖励/支付状态或认证配置；Serializable/CAS/迁移要求无新增适用项。

## 2026-10-11 小程序麦克风授权状态机

- **MP-VOICE-01（High，已合 main/上传1.0.5，待微信发布/真机）**：App 根组件外的自定义隐私弹窗不可见，录音启动 Promise 等不到用户选择；移除自定义拦截，采用微信原生隐私与录音权限授权。
- 状态机/时序：`idle → authorizing → starting → recording → stopping`，单一 pending 对象防并发和旧授权回调；页面取消不自动录音，启动超时丢弃迟到 onStart/onStop，未启动的音频不得作为成功结果。
- 幂等/重试：重复启动返回忙；拒绝权限后可重试；10 秒超时后等待原录音器终止，不能交叉开始两个录音。
- 资金/库存/Serializable/CAS、Token/OTP、跨端认证和服务端公开接口：本次不涉及，沿用现状。数据库无变更。
- 已完成定向回归、TypeScript、production 构建和独立只读审查；首次隐私同意、拒绝权限、后台返回与迟到回调仍需候选真机验证。

## 2026-10-11 共用 ASR 下线与完整指令保护

- **ASR-RETIRE-01（High，已部署生产，待真机）**：Gummy 下线导致两端语音在服务端失败；切换 `paraformer-realtime-v2`，保留客户端协议。服务器日志和真实供应商合成语音验证见 `docs/ai/ai.md`。
- 状态机/时序：仅 `task-started` 后发送音频；累积最终句，`task-finished` 返回；task-failed/超时/异常关闭拒绝部分结果，后半句不得静默丢失后执行前半句。晚到事件不再改变已结束结果。
- 并发/幂等：沿用每任务 UUID、独立 WebSocket 和一次消费预建连；成功/失败清理计时器。音频识别不写交易、库存或资金，不改变认证/Token/OTP；Serializable/CAS 与数据库约束本次不适用。
- 本地新增6项状态机回归、既有AI35项、构建、独立只读审查及供应商MP3/M4A验证通过；2026-10-12 生产 `17cb2a44` 已完成正式 MP3/M4A 上传验证，完整转录与预算条件保留，真机尚未验收。

## 2026-10-11 语音路由与迟到响应检查

- **VOICE-NAV-01（Medium，本地修复）**：否定、多目标指令不按关键词直接导航；待发货与已发货状态分开，原始文本明确待发货时纠正模型物流误判，两端保留登录保护。
- **VOICE-RESULT-01（Medium，本地修复）**：搜索参数透传、推荐解码、加购反馈与实际执行一致；不新增自动写购物车或支付。
- **VOICE-RACE-01（Medium，本地修复）**：页面离开/新录音后丢弃旧识别响应和旧错误，generation检查在响应后且在状态写入前。
- 状态机与幂等：保持已有登录/订单权限链路；长录音必须完整task-finished才能执行，失败不执行半句。语音请求60秒为单次预算，原token刷新重试仍保留。
- 数据库/资金/库存/Serializable事务/CAS/迁移、Token/OTP消费和公开端点权限范围本次不变。检查已通过，具体本地/供应商证据见 `docs/ai/ai.md`；生产后端与App OTA已发布，小程序1.0.5已上传，微信审核/发布与两端真机待验收。
