# 华海农科 AI 农贸市场交易门户

## 本次范围和依据

2026-10-09，用户提供《华海农科-AI农贸市场（系统）实施方案》，并确认首轮网站设计方向。第一版面向基地与 B 端采购商，以广东水产试点、供需对接和批次资料展示为主，采用四个页面：货源大厅、采购需求、品质溯源、交易工作台。

本轮交付为可独立运行的前端演示网站。域名规划为 `market.huahainongke.com`；保留现有 `huahainongke.com` 集团官网。最初开发轮未修改线上配置；随后用户于同日明确授权部署当前演示版到此子域名，独立发布准备见下文。

本设计仅覆盖本次交易门户前端，不替代实施方案全链路规划、集团官网、物联网、爱买买或餐厅平台设计。实施方案中的 MARL、区块链确权、金融保险、隐私计算等为目标能力，不作为已上线事实宣传。

## 页面及行为

| 页面 | 地址 | 内容及本地交互 |
| --- | --- | --- |
| 货源大厅 | `#market` | 三条演示货源、品类与品种/产地/规格联合筛选、清空筛选、详情和询价流程、采购/供货填写预览 |
| 采购需求 | `#demand` | 两条独立演示需求，分别呈现规格、采购量、目的地、交付安排及报价要求 |
| 品质溯源 | `#trace` | `HH-DEMO-001` 批次资料结构、检测资料核对清单、生产到交付节点、不存在批次提示 |
| 交易工作台 | `#work` | 履约中、待确认报价、已完成空态；示例报价、订单履约节点和交付清单 |

页面地址使用 hash 路由，支持刷新、前进/后退、深链接。只把页面、公开筛选词和状态放入地址；入驻、供货、采购表单不存储在 URL、浏览器存储或服务器中。表单关闭即清除，重新打开为空；填写结果使用文本节点展示，不插入用户 HTML。所有货源、报价、订单、主体均为演示，页面持续标注。

“申请入驻”“发布采购”“发布货源”只提供字段填写和预览，不发送申请或产生审核、合同、付款、库存扣减、订单或消息。询价/报价仅展示所选货源/需求与处理流程；不是实际报价发送入口。

## 视觉和交互

- 复用华海集团官网 Logo，主绿 `#15803d`，深绿文字 `#183b2a`，浅绿背景 `#f5f8f6`，白色内容区。
- 保留已确认的首页双栏介绍及货源列表；手机堆叠、隐藏辅助采购卡，核心动作保持可见。
- 原生 `dialog` 管理模态焦点、Escape 和背景交互隔离；关闭恢复触发位置，跨页聚焦标题。
- 搜索和表单支持 Enter；必填、数量、日期、长度与纯空白校验；修改内容后清除旧预览摘要。
- 不依赖聊天宿主、外部字体或第三方脚本；使用系统中文字体，尊重减少动态效果偏好。

## 工程入口

独立目录 `huahai-market-site/`，TypeScript 5.9.2 与根项目现有约定一致。无浏览器运行时依赖、无后端请求，不更改根依赖及锁文件。

```bash
cd huahai-market-site
npm ci
npm run typecheck
npm test
npm run preview
```

`npm run build` 先做严格类型检查，再输出可独立托管的 `dist/` 静态文件；预览默认 `http://127.0.0.1:4319`，仅绑定本机。端口可用 `PORT` 指定。浏览器集成检查另用 `tests/browser-check.mjs`，通过 `PLAYWRIGHT_MODULE` 指定本机现有 Playwright 模块路径；不新增生产依赖。测试截图写入忽略的 `.qa/`。

演示版本设置 `noindex,nofollow`；CSP 禁止跨站连接和表单网络提交。正式接入 API 后需要按实际接口更新策略，而不是移除安全边界。

## 安全及业务适用性

本轮不涉及数据库、并发业务写入、资金计算/结算、库存修改、真实订单状态迁移或认证。因此无需 Serializable 事务、CAS、迁移或 Prisma 校验；安全清单中的这些项不适用于纯展示。不得把本地工作台视为真实订单状态机实现。

本轮没有复用爱买买账户、积分、VIP、分润或数字资产，没有承诺交易门户与既有业务共用资金链路。将来接入时先明确主体、权限、收费、支付、退款、验收与纠纷规则，再做 API 和安全设计。

买家 App 与微信小程序本次不适用：用户明确要求的是独立 Web 网站，没有修改共享后端或两个买家客户端。

## 验证与待办

