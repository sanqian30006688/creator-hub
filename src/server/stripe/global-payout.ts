import Stripe from 'stripe'
import type { StripeCheckout, StripeMove } from '@/generated/prisma/client'
import { brand } from '@/domain/brand'
import { globalRoute } from '@/domain/global-regions'
import { guardGlobalFloor } from './floor'
import { db } from '../db'
import { ledger, logQuery } from '../finance'
import { digest, guard } from '../http'
import { lock } from './checkout'
import { allowMovement, matches, recipient, type Connection } from './client'
import { fundingAccount } from './global-recipient'

type Intent = Stripe.V2.MoneyManagement.PayoutIntent
export type GlobalPreview = Awaited<ReturnType<typeof quoteBank>>

function parameters(c: Connection, row: StripeCheckout, m: StripeMove) {
  const route = globalRoute(m.globalCountry)
  guard(
    route &&
      m.globalMethod &&
      m.globalSource &&
      m.globalGbp &&
      m.globalGbp > 0 &&
      m.kind === 'payout' &&
      c.live &&
      matches(c, row) &&
      row.charge &&
      row.campaignId === m.campaignId &&
      m.destination !== c.platform,
    '请核实全球付款来源与收款账户',
  )
  return {
    confirmation_method: 'manual' as const,
    from: { financial_account: m.globalSource, currency: 'gbp' },
    amount: { currency: 'gbp', value: m.globalGbp },
    to: { recipient: m.destination, payout_method: m.globalMethod, currency: route.currency },
    metadata: { hub: row.id, entry: m.id, business: brand.stripeTag },
    recipient_notification: { setting: 'none' as const },
  }
}

function verify(c: Connection, row: StripeCheckout, m: StripeMove, p: Intent) {
  const a = parameters(c, row, m)
  guard(
    p.id &&
      (!m.reference || m.reference === p.id) &&
      p.livemode &&
      p.confirmation_method === 'manual' &&
      p.metadata?.hub === row.id &&
      p.metadata.entry === m.id &&
      !p.schedule_options?.execute_on &&
      p.amount.currency === a.amount.currency &&
      p.amount.value === a.amount.value &&
      p.from.financial_account === m.globalSource &&
      p.from.currency === 'gbp' &&
      p.to.recipient === m.destination &&
      p.to.payout_method === m.globalMethod &&
      p.to.currency === a.to.currency,
    'Stripe 付款意向与原订单不符，请暂停并核对',
  )
  return p
}

// Creation always stops for confirmation. Only an explicit operator command below
// can send funds. Never create a bare outbound payment or fall back to Connect.
export async function bankIntent(c: Connection, row: StripeCheckout, m: StripeMove) {
  const api = c.stripe.v2.moneyManagement.payoutIntents
  const args = parameters(c, row, m)
  const p = m.reference
    ? await api.retrieve(m.reference)
    : await api.create(args, { idempotencyKey: 'hub-bank-' + m.id })
  return verify(c, row, m, p)
}

function expired(p: Intent) {
  const fx = p.fx_quote
  return (
    fx?.lock_status === 'expired' ||
    (fx?.lock_status === 'active' && !(Date.parse(fx.lock_expires_at ?? '') > Date.now() + 5000))
  )
}

function money(a: { value: number; currency: string }) {
  const format = new Intl.NumberFormat('zh-CN', {
    style: 'currency',
    currency: a.currency,
    currencyDisplay: 'code',
  })
  return format.format(a.value / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2))
}

