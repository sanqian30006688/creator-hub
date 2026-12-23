import type Stripe from 'stripe'
import { globalRoute, isGlobalCountry } from '@/domain/global-regions'
import { guard } from '../http'
import type { Connection, RecipientOwner } from './client'

// A Global Payouts recipient has a bank capability, not an Express dashboard.
export function globalAccountParams(
  owner: RecipientOwner,
  creatorId: string,
): Stripe.V2.Core.AccountCreateParams {
  const route = globalRoute(owner.country)
  guard(
    route && owner.country && (owner.entity === 'individual' || owner.entity === 'company'),
    '请核实收款主体和收款地区',
    'STRIPE_ENTITY',
    422,
  )
  return {
    contact_email: owner.email,
    display_name: '@' + owner.handle,
    identity: { country: owner.country, entity_type: owner.entity },
    configuration: {
      recipient: { capabilities: { bank_accounts: { [route.rail]: { requested: true } } } },
    },
    include: ['identity', 'configuration.recipient', 'defaults'],
    metadata: { hub_creator: creatorId, hub_member: owner.id, hub_route: 'global' },
  }
}

export async function bankMethod(
  c: Connection,
  a: Stripe.V2.Core.Account,
  country: string,
  prior?: string | null,
) {
  guard(
    c.live &&
      a.livemode &&
      isGlobalCountry(country) &&
      a.identity?.country?.toUpperCase() === country &&
      a.id !== c.platform &&
      a.metadata?.hub_route === 'global',
    '全球收款身份核对失败',
  )
  const route = globalRoute(country)!
  const caps = a.configuration?.recipient?.capabilities
  if (caps?.bank_accounts?.[route.rail]?.status !== 'active') return null
  // Always scope this request to the verified recipient. Never substitute a
  // platform bank account, or change a previously pinned destination silently.
  const methods = await c.stripe.v2.moneyManagement.payoutMethods.list(
    { limit: 100, usage_status: { payments: ['eligible'] } },
    { stripeContext: a.id },
  )
  const choices = methods.data.filter(
    (m) =>
      m.livemode &&
      !m.archived &&
      !m.restricted &&
      m.usage_status.payments === 'eligible' &&
      m.type === 'bank_account' &&
      m.bank_account?.country.toUpperCase() === country &&
      m.bank_account.supported_currencies.some((currency) => currency.toLowerCase() === route.currency),
  )
  const selected = prior || a.defaults?.payout_methods?.[route.currency]
  if (selected) {
    guard(
      choices.some((m) => m.id === selected),
      '原绑定或默认收款方式无法核验，请联系运营核对，勿重复绑定。',
      'STRIPE_METHOD',
      409,
    )
    return selected
  }
  guard(
    choices.length < 2 && !methods.next_page_url,
    '请先在 Stripe 明确默认收款方式，再核验状态。',
    'STRIPE_METHOD',
    409,
  )
  return choices[0]?.id ?? null
}

export async function fundingAccount(c: Connection) {
  guard(c.live && c.platform === process.env.STRIPE_LIVE_ACCOUNT, '全球打款平台不匹配')
  // Stripe caps this endpoint at 20 rows. Any additional page fails the uniqueness check.
  const list = await c.stripe.v2.moneyManagement.financialAccounts.list({ limit: 10 })
  const accounts = list.data.filter(
    (a) =>
      a.livemode &&
      a.status === 'open' &&
      a.country.toUpperCase() === 'GB' &&
      a.type === 'storage' &&
      a.storage?.holds_currencies.includes('gbp'),
  )
  guard(
    accounts.length === 1 && !list.next_page_url,
    '请运营核实唯一在用的英国金融账户',
    'STRIPE_FUNDING',
    409,
  )
  return accounts[0]
}
