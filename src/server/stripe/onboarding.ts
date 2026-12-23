import Stripe from 'stripe'
import { randomUUID } from 'node:crypto'
import { db } from '../db'
import { stripeRedirectAllowed } from '@/domain/stripe-onboarding'
import { guard, Problem } from '../http'
import { liveRecipient, type Connection, type RecipientOwner } from './client'

// Reserve an identifier only. Commercial rights still require the operator's
// review, which consumes this same identifier on the first approved booking.
export async function reserveRecipient(c: Connection, memberId: string, handle: string) {
  guard(c.live && c.platform === process.env.STRIPE_LIVE_ACCOUNT, '请核对正式平台')
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CreatorStore" WHERE "memberId"=${memberId} FOR UPDATE`
    const store = await tx.creatorStore.findFirst({
      where: { memberId, handle, reviewStatus: 'approved', member: { provider: 'x', disabledAt: null } },
    })
    guard(store, '请先完成本人 X 店铺审核')
    const r = await tx.stripeRecipient.upsert({
      where: { memberId },
      update: {},
      create: { creatorId: randomUUID(), platform: c.platform, memberId, handle, prebound: true },
    })
    guard(r.handle === handle && r.platform === c.platform, '请核对原收款账户')
    return r
  })
}

export async function creatorOnboarding(c: Connection, creatorId: string, owner: RecipientOwner) {
  const updated = await liveRecipient(c, creatorId, owner)
  if (updated.ready) return null
  const url = process.env.APP_ORIGIN + '/creator'
  const link = await c.stripe.v2.core.accountLinks.create({
    account: updated.account!,
    use_case: {
      type: 'account_onboarding',
      account_onboarding: { return_url: url, refresh_url: url },
    },
  })
  guard(
    link.livemode === true &&
      link.account === updated.account &&
      link.use_case?.type === 'account_onboarding' &&
      stripeRedirectAllowed('creator', link.url),
    '入驻链接无效，请刷新工作台后重试',
    'STRIPE_LINK',
    502,
  )
  return link.url
}

// Never echo Stripe request bodies, contact details or single-use onboarding URLs.
export function onboardingError(e: unknown): never {
  if (!(e instanceof Stripe.errors.StripeError)) throw e
  const code = e.code ?? (e.raw as { code?: string })?.code ?? ''
  const ref = e.requestId && /^req_[a-zA-Z0-9]+$/.test(e.requestId) ? e.requestId : null
  const suffix = ref ? ' 请将排查编号 ' + ref + ' 提供给运营。' : ''
  console.error('stripe-onboarding', e.statusCode, /^[a-z0-9_]+$/.test(code) ? code : 'unknown', ref)
  if (
    [
      'cross_border_connected_account_creation_not_allowed',
      'capability_not_available_in_country',
      'capability_not_available_for_entity_type_in_country',
      'account_capability_not_supported',
    ].includes(code)
  ) {
    throw new Problem(
      422,
      'STRIPE_REGION',
      'Stripe 未能为该收款主体开通转账，请联系运营核实地区资格。请勿改填其他地区。' + suffix,
    )
  }
  if (e.statusCode === 429 || e.statusCode === 409 || !e.statusCode || e.statusCode >= 500) {
    throw new Problem(
      503,
      'STRIPE_RETRY',
      '暂时无法确认 Stripe 入驻结果，请稍后刷新工作台再试。' + suffix,
    )
  }
  throw new Problem(502, 'STRIPE_ONBOARDING', 'Stripe 未能完成本次入驻请求，请联系运营核对。' + suffix)
}