export async function quoteBank(
  c: Connection,
  row: StripeCheckout,
  m: StripeMove,
  original: Intent,
  refresh: boolean,
) {
  const api = c.stripe.v2.moneyManagement
  const p =
    refresh && expired(original) && !m.globalConfirmation
      ? verify(
          c,
          row,
          m,
          await api.payoutIntents.refreshFxQuote(
            original.id,
            {},
            {
              idempotencyKey: 'hub-fx-' + m.id + '-' + digest(original.fx_quote),
            },
          ),
        )
      : original
  const fields = p.next_action?.confirm?.fields_to_review ?? []
  guard(
    p.status === 'requires_action' &&
      p.next_action?.type === 'confirm' &&
      !p.latest_payout &&
      fields.every((f) => f === 'fx_quote' || f === 'estimated_fees') &&
      !p.recipient_verification,
    'Stripe 需要额外复核，请先在后台核实付款意向',
  )
  const fx = p.fx_quote,
    rate = fx?.rates.gbp?.exchange_rate,
    debit = p.from.debited,
    credit = p.to.credited
  guard(
    !expired(p) &&
      fx &&
      ['active', 'none'].includes(fx.lock_status) &&
      fx.to_currency === p.to.currency &&
      rate &&
      Number(rate) > 0 &&
      Number.isFinite(Number(rate)) &&
      debit?.currency === 'gbp' &&
      debit.value > 0 &&
      credit &&
      credit.currency === p.to.currency &&
      credit.value > 0 &&
      (!fields.includes('estimated_fees') || Array.isArray(p.estimated_fees)),
    '汇率已过期或付款明细不完整，请重新核价',
  )
  const method = await api.payoutMethods.retrieve(m.globalMethod!, {}, { stripeContext: m.destination })
  const bank = method.bank_account
  guard(
    method.id === m.globalMethod &&
      method.livemode &&
      !method.archived &&
      !method.restricted &&
      method.type === 'bank_account' &&
      method.usage_status.payments === 'eligible' &&
      bank?.last4 &&
      bank.country.toUpperCase() === m.globalCountry &&
      bank.supported_currencies.includes(credit.currency),
    '收款银行需要重新核验',
  )
  const account = await fundingAccount(c)
  guard(account.id === m.globalSource, '付款账户已变更')
  const available = account.balance.available.gbp
  const fees = (p.estimated_fees ?? []).map(
    (f) =>
      f.type +
      ' ' +
      money(f.amount) +
      (f.tax_amount
        ? '（税额 ' + f.tax_amount.currency.toUpperCase() + ' ' + f.tax_amount.value_decimal + '）'
        : ''),
  )
  const token = digest([
    'operator-bank',
    row.id,
    m.id,
    m.usd,
    p.id,
    m.destination,
    m.globalMethod,
    bank.last4,
    m.globalSource,
    p.amount.value,
    debit.currency,
    debit.value,
    credit.currency,
    credit.value,
    rate,
    fx.lock_status,
    fx.lock_expires_at,
    p.estimated_fees,
    fields,
    p.to.payout_method_options,
  ])
  return {
    entry: m.id,
    token,
    bank: bank.bank_name + ' •••• ' + bank.last4,
    debit: money(debit),
    credit: money(credit),
    rate,
    expires: fx.lock_expires_at ?? null,
    fees,
    funded: available?.currency === 'gbp' && available.value >= debit.value,
    debitMinor: debit.value,
    fundMinor: available?.currency === 'gbp' ? available.value : 0,
  }
}

