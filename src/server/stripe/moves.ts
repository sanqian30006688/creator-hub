import Stripe from 'stripe'
import type { StripeCheckout, StripeMove } from '@/generated/prisma/client'
import { brand } from '@/domain/brand'
import { disputeOutcome, prorate, reversal } from '@/domain/stripe'
import { guardTransferFloor } from './floor'
import { db } from '../db'
import { append, authorize, ledger, logQuery } from '../finance'
import { guard, Problem } from '../http'
import { type Connection, allowMovement, matches, recipient, retryable } from './client'
import { currentCharge, group, lock } from './checkout'
import { fundingAccount } from './global-recipient'
import { bankIntent, bankState, quoteBank, decideBank, type GlobalPreview } from './global-payout'

type Kind = 'payout' | 'refund' | 'recovery'

async function freeze(row: StripeCheckout) {
  await db().stripeCheckout.update({ where: { id: row.id }, data: { blocked: true } })
}
// charge.disputed stays true after a dispute closes, so read the disputes
// themselves. An open, lost, appealed or unlisted dispute still counts.
async function contested(c: Connection, ch: Stripe.Charge) {
  if (!ch.disputed) return false
  const disputes = await c.stripe.disputes.list({ charge: ch.id, limit: 100 })
  return disputes.has_more || disputeOutcome(disputes.data) !== 'released'
}
export async function verifyCharge(c: Connection, row: StripeCheckout) {
  const ch = await currentCharge(c, row)
  const refunds = await db().stripeMove.findMany({
    where: { campaignId: row.campaignId, kind: 'refund', state: { not: 'failed' } },
  })
  const paid = refunds.filter((x) => x.state === 'success').reduce((s, x) => s + x.usd, 0)
  const pending = refunds.some((x) => x.state === 'pending')
  if ((await contested(c, ch)) || (!pending && ch.amount_refunded !== paid)) await freeze(row)
}

// verifyCharge only freezes. Lifting the freeze is a separate operator step:
// every dispute closed without the brand keeping the money, and recorded
// refunds match the charge again.
export async function release(c: Connection, id: string, version: number, actor: string) {
  await allowMovement(c)
  const row = await db().stripeCheckout.findUniqueOrThrow({ where: { campaignId: id } })
  guard(matches(c, row) && row.charge && row.blocked, '本单没有因渠道状态暂停')
  const ch = await currentCharge(c, row)
  const disputes = await c.stripe.disputes.list({ charge: row.charge, limit: 100 })
  guard(!disputes.has_more, '争议记录过多，请在 Stripe 后台人工核对')
  const outcome = disputeOutcome(disputes.data)
  guard(outcome !== 'open', '争议尚未结束，请等 Stripe 结案后再核账')
  guard(
    outcome !== 'lost',
    '争议已败诉，款项已退回品牌。请按退款登记分项后保留暂停，不要继续分账。',
    'STRIPE_DISPUTE_LOST',
    409,
  )
  guard(outcome === 'released' || !ch.disputed, '请在 Stripe 后台核对争议记录')
  const refunds = await db().stripeMove.findMany({
    where: { campaignId: id, kind: 'refund', state: { not: 'failed' } },
  })
  guard(
    !refunds.some((x) => x.state === 'pending') &&
      ch.amount_refunded === refunds.filter((x) => x.state === 'success').reduce((s, x) => s + x.usd, 0),
    '退款金额与本单登记不符，请先同步流水并核对',
  )
  await db().$transaction(async (tx) => {
    await lock(tx, id)
    const o = await tx.campaignOrder.findUniqueOrThrow({ where: { id } })
    guard(o.version === version, '订单已更新，请刷新', 'VERSION_CONFLICT')
    const done = await tx.stripeCheckout.updateMany({
      where: { campaignId: id, id: row.id, blocked: true },
      data: { blocked: false },
    })
    guard(done.count === 1, '暂停状态已变化，请刷新')
    await tx.campaignOrder.update({ where: { id }, data: { version: { increment: 1 } } })
    await tx.auditEvent.create({
      data: {
        actor,
        entityType: 'order',
        entityId: id,
        action: 'finance',
        details: {
          kind: 'releaseStripe',
          disputes: disputes.data.map((d) => ({ id: d.id, status: d.status, amount: d.amount })),
          refunded: ch.amount_refunded,
        },
      },
    })
  })
}

