import type Stripe from 'stripe'
import type { Prisma, StripeCheckout } from '@/generated/prisma/client'
import { brand } from '@/domain/brand'
import { prorate } from '@/domain/stripe'
import { db } from '../db'
import { append, funding } from '../finance'
import { guard } from '../http'
import { fromEvent, recordedPricing } from '../pricing'
import { beginPayment, type Buyer } from './live'
import { type Connection, orderUrl, retryable, matches } from './client'

export async function lock(tx: Prisma.TransactionClient, id: string) {
  await tx.$queryRaw`SELECT id FROM "CampaignOrder" WHERE id=${id} FOR UPDATE`
}
export function group(row: StripeCheckout) {
  return 'hub_' + row.id
}

export async function checkout(c: Connection, id: string, version: number, buyer?: Buyer) {
  guard(!!buyer === !!c.live, '交易环境不符')
  const live = buyer ? await beginPayment(c, id, version, buyer) : null
  const row =
    live?.row ??
    (await db().$transaction(async (tx) => {
      await lock(tx, id)
      const o = await tx.campaignOrder.findUniqueOrThrow({
        where: { id },
        include: {
          stripeCheckout: true,
          items: {
            where: { deliveryStatus: { not: 'DROPPED' } },
            include: { creator: { select: { source: true } } },
          },
        },
      })
      guard(
        o.version === version &&
          o.status === 'QUOTING' &&
          !o.paidAt &&
          !o.holdReason &&
          o.quotedTotalUsd,
        '订单已更新或尚未报价',
      )
      guard(
        o.items.length &&
          o.items.every(
            (i) => i.creator.source === 'DEMO' && i.deliveryStatus === 'CONFIRMED' && i.agreedPriceUsd,
          ),
        '请先确认所有演示达人的成交价',
      )
      guard(o.items.reduce((s, i) => s + i.agreedPriceUsd!, 0) <= o.quotedTotalUsd, '报价不足以支付达人')
      if (o.stripeCheckout) {
        guard(
          o.stripeCheckout.platform === c.platform &&
            !o.stripeCheckout.blocked &&
            o.stripeCheckout.grossUsd === o.quotedTotalUsd * 100,
          '沙盒订单异常',
        )
        return o.stripeCheckout
      }
      return tx.stripeCheckout.create({
        data: { campaignId: id, platform: c.platform, grossUsd: o.quotedTotalUsd * 100 },
      })
    }))
  guard(matches(c, row), '交易环境不符')
  if (!row.session) retryable(row.startedAt ?? row.createdAt)
  const url = live ? process.env.APP_ORIGIN + '/orders' : orderUrl(id)
  const session = row.session
    ? await c.stripe.checkout.sessions.retrieve(row.session)
    : await c.stripe.checkout.sessions.create(
        {
          mode: 'payment',
          allowed_payment_method_types: ['card'],
          client_reference_id: row.id,
          metadata: { hub: row.id, business: brand.stripeTag },
          payment_intent_data: {
            transfer_group: group(row),
            metadata: { hub: row.id, business: brand.stripeTag },
            statement_descriptor_suffix: brand.statementSuffix,
          },
          line_items: [
            {
              quantity: 1,
              price_data: {
                currency: 'usd',
                unit_amount: row.grossUsd,
                product_data: {
                  name: live
                    ? [brand.name, brand.merchant, live.orderNo].join(' · ')
                    : brand.name + ' · Sandbox campaign',
                },
              },
            },
          ],
          ...(live
            ? {
                billing_address_collection: 'required' as const,
                custom_text: {
                  submit: {
                    message: `Seller: ${brand.merchant}. USD total includes applicable taxes. Support and refund requests: ${brand.billingEmail}.`,
                  },
                },
              }
            : {}),
          success_url: url,
          cancel_url: url,
          adaptive_pricing: { enabled: false },
        },
        { idempotencyKey: group(row) },
      )
  validateSession(session, row)
  if (!row.session)
    await db().stripeCheckout.update({
      where: { id: row.id, OR: [{ session: null }, { session: session.id }] },
      data: { session: session.id },
    })
  guard(
    session.status === 'open' &&
      session.url &&
      new URL(session.url).origin === 'https://checkout.stripe.com',
    '请同步收款状态，已结束的收银台不能重复支付',
  )
  return session.url
}
export async function expireCheckout(c: Connection, id: string, version: number) {
  const o = await db().campaignOrder.findUniqueOrThrow({
    where: { id },
    include: { stripeCheckout: true },
  })
  const row = o.stripeCheckout
  if (
    row &&
    matches(c, row) &&
    row.live &&
    !row.startedAt &&
    !row.session &&
    !row.charge &&
    o.version === version &&
    o.status === 'QUOTING'
  ) {
    const result = await db().stripeCheckout.deleteMany({
      where: { id: row.id, startedAt: null, session: null, charge: null },
    })
    guard(result.count === 1, '请刷新收款状态')
    return
  }
  guard(
    o.version === version && row?.session && matches(c, row) && !row.charge && o.status === 'QUOTING',
    '请刷新并核对收款状态',
  )
  const s = await c.stripe.checkout.sessions.retrieve(row.session)
  validateSession(s, row)
  if (s.status === 'open')
    await c.stripe.checkout.sessions.expire(s.id, {}, { idempotencyKey: 'close-' + row.id })
  await syncPayment(c, row)
}