export async function decideBank(
  c: Connection,
  row: StripeCheckout,
  m: StripeMove,
  version: number,
  actor: string,
  token: string | null,
) {
  await allowMovement(c)
  guard(m.state === 'pending' && m.reference, '当前没有待确认的全球打款')
  const p = await bankIntent(c, row, m)
  guard(
    p.status === 'requires_action' && (token ? p.next_action?.type === 'confirm' : !p.latest_payout),
    '打款已提交或状态变化，请同步',
  )
  const preview = token ? await quoteBank(c, row, m, p, false) : null
  if (preview) {
    guard(token === preview.token, '收款人、汇率或费用已变更，请重新核价')
    guard(preview.funded, 'Stripe 英镑金融账户余额不足，请运营核实资金后重新核价')
    await guardGlobalFloor(c, preview.debitMinor, preview.fundMinor)
    const item = await db().campaignItem.findFirstOrThrow({
      where: { id: m.itemId, campaignId: m.campaignId },
    })
    const r = await recipient(c, item.creatorId)
    guard(
      r.ready &&
        r.account === m.destination &&
        r.globalCountry === m.globalCountry &&
        r.payoutMethod === m.globalMethod,
      '收款账户或资格已变更，请停止付款',
    )
  }
  const id = m.campaignId
  const claim = token ?? 'cancel'
  await db().$transaction(async (tx) => {
    await lock(tx, id)
    const o = await tx.campaignOrder.findUniqueOrThrow({
      where: { id },
      include: { stripeCheckout: true, financeEvents: logQuery },
    })
    guard(
      o.stripeLive && o.stripeCheckout?.id === row.id && o.version === version,
      '订单已更新，请刷新',
      'VERSION_CONFLICT',
    )
    if (preview) {
      const book = ledger(o.financeEvents)
      guard(
        !o.stripeCheckout.blocked &&
          !o.holdReason &&
          book &&
          !book.hold &&
          book.lines.some((l) => l.itemId === m.itemId && !l.frozen && l.reserved) &&
          !expired(p),
        '订单冻结或汇率失效，请先核实',
      )
    }
    // In the event of a lost response only the exact same decision, intent
    // and provider idempotency key may be replayed.
    const written = await tx.stripeMove.updateMany({
      where: {
        id: m.id,
        campaignId: id,
        state: 'pending',
        reference: p.id,
        OR: [{ globalConfirmation: null }, { globalConfirmation: claim }],
      },
      data: { globalConfirmation: claim },
    })
    guard(written.count === 1, '已有其他付款操作，请同步后核实')
    await tx.campaignOrder.update({ where: { id }, data: { version: { increment: 1 } } })
    await tx.auditEvent.create({
      data: {
        actor,
        entityType: 'order',
        entityId: id,
        action: 'finance',
        details: {
          kind: preview ? 'confirmGlobal' : 'cancelGlobal',
          entry: m.id,
          usd: m.usd,
          gbp: m.globalGbp,
          ...(preview
            ? {
                debit: preview.debit,
                credit: preview.credit,
                rate: preview.rate,
                fees: preview.fees,
                expires: preview.expires,
              }
            : {}),
        },
      },
    })
  })
  const api = c.stripe.v2.moneyManagement.payoutIntents
  const opts = { idempotencyKey: 'hub-decision-' + m.id + '-' + claim }
  const result = await (token ? api.confirm(p.id, {}, opts) : api.cancel(p.id, {}, opts)).catch(
    async (err) => {
      if (
        token &&
        err instanceof Stripe.errors.StripeError &&
        err.code === 'payout_intent_fx_quote_expired'
      ) {
        const current = await bankIntent(c, row, m)
        if (
          current.status === 'requires_action' &&
          current.next_action?.type === 'confirm' &&
          !current.latest_payout
        ) {
          await db().stripeMove.updateMany({
            where: { id: m.id, reference: p.id, state: 'pending', globalConfirmation: claim },
            data: { globalConfirmation: null },
          })
          guard(false, '汇率锁定已过期，请更新核价并重新确认')
        }
      }
      throw err
    },
  )
  return verify(c, row, m, result)
}

export async function bankState(c: Connection, m: StripeMove, p: Intent) {
  if (p.status === 'canceled' && !p.latest_payout) return 'failed'
  if (p.next_action?.type === 'handle_failure') return 'blocked'
  if (!p.latest_payout) return 'pending'
  const id = p.latest_payout.outbound_payment
  guard(id && p.latest_payout.type === 'outbound_payment', '请核对全球付款类型')
  const out = await c.stripe.v2.moneyManagement.outboundPayments.retrieve(id)
  guard(
    out.id === id &&
      out.livemode &&
      out.payout_intent === p.id &&
      out.to.recipient === m.destination &&
      out.to.payout_method === m.globalMethod &&
      out.from.financial_account === m.globalSource &&
      out.amount.value === m.globalGbp &&
      out.amount.currency === 'gbp' &&
      out.to.credited.currency === p.to.currency,
    '全球付款渠道记录与订单不匹配',
  )
  if (['failed', 'returned', 'canceled'].includes(out.status)) return 'blocked'
  if (
    out.status === 'posted' &&
    p.status === 'posted' &&
    m.globalConfirmation &&
    m.globalConfirmation !== 'cancel'
  )
    return 'success'
  return 'pending'
}
