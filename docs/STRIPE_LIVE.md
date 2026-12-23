# 正式托管订单的首单操作手册

这套流程会动用真实资金，默认关闭。开启条件见[部署说明](DEPLOY.md#真实收款)，要求 Stripe 平台账户的国家为英国、默认币种为英镑。

`src/domain/brand.ts` 里的 `merchant` 是付款页展示的合同卖方、收款方及退款方，必须和 Stripe 账户的主体一致。下文称为「收款主体」。品牌以美元支付，平台在交付验收后按分项确认 Stripe Connect 转账。这里的「托管」指运营管理投放流程，不能宣传为银行托管或担保交易。代收、税务和消费者保护的责任由部署方自行核实。

下表和正文里的路径都接在站点地址 `APP_ORIGIN` 后面。

| 入口 | 可做的事 | 限制 |
| --- | --- | --- |
| 达人工作台 `/creator` | 用本人 X 身份申请店铺，获关联后前往 Stripe 入驻 | 各地区、各领域均可申请。证件和银行资料仅提交至 Stripe |
| 达人广场 `/` | 品牌选择已上架的达人提交正式需求 | 历史体验单和仅持有查单码的人不能获得正式付款权限 |
| 我的投放 `/orders` | 下单人核对含税报价，前往 Stripe Checkout 一次性支付并查看收据 | 需要下单账号和有效查单授权。正式单只提供 Stripe 收据，不出 SAMPLE 样张 |
| 运营后台 `/admin` | 核对合同、收款人、税额、流水与分账 | 禁止代付、私下转账和人工改成已付款。只对核实后的分项执行正式操作 |

## 从零开始

1. 达人用本人 X 登录，绑定验证器，提交作品、报价与排期。运营核实账号与作品归属，审核店铺并上架。不得代填身份或收款资料。
2. 已审核且在有效档期内的店铺直接进入广场和 AI 选人。本人可以预览，不能自购。品牌可在达人预约 `/deals` 选一位达人，核对原币参考价，填写期望日期和美元预算，提交正式需求并保存查询码。此时生成待接单的正式投放订单，不预收款或承诺排期。收款服务关闭时不接受新预约。
3. 运营在投放订单 `/admin?tab=orders` 打开需求，核实作品、达人身份、档期和商业授权，在「核实授权并关联接单」中填写本人 X 用户名、凭证编号、授权有效期。仅登记可追溯的凭证编号。首次核实后生成内部合作档案和本人收款关联，已有绑定不能覆盖。通知达人回到工作台完成 Stripe 认证。若档期或价格不再可用，联系品牌重新确认后取消旧需求并重新提交。
4. 登记邀约，确认合作形式、排期和美元到手金额。原托管投放车订单仍需在「Stripe Connect」区逐项核实并关联已授权的收款人。绑定有误时停止该单、保留证据并复核。品牌应付包含达人报酬、服务费和核定税额。报价前核算支付费、换汇、潜在退款、税额及运营成本。
5. 达人回到工作台，在「托管合作 · Stripe 收款」首次填写本人邮箱，并选择真实的个人居住地或企业注册地，确认后进入 Stripe Express 托管入驻。返回后选择「核验状态或继续入驻」。必须在 Stripe 端取得分账和提现两项有效权限。重新核对所有达人并确认与品牌非同一账号。
6. 运营逐单核对收款主体的合同、客户地区、适用税务依据、总价、交付及退款条款。核对达人报酬和品牌服务费，填写已含税额（美元）和可追溯的合同与税务审核编号，选择「审核并锁定报价」。不默认填零。总价、税费或达人有变，应先撤销未付收银台并确认旧链接不能付款，再重新审核。
7. 品牌本人在「我的投放」打开标有「正式托管」的新单，确认收款主体和含税总额后支付。网页跳回、截图或银行扣款通知均不能证明平台已核款。等服务端核对 Checkout、PaymentIntent、Charge 和余额明细。如状态滞后，运营选择「同步流水」，避免重复付款。
8. 运营按照合同核对发布链接、时间、留存及验收记录。通过首验、终验或纠纷裁定后，逐笔核对收款人、币种和可付金额，手动确认分账。记录 Connect 转账结果，银行到账须另核实。首单需对照 Stripe 后台的实收、处理费、汇兑、分账、退款和实际到账记录。

## 账户和币种

品牌订单以 USD 计价。系统读取原扣款的实际入账毛额和手续费，支持 GBP、USD、EUR、HKD 四种余额明细，按美元分项占比折算分账。退款按原始美元扣款处理。运营不能自行指定银行到账币种。

### 由 Stripe 管理收款账户

创作者申请、展示和筛选不以地区、银行或 AI 内容为条件。创建 Express 收款账户前，达人本人选择真实的个人居住地或企业注册地。根据 [Stripe 账户配置](https://docs.stripe.com/connect/accounts-v2/connected-account-configuration)和[托管入驻要求](https://docs.stripe.com/connect/hosted-onboarding?accounts-namespace=v2)，申请 recipient 的 stripe_transfers 能力时同时指定 dashboard 和地区，开户后地区锁定。所在地区未开放时暂停收款认证，避免用银行所在地或平台主体所在地代填。不要向运营提供银行资料，也不要用任意外部账户编号替代平台关联。

可接收转账的地区以自己账户的 [Express 入驻设置](https://dashboard.stripe.com/settings/connect/onboarding-options/countries)为准。部分地区只提供支付功能，不能据此接收平台分账。代码里的地区清单在 `src/domain/stripe-onboarding.ts` 和 `src/domain/global-regions.ts`，按 2026-12-16 的情况整理，启用前请重新核对。不得把英国平台主体、钱包币种或持有某地银行账户当作达人的收款资格证明。

美国和加拿大另设[跨境转账申请](https://docs.stripe.com/connect/connect-cross-border-payouts)。平台通过 Accounts v2 显式申请转账能力，使用独立收款与转账，不使用 `on_behalf_of`。创建前核对[英国转账目的地与收款地规范](https://docs.stripe.com/api/country_specs/object)。国家规范只说明该线路可申请，无法证明某个平台或个人已获批。若开户被拒，凭排查编号核对，保持待核价，不更换地区，不向达人承诺可收款。已有账户按原身份继续核验。冰岛、摩纳哥、圣马力诺虽在英国目的地清单中，未查到匹配的本地开户规范，暂不开放。

中国大陆、中国香港、新加坡、新西兰等需另行核验 [Global Payouts](https://docs.stripe.com/global-payouts/recipient-countries) 等渠道。预览申请、账户开通及站内结算接入是不同步骤。未完成确认、接入和对账验证前请保留原预约，不安排交付或收款。不要经聊天收集达人证件、银行资料或一次性入驻链接。

入驻链接由 Stripe 签发，仅限本人使用一次，过期后在工作台重新生成。若出现排查编号，运营可在 Stripe Workbench 核对请求状态，不收集完整链接、验证码或证件。对于原先开户被拒且未产生账户的申请，刷新后由本人选择地区并重试，保留原开户幂等键。已有账户只核验或继续，不重新创建。

锁定报价、发起支付及发起分账时，以绑定账户与店铺身份一致、Stripe 返回的 `stripe_transfers` 和 `payouts` 均为 `active` 为准。运营继续逐单核实合同及税额，验收后手动确认转账。[跨境分账](https://docs.stripe.com/connect/connect-cross-border-payouts)资格和实际到账以 Stripe 处理结果为准。

## 异常处理与停用

- 有冻结、争议、账实不符或在途流水时先停止操作。保全合同版本、验收证据、Stripe 对象编号及事件时间。拒付需在 Stripe 后台按案件期限处理，未经核实不追加退款。
- 争议全部结案、没有败诉，且退款金额与本单一致时，在订单的「Stripe Connect」区选择「争议已结案，核账后解除暂停」，之后可以继续分账。同一笔扣款出现新争议、进入申诉或改判败诉时，下一次核对会再次冻结。
- 根据裁定核算已付、应付与应退。已超付的部分先冲回原分账，核对成功后再原路退款。原分账不会因为退款自动全部冲回，见 [Stripe 独立收款和转账](https://docs.stripe.com/connect/separate-charges-and-transfers)。勿以线下补付替代。
- 请求超时先核对原流水，同一操作沿用原幂等键。无外部编号的资金操作超过 23 小时不自动重发，先查 Stripe 日志。创建收款账户使用 [Stripe v2 的 30 天幂等窗口](https://docs.stripe.com/api-v2-overview#idempotency)，保留原键，首次尝试满 29 天转人工核对。不要为绕过限制新建重复付款。
- 停新单时将 `ENABLE_STRIPE_CHECKOUT` 设为 false 并重启网页。已发出的收银台需要另行核对及撤销。暂停新分账、冲回和退款时关闭 `ENABLE_STRIPE_TRANSFERS`。保留回调和核款能力直到所有在途款项结清。不要切换支付宝兜底。
- 回滚应用前检查有无真实在途交易。若已有实际支付，暂停新业务并保留兼容的回调和对账能力。不可使用旧库覆盖已发生的资金记录。

## 服务配置及验证

- 仅 HTTPS 的 direct 工作台启用。网页服务读取受保护的独立配置，包含 `STRIPE_LIVE_ACCOUNT`、`STRIPE_LIVE_KEY`、`STRIPE_LIVE_WEBHOOK_SECRET`。只允许受限正式密钥。禁止把凭据放进构建包、站点静态文件、仓库、工单或命令行参数。后台任务要加载同一份配置，每日对账由它执行。缺少时对账会直接跳过，不会报错。
- 正常营业时开启 `ENABLE_STRIPE_LIVE`、`ENABLE_STRIPE_CHECKOUT`、`ENABLE_STRIPE_TRANSFERS`。人工核款 `ENABLE_LIVE_ORDERS` 必须显式为 false。保持支付宝备用及 Stripe 沙盒关闭。不能同时开启人工收款和正式 Stripe。
- Stripe 平台账户的快照事件发往 `<APP_ORIGIN>/api/stripe/webhook`。订阅 `checkout.session.completed`、`checkout.session.expired`、`charge.dispute.created`、`charge.dispute.updated`、`charge.dispute.closed`、`charge.dispute.funds_withdrawn`、`charge.dispute.funds_reinstated`、`charge.refunded`、`refund.created`、`refund.updated`、`refund.failed`、`transfer.created`、`transfer.reversed`。回调按原始请求体验签，仅处理匹配的正式平台订单。
- 在隔离的服务环境运行 `node --import tsx scripts/stripe-probe.ts --endpoint`，检查账户、余额模式、各项读取权限、英国银行规格及公网回调。脚本不读取配置文件，需要由服务环境提供全部变量。探测只生成无业务动作的诊断事件，篡改请求应返回 400，正确签名应返回 200。此探测不能证明真实写权限、持卡人支付、Stripe 实际投递、分账或银行到账成功。
- 正式环境的首单由真实用户按上述流程操作，不要在正式环境制造测试交易。

## 每日对账和余额保底

- 后台任务每个 UTC 日运行一次对账，只读取 Stripe，把近 120 天的正式收款和站内记录逐笔比对。账实不符时冻结该单，并把结果写入审计记录。冻结后先在 Stripe 核对，再决定是否解冻。
- 同一个 Stripe 账户可能还有别的业务。分账和全球打款前，系统会把其他业务最近 180 天的收入留在余额里，用来应付它们的退款和争议，余额不够时拒绝转账。这个天数是 `src/domain/stripe.ts` 的 `FLOOR_DAYS`。账户只用于本站时，保底金额为零，不影响操作。
- 本站创建的 Stripe 对象都带 `metadata[business]`，值为 `brand.ts` 的 `stripeTag`。回调遇到其他值会直接忽略。上线后不要再改这个值。
