# 部署说明

面向会管理 Linux 服务器的人。这里介绍的是一台服务器上的最小部署：一个 PostgreSQL、一个网页进程、一个后台任务，由 Cloudflare Tunnel 转发访问。

访问限制依赖 Cloudflare 提供的来源信息。换用别的反向代理，要先改 `src/server/request-limits.ts` 的来源识别，否则所有访客会共用同一份额度。

## 准备

- 一台 Linux 服务器，装好 Node.js 24、pnpm 12.14.0 和 PostgreSQL 17。
- 一个接入 Cloudflare 的域名。站点用子域名，例如 `app.example.com`，主域可以放[独立首页](#独立首页)。
- Google 或 X 的 OAuth 应用，至少一种，用于用户登录。达人入驻只能用 X。
- 改好的[品牌设置](../README.md#换成自己的品牌)。`brand.ts` 的 `origin` 就是站点地址。

下文假设代码在 `/opt/creator-hub`，用普通用户 `hub` 运行。

## 数据库

数据库必须在本机，库名必须是 `hub_direct`，应用启动时会检查。密码只用字母和数字。

```sql
CREATE ROLE hub LOGIN CREATEDB PASSWORD '换成随机密码';
CREATE DATABASE hub_direct OWNER hub;
```

`CREATEDB` 供备份恢复演练新建临时库。PostgreSQL 只监听 `127.0.0.1`，不要对外开放端口。

## 配置

```bash
cd /opt/creator-hub
pnpm install --frozen-lockfile
pnpm setup:local direct
```

命令会生成 `.local/direct.env` 和初始后台密码 `.local/direct-password`，并填好随机密钥。接着修改 `.local/direct.env`：

```dotenv
APP_ORIGIN=https://app.example.com
ENABLE_HTTPS_BETA=true
DATABASE_URL=postgresql://hub:数据库密码@127.0.0.1:5432/hub_direct
DIRECT_URL=postgresql://hub:数据库密码@127.0.0.1:5432/hub_direct
GOOGLE_OAUTH_CLIENT_ID=
GOOGLE_OAUTH_CLIENT_SECRET=
X_OAUTH_CLIENT_ID=
X_OAUTH_CLIENT_SECRET=
```

- `APP_ORIGIN` 用小写域名，不带端口、路径和末尾斜线。
- `SESSION_SECRET` 和 `DATA_ENCRYPTION_KEY` 丢失后，已有账号无法登录，加密内容无法读取。请离机保存一份，不要更换。
- 服务器上不要放 `.env`。Next.js 会自动读取它，演示配置可能混进来。

在 Google 和 X 的后台登记回调地址：

```text
https://app.example.com/api/login/callback/google
https://app.example.com/api/login/callback/x
```

## 建表、构建和启动

```bash
DOTENV_CONFIG_PATH=.local/direct.env pnpm exec prisma migrate deploy
pnpm build
```

不要运行 `pnpm db:prepare`，它会写入演示数据。

网页进程 `/etc/systemd/system/creator-hub-web.service`：

```ini
[Unit]
Description=Creator Hub web
After=network-online.target postgresql.service
Wants=network-online.target

[Service]
User=hub
WorkingDirectory=/opt/creator-hub
EnvironmentFile=/opt/creator-hub/.local/direct.env
Environment=NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
ExecStart=/usr/bin/node node_modules/next/dist/bin/next start --hostname 127.0.0.1 --port 3217
Restart=always
RestartSec=10

[Install]
WantedBy=multi-user.target
```

后台任务 `/etc/systemd/system/creator-hub-worker.service` 只有这几行不同：

```ini
Description=Creator Hub worker
ExecStart=/usr/bin/node --import tsx scripts/worker.ts
```

`/usr/bin/node` 换成 `which node` 的结果。两个服务各开一个进程即可，网页的部分访问限制记在进程内存里，多开会让限制失准。

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now creator-hub-web creator-hub-worker
curl -s -o /dev/null -w '%{http_code}\n' \
  -H 'Host: app.example.com' -H 'X-Forwarded-Proto: https' http://127.0.0.1:3217/beta
```

返回 200 说明网页正常。返回 403 说明 `Host` 或 `X-Forwarded-Proto` 和 `APP_ORIGIN` 对不上。

## 域名入口

在 Cloudflare 建一条 Tunnel，把站点域名转发到本机端口。用[配置文件](https://developers.cloudflare.com/tunnel/features/locally-managed-tunnels/configuration-file/)管理时写成：

```yaml
ingress:
  - hostname: app.example.com
    service: http://127.0.0.1:3217
  - service: http_status:404
```

- 保留原始 `Host`，不要设置 `httpHostHeader`。
- 不要开启 Cloudflare 的 “Remove visitor IP headers”，应用按 `CF-Connecting-IP` 区分来源，见 [Cloudflare 请求头](https://developers.cloudflare.com/fundamentals/reference/http-headers/)。
- 防火墙不要放行 3217 和 5432。绕过 Tunnel 直连的人可以伪造来源头。
- 正式开放前，在 Cloudflare 给 `/api/login/` 和 `/api/admin/session` 加限速规则。

打开 `https://app.example.com/admin`，用 `.local/direct-password` 登录，绑定验证器并保存备用码。随后按[内测操作手册](BETA.md)检查登录、限流和紧急暂停。

## 独立首页

`cloudflare/public/site` 是纯静态首页，和应用分开部署。改好文字、链接和 `cloudflare/public/wrangler.jsonc` 里的域名后执行：

```bash
npx wrangler deploy --config cloudflare/public/wrangler.jsonc
```

## 业务邮件

通知邮件由另一个 Worker 发送，默认关闭。步骤见[邮件说明](EMAIL.md#发布与恢复)。

## 真实收款

默认关闭。开启前先读[正式托管订单的首单手册](STRIPE_LIVE.md)，确认你有资格代收和分账，并在 Stripe 后台开通 Connect。代码会检查以下条件，有一项不符就无法收款：

- Stripe 平台账户的国家是英国，默认币种是英镑，收款和提现都已开通。
- `brand.ts` 的 `origin` 与 `APP_ORIGIN` 完全一致。`merchant` 由你自己核对，要填 Stripe 账户的主体。
- 使用受限正式密钥 `rk_live_`，不接受 `sk_live_`。
- 开关和密钥如下，网页和后台任务加载同一份：

```dotenv
ENABLE_STRIPE_LIVE=true
ENABLE_STRIPE_CHECKOUT=true
ENABLE_STRIPE_TRANSFERS=true
ENABLE_LIVE_ORDERS=false
ENABLE_ALIPAY_BACKUP=false
STRIPE_LIVE_ACCOUNT=acct_...
STRIPE_LIVE_KEY=rk_live_...
STRIPE_LIVE_WEBHOOK_SECRET=whsec_...
```

回调地址和要订阅的事件见[服务配置及验证](STRIPE_LIVE.md#服务配置及验证)。首单前先在演示环境跑完 [Stripe 沙盒](STRIPE_CONNECT.md)。

## 备份、恢复和升级

```bash
pnpm backup direct            # 加密备份到 .local/backups/direct
pnpm backup:verify direct     # 恢复到临时库并逐表核对，再删除临时库
pnpm backup:prune direct      # 列出超过 35 天的备份，加 --apply 才删除
```

备份文件要同步到别处，密钥 `.local/direct.backup-key` 和 `.local/direct.env` 分开保管，缺一样都无法恢复。

恢复时先停掉两个服务，再执行：

```bash
pnpm backup:restore direct    # 恢复到一个新库，输出库名
```

```sql
ALTER DATABASE hub_direct RENAME TO hub_direct_old;
ALTER DATABASE hub_direct_restore_xxxxxxxxxxxx RENAME TO hub_direct;
```

重新启动前，核对备份之后发生的退订、删除申请、授权撤回和资金流水，避免恢复旧权限或重复付款。

升级时先备份，停掉两个服务，更新代码，再依次执行 `pnpm install --frozen-lockfile`、数据库迁移、`pnpm build`，最后启动服务。

## 开放之前

- 准备自己的隐私说明和服务条款。达人看到的保存期限来自 `src/domain/creator-rights.ts`，要和 [规格 4.5 节](../SPEC.md#creator-data) 一致。订单保留 6 年是按英国要求写的，其他地区请两处一起改。
- 核对 X API 能否用于你的业务，见[规格 1.3 节](../SPEC.md#x-policy)。
- 每项付费服务先设小额日预算，核对实际扣费后再放开。
- 做一次恢复演练，确认备份能用。