- 2026-10-09：`npm test` 完成严格 TypeScript 检查、静态构建和 6 项数据逻辑测试，全部通过。
- 浏览器集成检查 10 组通过：初始化/Logo、联合筛选/空态、地址刷新/返回、模态焦点/Escape、不同采购条目、辅助跳转、批次成功/失败、工作台、三类表单校验/XSS 文本输出/关闭清除、多宽度与短屏。
- 1440、1024、768、390、320 像素四页检查未发现横向溢出；320×400 对话框底部按钮可滚动到达。桌面和 390 像素手机完整截图已人工检查。
- 检查未发现浏览器脚本/控制台错误、失败资源请求、跨站或写请求；localStorage/sessionStorage 均为空。
- 独立只读审查无 High/Critical；发现的 Medium“跳过导航改变 hash 导致切回首页”已改为当前页标题聚焦，并加入跨页回归。浏览器原生对话框允许 Tab 进入地址栏，不代表背景控件可交互；检查以背景隔离与焦点返回为准。
- 上述为本地浏览器与源码证据，不代表 CI、服务器部署、物理手机验收或真实交易通过。
- 下一步：评审桌面/手机效果，确认真实交易的主体和业务规则，再规划认证、供需 API、审核、订单与交割。
- 金融保险、真实 AI 匹配、可信存证及 C 端零售继续按后续范围分别设计，不在本次前端中伪造接入。
- 用户已于同日明确授权部署当前演示版；本次生产上线按下面的独立目标执行，真实交易接入不在授权范围。


## 2026-10-09 独立域名部署

用户授权当前演示版部署到 `https://market.huahainongke.com`。现有集团官网保留。本次发布不增加集团官网导航，也不部署商城、IoT、App 或小程序。

- `.github/workflows/huahai-market-ci.yml` 验证门户严格类型、构建、测试和发布隔离契约。
- 现有 `Deploy Release Train` 增加显式 `huahai-market` 目标，`all` 不包含本门户；只接受 main 的手动生产确认，门户质量门禁通过后才进入 production approval。
- 构建产物通过当前 workflow 的 SHA 命名 artifact 交付；复用静态备份/失败回退脚本，严格限定 `/www/wwwroot/market.huahainongke.com/` 与独立域名；公网检查 release marker 与资源 hash。
- 新站 Nginx 模板在 `huahai-market-site/deploy/market.huahainongke.com.conf`；HTTP 跳转 HTTPS，ACME 挑战使用独立目录，缺失文件返回404，默认 no-cache，阻止脚本外连、表单网络提交和 iframe 嵌入。
- 子域名解析、证书、续期和 Nginx 的实际变更立即记录到本地忽略的 `docs/operations/阿里云部署.md`，不提交凭据。
- 发布前初始页面为“部署准备中”。首次内容回退恢复该备份；后续回退恢复最近已验证静态备份。若撤销站点，先保存配置和证书记录，再停用该 vhost 并 reload，按本次 RecordId 撤销新增 DNS，保留备份与证书供追溯；不改其它域名。
- 无数据库迁移、资金动作或凭据变更。正式发布 SHA、CI、备份及线上结果在发布完成后记录，不以本节准备状态代替上线证明。


## 2026-11-24 产销溯源演示版升级

用户要求把“养殖端（物联网平台 + 确权小程序）→ 销售端（本网站）”的数据链先用演示数据完整展示，C 端零售与 B 端采购都做，界面现代化、有科技感。设计与范围以 `docs/superpowers/specs/2026-11-24-huahai-market-trace-demo-design.md` 为准，本节只记录交付状态。

- 页面：首页（`#home`）、买好货（`#shop`）、商品详情（`#product/<id>`）、溯源查询与批次档案（`#trace`、`#trace/<批次码>`）、产地基地（`#bases`、`#base/<id>`）、产地采购（`#source`）、交易工作台（`#work`）、购物车/确认订单/演示订单（`#cart`、`#checkout`、`#order/<id>`），以及全站 AI 溯源助手浮层。原四页门户被替换。
- 演示数据（`src/data.ts`）：1 家公司、3 个基地、13 口塘、6 款水产商品对应 6 个完整批次（含转塘、分塘来源链），水质为确定性生成的日均值曲线。只展示 IoT 已有数据类型；用药、施肥、称重生长曲线不展示。检测机构与报告号均为虚构并标注“演示”。
- 边界不变：无后端、无网络请求、无存储；购物车与订单只在当前页面内存中，刷新清空；“模拟支付”不跳转任何支付页面。CSP 未放宽，页面不使用 `style` 属性。
- 验证：`npm test`（严格类型 + 6 项单元测试）；`tests/browser-check.mjs` 8 组交互（批次码容错、未知 ID 空态、筛选深链与返回、档案目录与指标切换、购物车边界与演示下单、AI 助手、基地切换与表单 XSS、四种宽度无横向溢出）。
- 未上线：发布到 `market.huahainongke.com` 需用户另行授权，沿用既有 `huahai-market` 发布目标。

## 2026-11-26 接入真实养殖环境数据（第一步：水质）