export async function recordDispute(c: Connection, row: StripeCheckout, d: Stripe.Dispute) {
  await db().auditEvent.create({
    data: {
      actor: 'stripe',
      entityType: 'order',
      entityId: row.campaignId,
      action: 'dispute',
      details: { id: d.id, status: d.status, amount: d.amount, reason: d.reason },
    },
  })
  await verifyCharge(c, row)
}

export async function reserve(
  c: Connection,
  id: string,
  version: number,
  itemId: string,
  kind: Kind,
  gbpPerUsd?: string,
) {
  await allowMovement(c)
  const row = await db().stripeCheckout.findUniqueOrThrow({ where: { campaignId: id } })
  await verifyCharge(c, row)
  const item = await db().campaignItem.findFirstOrThrow({ where: { campaignId: id, id: itemId } })
  const account = kind === 'payout' ? await recipient(c, item.creatorId) : null
  const funding = account?.globalCountry ? await fundingAccount(c) : null
  guard(!gbpPerUsd || (funding && row.settlementCurrency !== 'gbp'), '汇率不适用于这笔订单')
  if (funding)
    guard(
      account?.payoutMethod &&
        account.ready &&
        (row.settlementCurrency === 'gbp' ||
          (gbpPerUsd && /^0\.\d{1,8}$/.test(gbpPerUsd) && Number(gbpPerUsd) > 0)),
      '请核实收款方式和本单美元折合英镑的实际汇率',
    )
  return db().$transaction(async (tx) => {
    await lock(tx, id)
    const o = await tx.campaignOrder.findUniqueOrThrow({
      where: { id },
      include: {
        financeEvents: logQuery,
        items: { include: { reports: { select: { measuredOn: true } } } },
        stripeCheckout: { include: { moves: { orderBy: { createdAt: 'desc' } } } },
      },
    })
    const co = o.stripeCheckout
    guard(o.version === version && co?.id === row.id, '订单已更新，请刷新', 'VERSION_CONFLICT')
    const total = co.settledMinor ?? co.grossGbp
    guard(
      total && co.charge && !co.blocked && matches(c, co) && o.stripeLive === co.live,
      '未核款或渠道异常，已暂停',
    )
    const book = ledger(o.financeEvents)
    const line = book?.lines.find((l) => l.itemId === itemId)
    guard(
      book &&
        line &&
        o.paidAmountUsd &&
        o.paidAmountUsd * 100 === book.gross &&
        book.gross === co.grossUsd,
      '未锁定分项',
    )
    guard(!co.moves.some((m) => m.state === 'pending'), '请先核对在途流水')
    let usd: number, amount: number, destination: string
    if (kind === 'payout') {
      guard(account?.ready && account.account, '请先完成达人入驻并等待权限生效')
      destination = account.account
      usd = line.due
      amount = prorate(total, book.gross, line.paid + usd) - prorate(total, book.gross, line.paid)
      guard(
        co.moves
          .filter((m) => m.kind === 'payout' && m.state === 'success')
          .reduce((sum, m) => sum + m.amount, 0) +
          amount <=
          total,
        '累计分账超出原始扣款',
      )
    } else if (kind === 'recovery') {
      guard(
        !co.moves.some((m) => m.itemId === itemId && m.globalCountry && m.state === 'success'),
        '境外银行付款无法直接冲回，请先暂停并核对退回款',
      )
      const part = reversal(
        co.moves.filter((m) => m.itemId === itemId),
        line.recover,
      )
      guard(part, '无可冲回的原始分账')
      ;({ usd, amount, destination } = part)
    } else {
      guard(!line.recover && !line.recovering, '请先冲回该达人多收的款项')
      usd = amount = line.refund
      destination = co.charge
    }
    guard(usd > 0 && amount > 0, '当前没有可操作余额')
    const globalGbp = funding
      ? co.settlementCurrency === 'gbp'
        ? amount
        : Number((BigInt(usd) * BigInt(gbpPerUsd!.slice(2).padEnd(8, '0')) + 50000000n) / 100000000n)
      : null
    guard(!funding || (globalGbp && globalGbp > 0), '英镑金额无效')
    const action = authorize(
      book,
      o,
      {
        kind: 'send',
        channel: 'stripe',
        itemId,
        direction: kind,
        cents: usd,
        currency: 'USD',
        native: (usd / 100).toFixed(2),
        fee: 0,
        bearer: 'platform',
        proof:
          (c.live ? 'Stripe · ' : 'Stripe 沙盒 · ') +
          (globalGbp ? 'GBP ' : kind === 'refund' ? 'USD ' : co.settlementCurrency.toUpperCase() + ' ') +
          ((globalGbp ?? amount) / 100).toFixed(2),
        reference: (c.live ? 'reserved_' : 'demo_') + co.id + '_' + o.version,
      },
      c.live,
    )
    const entry = await append(tx, id, o.version + 1, action)
    await tx.campaignOrder.update({ where: { id }, data: { version: { increment: 1 } } })
    await tx.auditEvent.create({
      data: {
        actor: 'operator',
        entityType: 'order',
        entityId: id,
        action: 'finance',
        details: {
          kind: 'send',
          itemId,
          direction: kind,
          entry: entry.id,
          ...(funding ? { globalGbp, gbpPerUsd: gbpPerUsd ?? null } : {}),
        },
      },
    })
    return tx.stripeMove.create({
      data: {
        id: entry.id,
        campaignId: id,
        itemId,
        kind,
        usd,
        amount,
        destination,
        ...(funding && account
          ? {
              globalSource: funding.id,
              globalCountry: account.globalCountry,
              globalMethod: account.payoutMethod,
              globalGbp,
            }
          : {}),
      },
    })
  })
}