function validateSession(s: Stripe.Checkout.Session, row: StripeCheckout) {
  guard(
    s.livemode === row.live &&
      s.mode === 'payment' &&
      s.id.startsWith(row.live ? 'cs_live_' : 'cs_test_') &&
      s.client_reference_id === row.id &&
      s.metadata?.hub === row.id &&
      s.amount_total === row.grossUsd &&
      s.currency === 'usd' &&
      (!row.session || s.id === row.session),
    '收银台金额、币种或订单不符',
  )
}
export async function currentCharge(c: Connection, row: StripeCheckout) {
  guard(matches(c, row) && row.charge, '未核款或 Stripe 平台不符')
  const ch = await c.stripe.charges.retrieve(row.charge)
  guard(
    ch.livemode === row.live &&
      (!row.live ||
        (ch.metadata?.hub === row.id &&
          ch.amount === row.grossUsd &&
          ch.amount_captured === row.grossUsd)) &&
      ch.paid &&
      ch.captured &&
      ch.payment_intent === row.intent &&
      ch.amount === row.grossUsd &&
      ch.currency === 'usd' &&
      ch.transfer_group === group(row),
    '原始扣款不符',
  )
  return ch
}

export async function syncPayment(c: Connection, row: StripeCheckout) {
  guard(row.session && matches(c, row), '请先发起本平台的收款')
  const s = await c.stripe.checkout.sessions.retrieve(row.session, {
    expand: ['payment_intent.latest_charge.balance_transaction'],
  })
  validateSession(s, row)
  if (s.status === 'expired' && !row.charge) {
    await db().stripeCheckout.deleteMany({ where: { id: row.id, charge: null } })
    return
  }
  if (s.status !== 'complete' || s.payment_status !== 'paid') return
  const pi = s.payment_intent
  guard(
    pi &&
      typeof pi !== 'string' &&
      pi.status === 'succeeded' &&
      pi.livemode === row.live &&
      pi.metadata.hub === row.id &&
      pi.transfer_group === group(row) &&
      pi.amount_received === row.grossUsd &&
      pi.currency === 'usd',
    '支付状态或实收不符',
  )
  const ch = pi.latest_charge
  guard(
    ch &&
      typeof ch !== 'string' &&
      ch.livemode === row.live &&
      (!row.live ||
        (ch.metadata?.hub === row.id &&
          ch.amount === row.grossUsd &&
          ch.amount_captured === row.grossUsd)) &&
      ch.paid &&
      ch.captured &&
      ch.payment_intent === pi.id &&
      ch.amount_captured === row.grossUsd &&
      ch.currency === 'usd' &&
      ch.transfer_group === group(row),
    '请核对原始扣款',
  )
  const balance = ch.balance_transaction
  guard(
    balance &&
      typeof balance !== 'string' &&
      (row.live
        ? ['gbp', 'usd', 'eur', 'hkd'].includes(balance.currency) &&
          (balance.currency !== 'usd' || balance.amount === row.grossUsd) &&
          balance.fee <= balance.amount
        : balance.currency === 'gbp') &&
      balance.amount > 0 &&
      balance.fee >= 0,
    '等待 Stripe 入账明细或结算币种核实，请稍后同步',
    'STRIPE_PENDING',
    503,
  )
  const id = row.campaignId
  await db().$transaction(async (tx) => {
    await lock(tx, id)
    const o = await tx.campaignOrder.findUniqueOrThrow({
      where: { id },
      include: { stripeCheckout: true, items: { where: { deliveryStatus: { not: 'DROPPED' } } } },
    })
    const current = o.stripeCheckout
    guard(
      current?.id === row.id &&
        current.session === s.id &&
        matches(c, current) &&
        o.stripeLive === current.live,
      '收款单不匹配',
    )
    if (current.charge) {
      guard(current.charge === ch.id && current.intent === pi.id, '检测到不同扣款')
      return
    }
    guard(
      !o.paidAt &&
        o.status === 'QUOTING' &&
        o.quotedTotalUsd &&
        o.quotedTotalUsd * 100 === row.grossUsd &&
        o.items.every((i) => i.deliveryStatus === 'CONFIRMED'),
      '报价或达人明细已变化',
    )
    const saved = await tx.auditEvent.findFirst({
      where: { entityType: 'order', entityId: id, action: 'quote' },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    })
    const pricing = recordedPricing(
      o.quotedTotalUsd,
      o.items,
      undefined,
      fromEvent(saved?.details),
      current.taxUsd ?? 0,
    )
    const reference = (row.live ? '' : 'demo_') + pi.id
    const fund = funding(
      row.grossUsd,
      o.items,
      {
        agreement: row.live
          ? brand.merchant + ' · Stripe Connect · 美元报价，按实际入账比例折算分账'
          : 'Stripe Connect 沙盒 · 按采购价分摊，按扣款入账比例折算英镑',
        transfer: {
          reference,
          channel: 'stripe',
          currency: 'USD',
          native: String(o.quotedTotalUsd),
          fee: prorate(row.grossUsd, balance.amount, balance.fee),
          bearer: 'platform',
          proof: 'Stripe Checkout · ' + ch.id,
        },
      },
      row.live,
      current.taxUsd ?? 0,
    )
    await append(tx, id, o.version + 1, fund)
    await tx.stripeCheckout.update({
      where: { id: row.id },
      data: {
        intent: pi.id,
        charge: ch.id,
        settlementCurrency: balance.currency,
        settledMinor: balance.amount,
        feeMinor: balance.fee,
        grossGbp: balance.currency === 'gbp' ? balance.amount : null,
        feeGbp: balance.currency === 'gbp' ? balance.fee : null,
        blocked: ch.disputed || ch.amount_refunded > 0,
      },
    })
    await tx.campaignOrder.update({
      where: { id },
      data: {
        version: { increment: 1 },
        paidAt: new Date(ch.created * 1000),
        status: 'PAID',
        paidAmountUsd: o.quotedTotalUsd,
        paymentRef: reference,
        confirmedBy: row.live ? 'stripe-live' : 'stripe-sandbox',
        stripePaymentLink: null,
      },
    })
    await tx.auditEvent.create({
      data: {
        actor: row.live ? 'stripe-live' : 'stripe-sandbox',
        entityType: 'order',
        entityId: id,
        action: 'pay',
        details: { amount: o.quotedTotalUsd, pricing, from: 'QUOTING', to: 'PAID' },
      },
    })
  })
}