依据：[设计](../superpowers/specs/2026-11-26-huahai-market-live-environment-design.md) · [网站侧计划](../superpowers/plans/2026-11-26-huahai-market-live-site.md) · [物联网导出侧计划](../superpowers/plans/2026-11-26-huahai-market-live-iot-export.md)。

**数据怎么来**：物联网服务器每 5 分钟导出一份只含已登记公开塘口的文件 → 官网服务器定时器从内网取回、校验后放到 `/var/www/huahai-market-live/v1/`（不在网站发布目录里，网站发版不会冲掉）→ nginx 以 `/live/v1/index.json`、`/live/v1/pond-<塘代号>.json` 对外提供 → 网页只请求本站这两类文件（安全策略 `connect-src 'self'`），页面可见时每 60 秒刷新。格式见网站侧计划“数据契约 v1”。

**网页上**：产地基地列表真实基地在前标“实时数据”、演示基地标“演示”；新增 `#live/<基地代号>`（真实基地页）和 `#pond/<塘代号>`（真实塘口页：读数格 + 24小时/7天/30天曲线）；首页右侧面板取到真实数据时显示首个有读数的塘。过期与取不到时的表现见设计稿 6.5：单项读数超 30 分钟变灰写明多久前、整份超 15 分钟顶部提示中断且不再标“实时数据”、取不到时真实部分说明“暂时取不到”、首页回到演示面板。

**AI 水质分析（2026-11-28）**：塘口页在读数格之后、“水质走势”之前显示“AI 水质分析”区块，内容为氨氮、亚硝酸盐的数值、范围和风险等级（低/中/高），标“AI 分析”，并说明“由水温、pH、溶氧等实时读数分析得出，不是探头实测”。数据来自 `index.json` 里塘的可选键 `analysis`（`schema` 仍为 1）；没有该键时不显示区块，`NO_DATA` 或分析超过 30 分钟时每项显示“—”和“暂无分析”、不出等级。不显示有毒氨、警戒线、结论、建议；不参与“实时数据/数据中断”判断，不画曲线，不出现在首页面板和基地页。原先塘口页上确定性生成的氨氮、亚硝酸盐演示读数与演示曲线已删除。实施计划见 `docs/superpowers/plans/2026-11-28-huahai-market-ai-analysis.md`。

**本地预览**：`npm run build && LIVE_SAMPLE=1 PORT=4321 node scripts/preview.mjs`（用当前时间的样例代替真实文件；不带 `LIVE_SAMPLE` 时 `/live/` 一律 404，即“数据未接通”的样子）。浏览器检查：`PLAYWRIGHT_MODULE=<爱买买仓库>/tests/node_modules/playwright node tests/browser-check.mjs`（需先在 4319 端口起预览）。

### 官网服务器安装步骤（执行前要用户放行）

1. `python3 --version` 不低于 3.6。
2. `useradd --system --no-create-home --shell /sbin/nologin huahai-live`。
3. `install -d -o huahai-live -g huahai-live -m 0755 /var/www/huahai-market-live/v1`；`install -d -m 0755 /opt/huahai-market-live`。
4. 放入 `huahai-market-site/deploy/live-fetch/fetch_live.py` → `/opt/huahai-market-live/`（0755，root 所有）；两份单元文件 → `/etc/systemd/system/`；按 `huahai-market-live.env.example` 写 `/etc/huahai-market-live.env`（真实内网地址见物联网侧部署文档，不进仓库）。
5. `systemctl daemon-reload && systemctl start huahai-market-live-fetch.service`，看 `journalctl -u huahai-market-live-fetch -n 20`，目录里应出现 `index.json` 和 `pond-yx-00.json`；再 `systemctl enable --now huahai-market-live-fetch.timer`。
6. 按 `huahai-market-site/deploy/market.huahainongke.com.conf` 更新站点配置（新增两个 `/live/` location、CSP 改 `connect-src 'self'`），`nginx -t` 后重载。（本地已用 nginx:stable-alpine 实测：两类文件 200 且 `application/json`，其他文件名、`/live/` 本身 404，POST 403。）
7. `curl -I https://market.huahainongke.com/live/v1/index.json` 应为 200；`/live/v1/other.json`、`/live/` 应为 404。

**发布顺序**：物联网导出上线并确认文件正常 → 官网服务器取回与 nginx → 网站走 PR → main → `huahai-market` 发布。顺序反过来也不会坏：数据未接通时网页显示演示内容和“实时数据暂时取不到”。

**回退**：网站用发布目标自带回退；只停数据：`systemctl disable --now huahai-market-live-fetch.timer` 并清空 `/var/www/huahai-market-live/v1/`，网页自动回到演示内容。

**运行须知**：现场更换盒子或探头后，登记的通道会失效，网页上该项显示“暂无读数”，需在物联网侧重新登记。取消公开某口塘后，下一轮取回会删掉它的曲线文件。