async function finish(m: StripeMove, reference: string | null, state: 'pending' | 'success' | 'failed') {
  guard(reference || (m.globalCountry && state === 'failed' && !m.reference), '缺少 Stripe 流水号')
  const id = m.campaignId
  await db().$transaction(async (tx) => {
    await lock(tx, id)
    const move = await tx.stripeMove.findUniqueOrThrow({ where: { id: m.id } })
    guard(!move.reference || move.reference === reference, '流水编号异常')
    if (move.state !== 'pending') return
    await tx.stripeMove.update({ where: { id: m.id }, data: { reference, state } })
    if (state === 'pending') return
    const o = await tx.campaignOrder.update({ where: { id }, data: { version: { increment: 1 } } })
    await append(tx, id, o.version, {
      kind: 'check',
      entry: m.id,
      success: state === 'success',
      proof: reference ?? 'Stripe 拒绝创建付款意向',
    })
    await tx.auditEvent.create({
      data: {
        actor: o.stripeLive ? 'stripe-live' : 'stripe-sandbox',
        entityType: 'order',
        entityId: id,
        action: 'finance',
        details: { kind: 'check', entry: m.id, state, reference },
      },
    })
  })
}

export async function settle(c: Connection, m: StripeMove): Promise<GlobalPreview | undefined> {
  const row = await db().stripeCheckout.findUniqueOrThrow({ where: { campaignId: m.campaignId } })
  guard(matches(c, row) && row.charge, '平台不符或未扣款')
  if (m.state !== 'pending') return
  const stripe = c.stripe
  const metadata = { hub: row.id, entry: m.id, business: brand.stripeTag },
    opts = { idempotencyKey: 'hub-move-' + m.id }
  if (!m.reference) {
    await allowMovement(c)
    retryable(m.createdAt)
    if (m.kind === 'payout') {
      const item = await db().campaignItem.findFirstOrThrow({
        where: { campaignId: m.campaignId, id: m.itemId },
      })
      const target = await recipient(c, item.creatorId)
      guard(
        target.ready &&
          target.account === m.destination &&
          target.globalCountry === m.globalCountry &&
          target.payoutMethod === m.globalMethod,
        '请重新核对达人入驻状态',
      )
    }
    const o = await db().campaignOrder.findUniqueOrThrow({
      where: { id: m.campaignId },
      include: { financeEvents: logQuery },
    })
    const book = ledger(o.financeEvents)
    guard(
      !row.blocked &&
        !o.holdReason &&
        book &&
        !book.hold &&
        book.lines.some((l) => l.itemId === m.itemId && !l.frozen),
      '订单已冻结，请先核对渠道状态',
    )
  }
  if (m.globalCountry) {
    const intent = await bankIntent(c, row, m).catch(async (err) => {
      // A rejected manual creation cannot move money. Timeouts and ambiguous
      // responses must remain reserved and reuse the original idempotency key.
      if (!m.reference && err instanceof Stripe.errors.StripeError && err.statusCode === 400) {
        await finish(m, null, 'failed')
        throw new Problem(
          422,
          'STRIPE_BANK',
          'Stripe 拒绝创建付款意向，请核对账户资格、币种、余额和金额后再核价。',
        )
      }
      throw err
    })
    await finish(m, intent.id, 'pending')
    return reviewBank(c, row, { ...m, reference: intent.id }, intent, true)
  }
  if (m.kind === 'payout') {
    if (!m.reference) await guardTransferFloor(c, row.settlementCurrency, m.amount)
    const tr = m.reference
      ? await stripe.transfers.retrieve(m.reference)
      : await stripe.transfers.create(
          {
            amount: m.amount,
            currency: row.settlementCurrency,
            destination: m.destination,
            source_transaction: row.charge,
            transfer_group: group(row),
            metadata,
          },
          opts,
        )
    guard(
      tr.livemode === row.live &&
        (!c.live || tr.metadata.hub === row.id) &&
        tr.amount === m.amount &&
        tr.currency === row.settlementCurrency &&
        tr.destination === m.destination &&
        tr.source_transaction === row.charge &&
        tr.metadata.entry === m.id &&
        tr.transfer_group === group(row),
      '分账核对异常',
    )
    await finish(m, tr.id, 'success')
  } else if (m.kind === 'recovery') {
    const r = await stripe.transfers.createReversal(m.destination, { amount: m.amount, metadata }, opts)
    guard(
      r.transfer === m.destination &&
        (!row.live || r.metadata?.hub === row.id) &&
        r.amount === m.amount &&
        r.currency === row.settlementCurrency &&
        r.metadata?.entry === m.id,
      '冲回核对异常',
    )
    await finish(m, r.id, 'success')
  } else {
    guard(m.kind === 'refund' && m.destination === row.charge, '无效退款')
    const r = m.reference
      ? await stripe.refunds.retrieve(m.reference)
      : await stripe.refunds.create({ charge: row.charge, amount: m.amount, metadata }, opts)
    guard(
      r.amount === m.amount &&
        (!row.live || r.metadata?.hub === row.id) &&
        r.charge === row.charge &&
        r.currency === 'usd' &&
        r.metadata?.entry === m.id,
      '退款核对异常',
    )
    await finish(
      m,
      r.id,
      r.status === 'succeeded'
        ? 'success'
        : r.status === 'failed' || r.status === 'canceled'
          ? 'failed'
          : 'pending',
    )
  }
}

