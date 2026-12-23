import Stripe from 'stripe'
import { brand } from '@/domain/brand'
import { isGlobalCountry } from '@/domain/global-regions'
import { bankMethod, globalAccountParams } from './global-recipient'
import { crossBorderRegions, isTransferRegion, stripeRedirectAllowed } from '@/domain/stripe-onboarding'
import { mode, scope } from '../config'
import { checkDemo, db } from '../db'
import { externalAllowed } from '../protection'
import { guard } from '../http'

export function sandboxEnabled() {
  return mode() === 'demo' && process.env.ENABLE_STRIPE_SANDBOX === 'true'
}
export function sandbox() {
  guard(sandboxEnabled(), 'Stripe 沙盒未启用', 'NOT_FOUND', 404)
  checkDemo()
  const key = process.env.STRIPE_SANDBOX_KEY
  const platform = process.env.STRIPE_SANDBOX_ACCOUNT
  guard(
    key && /^[sr]k_test_[a-zA-Z0-9]{16,}$/.test(key) && platform && /^acct_[a-zA-Z0-9]+$/.test(platform),
    '请检查 Stripe 沙盒配置',
    'STRIPE_CONFIG',
    503,
  )
  return { stripe: new Stripe(key, { maxNetworkRetries: 1, timeout: 10000 }), platform }
}
// Live money never shares a key, account selector or data store with the demo.
export function liveEnabled() {
  const e = process.env
  return (
    mode() === 'direct' &&
    e.ENABLE_HTTPS_BETA === 'true' &&
    e.APP_ORIGIN === brand.origin &&
    e.ENABLE_STRIPE_LIVE === 'true' &&
    e.ENABLE_STRIPE_SANDBOX !== 'true' &&
    e.ENABLE_LIVE_ORDERS === 'false' &&
    e.ENABLE_ALIPAY_BACKUP !== 'true' &&
    /^acct_[a-zA-Z0-9]{8,}$/.test(e.STRIPE_LIVE_ACCOUNT ?? '') &&
    /^rk_live_[a-zA-Z0-9]{20,}$/.test(e.STRIPE_LIVE_KEY ?? '') &&
    /^whsec_[a-zA-Z0-9]{20,}$/.test(e.STRIPE_LIVE_WEBHOOK_SECRET ?? '') &&
    e.STRIPE_LIVE_WEBHOOK_SECRET !== e.STRIPE_SANDBOX_WEBHOOK_SECRET
  )
}
export function acceptingPayments() {
  return liveEnabled() && process.env.ENABLE_STRIPE_CHECKOUT === 'true'
}
export function provider() {
  if (!liveEnabled()) return { ...sandbox(), live: false }
  return {
    stripe: new Stripe(process.env.STRIPE_LIVE_KEY!, { maxNetworkRetries: 1, timeout: 10000 }),
    platform: process.env.STRIPE_LIVE_ACCOUNT!,
    live: true,
  }
}
export async function connect() {
  const config = provider()
  const [account, balance] = await Promise.all([
    config.stripe.accounts.retrieve(null),
    config.stripe.balance.retrieve(),
  ])
  guard(
    account.id === config.platform &&
      balance.livemode === config.live &&
      account.country === 'GB' &&
      account.default_currency === 'gbp' &&
      account.charges_enabled &&
      (!config.live || account.payouts_enabled),
    'Stripe 平台、币种或收付款权限不匹配',
    'STRIPE_PLATFORM',
    403,
  )
  return config
}
export type Connection = Awaited<ReturnType<typeof connect>>
export function matches(c: Connection, row: { platform: string; live: boolean }) {
  return (
    row.platform === c.platform &&
    row.live === !!c.live &&
    (c.live ? liveEnabled() && c.platform === process.env.STRIPE_LIVE_ACCOUNT : sandboxEnabled())
  )
}
export async function allowMovement(c: Connection) {
  if (!c.live) return
  guard(liveEnabled() && process.env.ENABLE_STRIPE_TRANSFERS === 'true', '正式分账及退款已暂停')
  await externalAllowed()
}
export function retryable(since: Date) {
  guard(
    Date.now() - since.getTime() < 23 * 3600000,
    '请求已超过安全重试期，请先在 Stripe 核对流水',
    'STRIPE_REVIEW',
  )
}

export function orderUrl(id: string) {
  return process.env.APP_ORIGIN + '/admin/campaigns/' + encodeURIComponent(id)
}

