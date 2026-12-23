# Creator Hub

「推特星图」的开源版。品牌按领域、语言和预算挑选 X（Twitter）创作者，提交合作需求，跟进报价、交付、结算和效果报告。创作者自己申请入驻，设置报价和档期。运营在后台审核、核价、处理纠纷。

An open-source workspace for brands working with X (Twitter) creators. The interface and documentation are in Chinese.

![达人广场](./docs/images/market.webp)

![运营后台](./docs/images/admin.webp)

## 先看这几条

- **已停止维护。** 代码按现状提供，没有售后，不保证回复 issue 和合并请求。
- **默认只在本机运行，数据全部虚构。** 真实收款、模型调用、X 接口和邮件都关着，要自己配置才会启用。
- **商用前先核对 X 的规则。** [X 开发者政策](https://docs.x.com/developer-terms/policy)不允许使用 X API 的服务为发帖等行为付费或收费。本项目用 X 登录核实达人身份，也会调用 X API。能不能用在你的业务里，需要自己向 X 确认，背景见[规格 1.3 节](./SPEC.md#x-policy)。
- **真实收款按英国 Stripe 平台账户编写。** 其他国家的账户要改代码。
- **系统会保存达人和客户的个人信息。** 隐私说明、保存期限和删除申请由开站的人负责，规则见 [规格 4.5 节](./SPEC.md#creator-data)。

## 快速启动

需要 Node.js 24 和 pnpm 12.14.0，不用预装数据库。请用普通用户运行，PostgreSQL 不能以 root 启动。在 Linux 和 macOS 上用过，没有在 Windows 上测试，Windows 建议用 WSL。

```bash
npm install --global pnpm@12.14.0
pnpm install --frozen-lockfile
pnpm demo
```

打开[达人广场](http://127.0.0.1:3216/)、[AI 选人](http://127.0.0.1:3216/match)或[运营后台](http://127.0.0.1:3216/admin)。后台初始密码在 `.local/admin-password`，首次登录要绑定验证器。数据保存在 `.local/postgres`，再次运行 `pnpm demo` 会接着用。

想完整走一遍下单、报价、核款和验收，看[使用说明](./docs/USAGE.md)。

## 换成自己的品牌

仓库里的名称、公司、邮箱和域名都是占位内容。

1. 改 `src/domain/brand.ts`，包括站点名称、网址、邮箱、收款主体和账单信息。
2. 换图标。页头标志是 `src/components/art.tsx` 里的 `Logo`，浏览器图标是 `src/app/icon.svg`，独立首页的图标在 `cloudflare/public/site/`。
3. 改独立首页。`cloudflare/public/site/` 里的文字、链接、`sitemap.xml`、`robots.txt` 和分享图都要换，分享图的源文件是 `promo/share.html`。
4. 改 `cloudflare/public/wrangler.jsonc` 和 `cloudflare/wrangler.jsonc` 里的域名和发信地址。
5. 运行 `pnpm test`。首页或邮件配置里有漏改的地方，测试会报出来。

## 文档

| 文档                                                                                                               | 内容                                               |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------- |
| [使用说明](./docs/USAGE.md)                                                                                        | 演示订单、日常运营、报价测算、各项服务的开关       |
| [部署说明](./docs/DEPLOY.md)                                                                                       | 服务器、数据库、域名入口、真实收款条件、备份和升级 |
| [内测操作手册](./docs/BETA.md)                                                                                     | 账号和登录、访问限制、风控、备份恢复               |
| [达人预约和入驻](./docs/SMALL_ORDERS.md)                                                                           | 准入规则、推荐报价、服务费、模拟小单               |
| [Stripe 沙盒](./docs/STRIPE_CONNECT.md)、[正式托管订单](./docs/STRIPE_LIVE.md)、[纠纷和对账](./docs/SETTLEMENT.md) | 收款、分账、退款和账单样张                         |
| [业务邮件](./docs/EMAIL.md)、[X 私信提醒](./docs/X-NOTICES.md)                                                     | 通知的配置和限额                                   |
| [产品规格](./SPEC.md)                                                                                              | 指标口径、数据结构、接口和验收标准                 |
| [宣传素材](./promo/README.md)                                                                                      | 分享图、配乐、推文和口播模板                       |

## 代码和检查

| 目录                            | 用途                                             |
| ------------------------------- | ------------------------------------------------ |
| `src/domain`                    | 指标、估价、筛选、预算组合、状态转换和品牌设置   |
| `src/contracts`、`src/adapters` | Zod 契约、虚构样本、网页读取、Claude 与 X 客户端 |
| `src/app`、`src/components`     | Next.js 页面和 HTTP 接口                         |
| `src/server`                    | 数据库事务、会话、任务、运营动作和 Stripe        |
| `prisma`                        | 数据模型、迁移和演示种子                         |
| `cloudflare`                    | 独立首页和发信 Worker                            |
| `tests`                         | 单元、数据库集成和 HTTP 流程测试                 |

保持 `pnpm demo` 运行，在另一个终端执行：

```bash
pnpm format:check && pnpm lint && pnpm typecheck && pnpm test
pnpm test:integration
pnpm build && pnpm test:e2e
pnpm backup demo && pnpm backup:verify demo
```

测试在临时库里进行，不需要外部密钥，也不会碰演示数据和管理员的验证器。

## 已知问题

- 争议胜诉并解除冻结后，下一次核对会把这笔订单再次冻结，后台无法继续分账。原因是 Stripe 的 `charge.disputed` 在结案后仍为 `true`，位置在 `src/server/stripe/moves.ts` 的 `verifyCharge`。不会多付或错付。
- 每日对账由后台任务执行。后台任务缺少正式 Stripe 配置时会直接跳过，没有提示。
- 登录等接口有全站总量上限，遇到集中请求会连正常用户一起拦住。开放前请在 Cloudflare 配置限速。
- 达人资料的保存期限大多靠人工检查执行，没有自动清理任务。
- 只有一个运营账号，没有多人权限。验证器和备用码同时丢失时无法自助重置。
- X、Claude 和 Stripe 的自动化测试使用替身响应，接入真实账号后要自己再验证一遍。

## 许可和品牌

代码、文档、插图和 `promo/` 里的素材按 [MIT 许可证](./LICENSE)开放，可以商用、修改和再发布，请保留版权和许可声明。第三方依赖遵循各自的许可证。

「X-Star AI」「KOL Orbit」的名称、图标和 `kolorbit.com` 域名不在开放范围内，请不要用它们命名你的站点。这几样以后只交给一位认真接手的人，有意请在 X 联系 [@starry2023](https://x.com/starry2023)。

本项目与 X Corp.、Stripe、Cloudflare 和 Anthropic 没有关联，相关名称归各自所有者。
