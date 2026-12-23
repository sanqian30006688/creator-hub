# 内测业务邮件

## 订阅与退订

X 或 Google 用户登录并完成二次验证后，在账号页 `/beta` 的「邮件通知」填写本人邮箱，勾选订阅范围后申请验证码。六位码有效 10 分钟，连续输错 5 次需重新申请。验证码只用于确认收件邮箱。每个账号每分钟最多申请一次，每小时同账号或收件地址最多 3 次，同来源最多 8 次。常见 Gmail 别名合并计数。

订阅默认关闭。用户确认后，新增的达人入驻审核结果和本人参与的小额自助订单提醒才会进入邮件队列。旧通知不补发。订单提醒覆盖邀约、交付、纠纷、模拟结算等，正文只含简短状态与站内链接。站内通知照常保留。

在同一页面关闭订阅会删除保存的邮箱，尚未领取的邮件失去订阅关联。已经发出的请求无法撤回。换邮箱需要重新验证。停用会员时也会移除订阅。

## 邮件模板

验证码、入驻审核和订单事件同时提供 HTML 和纯文字内容。邮件使用固定站内链接，验证码不进入主题或链接。正文无远程图片和跟踪像素。运行 `pnpm exec tsx scripts/preview-billing.tsx` 可在 `.local/billing/preview/index.html` 离线查看五封样例、商业账单及贷项通知单。预览禁用跳转，不会向 Cloudflare 提交任务。更新线上邮件需单独发布 Worker。

## 服务与限额

- Web 与后台任务共用 PostgreSQL。订阅表加密保存收件地址，验证码按地址密文、用户与本次申请派生。审计事件记录操作与策略版本。邮件任务表保存关联及结果，已结束的任务在创建 62 天后清理。
- 领取任务后先提交发送记录，再向 Cloudflare 请求发送。优先处理验证码。跳过已读、状态已变更或已到发送时间满 24 小时的订单提醒。排队和受理均不等于已送达。超时、结果未知或进程中断不自动重发。
- 应用与 Cloudflare 的 SQLite Durable Object 都执行滚动限制，24 小时 100 封，31 天 2,000 封，包含验证码。发送尝试即占额度，达到上限的任务停止发送。边缘只保存任务摘要与时间 31 天。Cloudflare 账户中其他项目的用量须另行核对。
- 内测中心 `/admin?tab=control` 的「API 与任务」提供发送尝试、受理、到期待发及异常统计。异常时可在「安全防护」开启「暂停外部调用」，该操作同时暂停第三方登录等功能。仅停邮件时将两个服务的 `ENABLE_NOTIFICATION_MAIL` 改为 `false` 并重启，仍允许用户退订。

## 发布与恢复

1. 在服务主机为后台任务生成专用 Ed25519 私钥，默认路径是 `/var/lib/creator-hub/notify-ed25519.pem`，可用 `NOTIFICATION_KEY_FILE` 改到别处。仅服务账号可读，权限 0600。把公钥填入 [Worker 配置](../cloudflare/wrangler.jsonc) 的 `PUBLIC_KEY`。私钥不能进入 Git、发布包、浏览器或日志。

   ```bash
   openssl genpkey -algorithm ed25519 -out notify-ed25519.pem
   openssl pkey -in notify-ed25519.pem -pubout -outform DER | base64 -w0
   ```

2. 核对 Cloudflare 已开通域名发信，按[发件人限制](https://developers.cloudflare.com/email-service/configuration/send-bindings/)将发信地址限定为 `src/domain/brand.ts` 里的 `mailFrom`。在仓库根目录执行 `wrangler deploy --config cloudflare/wrangler.jsonc --no-autoconfig`。只绑定精确路径 `<站点域名>/_notify/v1`，关闭预览地址。Worker 会打包 `brand.ts`，改过品牌设置后要重新部署。请求签名覆盖完整正文，时差须在 30 秒以内。轮换密钥应先暂停发信，保留现有计数对象。
3. 从目标应用目录以服务身份执行 `pnpm exec tsx scripts/mail-probe.ts`。预期输出 `MAIL_SIGNATURE_OK`。该请求检查签名、时钟、计数服务与绑定可用性，不发信、不扣发送额度。实际收件需用户主动申请验证。
4. 对当前数据库加密备份，应用迁移 `20261215000500_transactional_mail`，核对原业务记录数量与运行账号权限。仅在 `APP_MODE=direct`、`APP_ORIGIN` 等于 `brand.ts` 的 `origin`、`ENABLE_HTTPS_BETA=true` 的内测站启用 `ENABLE_NOTIFICATION_MAIL=true`。Web 和后台任务须同步切换，复查登录、匿名访问限制及邮件开关。
5. 回滚时关闭发信开关并切回上一版服务，保留新增表与边缘计数。恢复历史备份前保持发信关闭，先核对备份之后的退订和账号停用记录，取消过时待发任务。无法确定用户是否仍同意时清除相应订阅，等待用户重新验证。不得用新任务编号重放历史邮件。