async function reviewBank(
  c: Connection,
  row: StripeCheckout,
  m: StripeMove,
  p: Awaited<ReturnType<typeof bankIntent>>,
  preview: boolean,
) {
  const state = await bankState(c, m, p)
  if (
    state === 'blocked' ||
    (m.state === 'success' && state !== 'success') ||
    (m.state === 'failed' && state !== 'failed')
  ) {
    await freeze(row)
    return
  }
  await finish(m, p.id, state)
  if (
    preview &&
    p.status === 'requires_action' &&
    p.next_action?.type === 'confirm' &&
    m.globalConfirmation !== 'cancel'
  )
    return quoteBank(c, row, m, p, true)
}

export async function syncBank(c: Connection, row: StripeCheckout, m: StripeMove) {
  guard(m.reference && m.globalCountry, '请核实全球付款流水')
  await reviewBank(c, row, m, await bankIntent(c, row, m), false)
}

export async function bankDecision(
  c: Connection,
  m: StripeMove,
  version: number,
  actor: string,
  token: string | null,
) {
  const row = await db().stripeCheckout.findUniqueOrThrow({ where: { campaignId: m.campaignId } })
  guard(
    m.globalCountry && m.reference && m.state === 'pending' && c.live && matches(c, row),
    '当前没有待核对的全球付款',
  )
  await verifyCharge(c, row)
  const p = await decideBank(c, row, m, version, actor, token)
  await reviewBank(c, row, { ...m, globalConfirmation: token ?? 'cancel' }, p, false)
}

