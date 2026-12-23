# Stripe Connect 沙盒联调

本功能只在本地 demo 模式按需开启。运营从订单页打开 Stripe 托管收银台，品牌使用测试卡支付美元。每位虚拟达人使用独立的英国 Express 子账户。达到验收节点或完成纠纷裁定后，运营按分项发起英镑转账。该沙盒不操作真实资金。正式托管流程见[首单手册](STRIPE_LIVE.md)。

Stripe 是主要渠道，独立支付宝[备用登记](SETTLEMENT.md#alipay)默认关闭。沙盒平台账户的国家须为英国、默认币种须为英镑。

## 一次沙盒实测记录

2026-12-15 在英国沙盒完成一笔两位达人的订单。两名虚拟达人均通过 [Accounts v2](https://docs.stripe.com/connect/accounts-v2/account-creation) 和 [Stripe 托管入驻](https://docs.stripe.com/api/v2/core/account-links/create) 完成测试。支付、转账、冲回和退款都调用 Stripe 测试 API。24 小时和 7 天验收使用测试进程内的模拟时钟，应用的验收规则保持原样。

| 步骤 | 美元账本 | Stripe 沙盒结果 |
| --- | ---: | --- |
| 首次刷卡 | $0 | 卡被拒绝，未入账 |
| 更换英国测试卡 | $1,000.00 | 入账毛额 £778.70，手续费 £27.45 |
| 两人各付 80% | $320.00 × 2 | 各 £249.18 |
| 两人各补 20% | $80.00 × 2 | 各 £62.30 |
| 第二项裁定为 80% | 追回 $80.00 | 从第二人最后一笔冲回 £62.30 |
| 品牌原路退款 | 退 $100.00 | 英镑余额扣减 £77.87 |
| 最终结果 | 品牌净付 $900，达人净得 $720，平台服务费 $180 | 达人分别净得 £311.48 和 £249.18，扣收款手续费后平台留存 £112.72 |

本例服务费是报价和采购价之差。20% 仅是这张订单的比例。测试手续费、汇率和退款换算只适用于此次记录。留存未扣人工、API、税费及其他运营成本。Stripe 转账成功只证明款项已分配给子账户，未验证外部银行到账。

## 本地复现

1. 准备独立工作区，安装锁定依赖并运行 `pnpm setup:local`。确认 `.env` 使用 `APP_MODE=demo`、本机专用端口和独立数据库。保留所有正式业务开关的关闭状态。
2. 将以下四项配置放进仅本机用户可读的 `.env.local`，用沙盒自己的值填写。不要提交密钥、把密钥写入命令参数或使用任何 `NEXT_PUBLIC_` 前缀。新建配置文件时建议先设置 `umask 077`。
3. 用 [Stripe CLI](https://docs.stripe.com/stripe-cli/install) 连接对应的沙盒。只在 CLI 进程中提供测试用 `STRIPE_API_KEY`。将下方命令中的 3216 替换成实际的 APP_ORIGIN 端口。把 CLI 输出的签名密钥填进配置文件，切换 CLI 会话后重新核对。应用不需要公网隧道。
4. 启动 `pnpm demo`，应用会执行迁移、保留已有演示数据并载入测试达人。在另一个终端执行 `pnpm stripe:fixture` 创建两人已报价的订单。每次调用都会新建一单，仅写本地数据库。打开输出地址并使用运营账号和动态码登录。
5. 在「Stripe Connect」中逐人点击「测试入驻」。只能使用 Stripe 自带的测试电话号码、验证码和测试银行。回到订单点「核验入驻」。转账和提现权限均为 active 后才可放款。已有绑定会复用。
6. 点击「打开测试收银台」，确认显示沙盒和订单金额。按 [Stripe 测试卡文档](https://docs.stripe.com/testing) 先尝试拒付卡，再使用英国成功卡。回到订单刷新，必要时点「同步流水」。如需重新报价，先「关闭未付收银台」，服务端确认会话已过期后才解除锁价。
7. 在结算中心按[验收与纠纷规则](SETTLEMENT.md)登记凭证，回到 Connect 面板逐人执行分账。可在新单上用双方举证和明确裁定验证即时结算。按 80% 裁定时，对应达人获得 $320，品牌应退 $100。已足额付给该达人时先冲回多付部分。多笔需逐笔冲回。
8. 结清后运行 `pnpm stripe:verify <订单ID>`。使用页面 URL 最后一段本地 ID。此命令只读，独立核对 Stripe 原始扣款、实际余额交易、全部分账、冲回、退款及本地成功流水。金额不符、未结清、在途或止付时返回非零退出码。

```dotenv
ENABLE_STRIPE_SANDBOX=true
STRIPE_SANDBOX_ACCOUNT=
STRIPE_SANDBOX_KEY=
STRIPE_SANDBOX_WEBHOOK_SECRET=
```

```sh
stripe listen --events checkout.session.completed,checkout.session.expired,charge.dispute.created,charge.refunded,refund.created,refund.updated,refund.failed,transfer.created,transfer.reversed --forward-to http://127.0.0.1:3216/api/stripe/webhook
```

## 资金和故障处理

- [收款与转账分离](https://docs.stripe.com/connect/separate-charges-and-transfers)。收银台与支付意图绑定同一个本地随机 ID。后端核对平台、测试标记、实收金额、币种、支付意图和扣款状态。回跳本身不会入账。分账使用原始扣款作为 `source_transaction`，用 `transfer_group` 归集一单多笔。
- 所有金额使用整数最小单位。美元是报价和验收账本的单位，英镑是本沙盒的余额币种。按原始扣款入账毛额的比例换算，分期按累计值取差。账本手续费按相同比例折回美元，独立对账命令读取退款实际英镑余额交易。
- `POST /api/admin/stripe/[id]` 需要运营二次验证会话、同源请求、CSRF 和版本号。客户端只能选择订单、分项和操作。金额、币种、目标账户和原始流水均由服务端确定。已绑定收银台的订单禁止人工核款、人工新增及核销资金流水。
- `POST /api/stripe/webhook` 按[原始报文验签](https://docs.stripe.com/webhooks)，只接收平台测试事件。重复事件按事件 ID 去重，乱序事件回查渠道，通知不能触发新增放款。收款、流水确认和版本递增在订单锁内完成。
- 网络超时先「同步流水」。待核对的出款保留额度，重试原请求使用同一幂等键。超过 23 小时仍没有可核验编号时停止自动重发，需核对 Stripe 记录。发现渠道争议或无法匹配的资金变动时冻结本单，沙盒未提供跳过核查的解冻按钮。
- 正式环境需要单独设计授权、KYC、出款资格、资金损失责任、退款和汇差会计、争议关闭及银行到账核验。当前接入拒绝正式密钥。关闭测试时停止 CLI 和演示服务，移除本地开关。