// Only opaque IDs and synthetic sandbox details may leave the demo environment.
export async function recipient(c: Connection, creatorId: string, create = false) {
  if (c.live) {
    guard(!create, '正式入驻仅允许达人本人发起')
    return liveRecipient(c, creatorId)
  }
  const { stripe, platform } = c
  const creator = await db().creator.findUnique({ where: { id: creatorId }, select: { source: true } })
  guard(creator?.source === 'DEMO', '仅支持演示达人')
  const row = create
    ? await db().stripeRecipient.upsert({
        where: { creatorId },
        create: { creatorId, platform },
        update: {},
      })
    : await db().stripeRecipient.findUnique({ where: { creatorId } })
  guard(row && row.platform === platform, '请先在本沙盒绑定收款账户')
  if (!row.account) retryable(row.createdAt)
  const include: Stripe.V2.Core.AccountCreateParams.Include[] = ['configuration.recipient', 'identity']
  const a = row.account
    ? await stripe.v2.core.accounts.retrieve(row.account, { include })
    : await stripe.v2.core.accounts.create(
        {
          include,
          dashboard: 'express',
          defaults: {
            profile: { business_url: 'https://accessible.stripe.com' },
            responsibilities: { fees_collector: 'application', losses_collector: 'application' },
            currency: 'gbp',
          },
          configuration: {
            recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
          },
          contact_email: 'hub-' + creatorId + '@example.com',
          identity: {
            country: 'GB',
            entity_type: 'individual',
            individual: {
              given_name: 'Test',
              surname: 'Creator',
              date_of_birth: { day: 1, month: 1, year: 1902 },
              address: {
                line1: 'address_full_match',
                city: 'London',
                postal_code: 'SW1A 1AA',
                country: 'GB',
              },
              email: 'hub-' + creatorId + '@example.com',
            },
          },
          metadata: { hub_creator: creatorId },
        },
        { idempotencyKey: 'hub-recipient-' + creatorId },
      )
  guard(
    !a.livemode &&
      a.dashboard === 'express' &&
      a.identity?.country === 'GB' &&
      a.metadata?.hub_creator === creatorId &&
      a.id !== platform &&
      (!row.account || row.account === a.id),
    '收款账户归属不符',
  )
  const caps = a.configuration?.recipient?.capabilities?.stripe_balance
  const ready = caps?.stripe_transfers?.status === 'active' && caps.payouts?.status === 'active'
  return db().stripeRecipient.update({ where: { creatorId }, data: { account: a.id, ready } })
}
export async function onboard(c: Connection, campaignId: string, creatorId: string) {
  guard(!c.live && sandboxEnabled(), '仅限测试入驻')
  const r = await recipient(c, creatorId, true)
  if (r.ready) return null
  const url = orderUrl(campaignId)
  const link = await c.stripe.v2.core.accountLinks.create({
    account: r.account!,
    use_case: { type: 'account_onboarding', account_onboarding: { return_url: url, refresh_url: url } },
  })
  guard(stripeRedirectAllowed('creator', link.url), '入驻链接异常')
  return link.url
}