// Notifications only reconcile provider records. They never initiate a new movement.
export async function reconcileMove(
  c: Connection,
  row: StripeCheckout,
  ref: string,
  type: 'refund' | 'transfer',
) {
  guard(matches(c, row) && row.charge, 'Stripe 订单不匹配')
  if (type === 'refund') {
    const r = await c.stripe.refunds.retrieve(ref)
    const m = await db().stripeMove.findFirst({
      where: { id: r.metadata?.entry ?? '', campaignId: row.campaignId, kind: 'refund' },
    })
    if (
      !m ||
      r.charge !== row.charge ||
      r.currency !== 'usd' ||
      r.amount !== m.usd ||
      r.metadata?.hub !== row.id ||
      (m.reference && m.reference !== ref)
    )
      return freeze(row)
    await finish(
      m,
      ref,
      r.status === 'succeeded'
        ? 'success'
        : r.status === 'failed' || r.status === 'canceled'
          ? 'failed'
          : 'pending',
    )
  } else {
    const tr = await c.stripe.transfers.retrieve(ref)
    const m = await db().stripeMove.findFirst({
      where: { id: tr.metadata?.entry ?? '', campaignId: row.campaignId, kind: 'payout' },
    })
    if (
      !m ||
      m.globalCountry ||
      tr.livemode !== row.live ||
      (row.live && tr.metadata.hub !== row.id) ||
      tr.source_transaction !== row.charge ||
      tr.currency !== row.settlementCurrency ||
      tr.amount !== m.amount ||
      tr.destination !== m.destination ||
      tr.transfer_group !== group(row) ||
      (m.reference && m.reference !== ref)
    )
      return freeze(row)
    await finish(m, tr.id, 'success')
    if (tr.amount_reversed) {
      let total = 0
      for await (const r of c.stripe.transfers.listReversals(tr.id, { limit: 100 })) {
        const rev = await db().stripeMove.findFirst({
          where: {
            id: r.metadata?.entry ?? '',
            campaignId: row.campaignId,
            kind: 'recovery',
            destination: tr.id,
          },
        })
        if (
          !rev ||
          (row.live && r.metadata?.hub !== row.id) ||
          r.amount !== rev.amount ||
          r.currency !== row.settlementCurrency ||
          (rev.reference && rev.reference !== r.id)
        )
          return freeze(row)
        total += r.amount
        await finish(rev, r.id, 'success')
      }
      if (total !== tr.amount_reversed) await freeze(row)
    }
  }
}
