import { db } from '@/server/db'
import { guard } from '@/server/http'
import { FLOOR_DAYS, keepsFloor, otherBusinessFloor } from '@/domain/stripe'
import type { Connection } from '@/server/stripe/client'

const MAX_ROWS = 20000

// Recent income of another business stays on a shared balance for its own
// refunds and disputes. Unknown or unreadable history fails closed.
export async function otherBusinessReserve(c: Connection, currency: string) {
  const since = Math.floor(Date.now() / 1000) - FLOOR_DAYS * 86400
  const txns = []
  for await (const t of c.stripe.balanceTransactions.list({ created: { gte: since }, limit: 100 })) {
    guard(
      txns.length < MAX_ROWS,
      'Stripe 流水过多，请人工核对其他业务的预留后再操作',
      'STRIPE_FLOOR',
      409,
    )
    txns.push({
      amount: t.amount,
      currency: t.currency,
      type: t.type,
      created: t.created,
      source: typeof t.source === 'string' ? t.source : (t.source?.id ?? null),
    })
  }
  const ours = await db().stripeCheckout.findMany({
    where: { live: c.live, platform: c.platform, charge: { not: null } },
    select: { charge: true },
  })
  return otherBusinessFloor(txns, new Set(ours.map((r) => r.charge!)), since)[currency] ?? 0
}

function total(list: { amount: number; currency: string }[], currency: string) {
  return list.filter((b) => b.currency === currency).reduce((s, b) => s + b.amount, 0)
}

export async function guardTransferFloor(c: Connection, currency: string, amount: number) {
  if (!c.live) return
  const [floor, balance] = await Promise.all([
    otherBusinessReserve(c, currency),
    c.stripe.balance.retrieve(),
  ])
  const held = total(balance.available, currency) + total(balance.pending, currency)
  guard(
    keepsFloor(held, amount, floor),
    '这笔转账会动用同一 Stripe 账户其他业务最近 180 天的收入，已暂停。请等新款项入账或人工核对后再试。',
    'STRIPE_FLOOR',
    409,
  )
}

// Global Payouts leave the GBP storage account; count it with the payments balance.
export async function guardGlobalFloor(c: Connection, debit: number, funding: number) {
  if (!c.live) return
  const [floor, balance] = await Promise.all([
    otherBusinessReserve(c, 'gbp'),
    c.stripe.balance.retrieve(),
  ])
  const held = total(balance.available, 'gbp') + total(balance.pending, 'gbp') + funding
  guard(
    keepsFloor(held, debit, floor),
    '这笔全球打款会动用同一 Stripe 账户其他业务最近 180 天的收入，已暂停。请运营核对资金后再确认。',
    'STRIPE_FLOOR',
    409,
  )
}