export type RecipientOwner = {
  id: string
  handle: string
  email: string
  country?: string
  entity?: 'individual' | 'company'
}
export async function liveRecipient(c: Connection, creatorId: string, owner?: RecipientOwner) {
  guard(c.live && liveEnabled() && c.platform === process.env.STRIPE_LIVE_ACCOUNT, '正式平台不匹配')
  const client = db()
  const row = await client.stripeRecipient.findUnique({ where: { creatorId } })
  guard(row?.memberId && row.handle && row.platform === c.platform, '请先由运营关联已审核的 X 店铺')
  const store = await client.creatorStore.findUnique({
    where: { memberId: row.memberId },
    include: { member: { select: { disabledAt: true, provider: true } } },
  })
  guard(
    store?.handle === row.handle &&
      store.reviewStatus === 'approved' &&
      store.member.provider === 'x' &&
      !store.member.disabledAt,
    '达人身份或审核状态异常',
  )
  guard(!owner || (owner.id === row.memberId && owner.handle === store.handle), '请核对收款账户本人')
  guard(!row.prebound || owner, '运营尚未核实商业授权')
  const country = row.account ? row.globalCountry : owner?.country
  const global = isGlobalCountry(country)
  guard(!row.globalCountry || global, '收款地区异常')
  const include: Stripe.V2.Core.AccountCreateParams.Include[] = global
    ? ['configuration.recipient', 'identity', 'defaults']
    : ['configuration.recipient']
  let a: Stripe.V2.Core.Account
  if (row.account) {
    a = await c.stripe.v2.core.accounts.retrieve(row.account, { include })
  } else {
    guard(
      owner && owner.id === row.memberId && owner.handle === store.handle,
      '请达人本人先完成 Stripe 入驻',
    )
    guard(
      isTransferRegion(owner.country) || isGlobalCountry(owner.country),
      '请选择本人真实居住地或企业注册地。若页面没有地区选项，请刷新达人工作台。',
      'STRIPE_REGION',
      422,
    )
    guard(owner.email.trim(), '请填写本人的 Stripe 联系邮箱', 'INVALID_INPUT', 422)
    const profile = await client.creator.findUnique({ where: { id: creatorId } })
    guard(row.prebound ? !profile : profile && scope(profile, 'commercial'), '达人授权已失效')
    if (global)
      guard(
        owner.entity === 'company' || owner.entity === 'individual',
        '请选择个人或企业收款主体',
        'STRIPE_ENTITY',
        422,
      )
    await externalAllowed()
    if (Object.hasOwn(crossBorderRegions, owner.country)) {
      // Country specs apply to the corridor, not the platform or person. Check
      // before sending contact details. Only the two active capabilities below
      // can make a linked recipient eligible for a real order.
      const [source, destination] = await Promise.all([
        c.stripe.countrySpecs.retrieve('GB'),
        c.stripe.countrySpecs.retrieve(owner.country),
      ])
      guard(
        source.id === 'GB' &&
          source.supported_transfer_countries.includes(owner.country) &&
          destination.id === owner.country,
        'Stripe 暂未开放该地区的跨境转账，请联系运营。请勿改填其他地区。',
        'STRIPE_REGION',
        422,
      )
    }
    await client.stripeRecipient.updateMany({
      where: { creatorId, startedAt: null },
      data: { startedAt: new Date() },
    })
    const r = await client.stripeRecipient.findUniqueOrThrow({ where: { creatorId } })
    // This operation uses the v2 account API. Keep the same key for pre-fix failures
    // and stop before the 30-day v2 replay window ends. Payment retries are unchanged.
    guard(
      r.startedAt && Date.now() - r.startedAt.getTime() < 29 * 86400000,
      '本次开户等待时间过长，请运营先核对 Stripe 记录，避免重复开户',
      'STRIPE_REVIEW',
    )
    a = await c.stripe.v2.core.accounts.create(
      global
        ? globalAccountParams(owner, creatorId)
        : {
            include: [...include, 'identity'],
            dashboard: 'express',
            contact_email: owner.email,
            defaults: {
              responsibilities: { fees_collector: 'application', losses_collector: 'application' },
            },
            // Express requires transfers at creation. This locks the country, so the
            // owner selects it explicitly. Never infer it from the platform or bank.
            identity: { country: owner.country },
            configuration: {
              recipient: { capabilities: { stripe_balance: { stripe_transfers: { requested: true } } } },
            },
            metadata: { hub_creator: creatorId, hub_member: row.memberId },
          },
      // Preserve the existing creation key across upgrades and retries.
      { idempotencyKey: 'live-recipient-' + creatorId + '-' + row.memberId },
    )
  }
  guard(
    a.livemode === true &&
      a.id !== c.platform &&
      (global
        ? a.metadata?.hub_route === 'global' &&
          a.identity?.country?.toUpperCase() === country &&
          (row.account || a.identity?.entity_type === owner?.entity)
        : a.dashboard === 'express' && a.metadata?.hub_route !== 'global') &&
      a.metadata?.hub_creator === creatorId &&
      a.metadata?.hub_member === row.memberId &&
      (row.account ? row.account === a.id : a.identity?.country?.toUpperCase() === owner?.country),
    'Stripe 收款账户与已核实达人不匹配',
  )
  const caps = a.configuration?.recipient?.capabilities?.stripe_balance
  const method = global
    ? await bankMethod(c, a, country, row.payoutMethod).catch(async (err) => {
        await client.stripeRecipient.updateMany({
          where: {
            creatorId,
            memberId: row.memberId,
            platform: c.platform,
            account: row.account,
            payoutMethod: row.payoutMethod,
          },
          data: { account: a.id, globalCountry: country, ready: false },
        })
        throw err
      })
    : null
  const ready = global
    ? !!method
    : caps?.stripe_transfers?.status === 'active' && caps.payouts?.status === 'active'
  return client.stripeRecipient.update({
    where: {
      creatorId,
      memberId: row.memberId,
      platform: c.platform,
      payoutMethod: row.payoutMethod,
      OR: [{ account: null }, { account: a.id }],
    },
    data: {
      account: a.id,
      ready,
      globalCountry: global ? country : null,
      payoutMethod: method ?? row.payoutMethod,
    },
  })
}
