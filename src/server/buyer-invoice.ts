import type { NextRequest } from 'next/server'
import { z } from 'zod'
import type { Prisma } from '@/generated/prisma/client'
import { db } from './db'
import { access } from './protection'
import { betaCookie, seal, unseal } from './identity'
import { mode } from './config'
import { reader } from './access'
import { append, ledger, logQuery } from './finance'
import { body, digest, endpoint, guard, rate, reply } from './http'
import { documents } from '@/domain/finance'
import { buyerRegions, sampleBilling } from '@/domain/buyer-invoice'
import type { BuyerStatement, Customer, Paper } from '@/domain/buyer-invoice'
import { dateOf } from '@/domain/deals'

const orderCode = z.string().regex(/^XS-S?[A-F0-9]{12}$/)
const text = (min: number, max: number) =>
  z
    .string()
    .trim()
    .min(min)
    .max(max)
    .refine((v) => !/[\p{Cc}\p{Cf}<>]/u.test(v), '请使用单行文字')
const confirm = z.strictObject({
  revision: z.string().regex(/^[a-f0-9]{64}$/),
  acknowledged: z.literal(true),
  buyer: text(2, 120),
  buyerAddress: text(5, 220),
  buyerRegion: z.enum(buyerRegions).default('unknown'),
  buyerTaxId: z
    .string()
    .trim()
    .max(40)
    .regex(/^[a-zA-Z0-9 ./_-]*$/)
    .optional(),
})
type Confirmation = z.infer<typeof confirm>
type Snapshot = Omit<BuyerStatement, 'csrf' | 'revision' | 'papers'> & { number: string }
type Tx = Prisma.TransactionClient

function buyer(input: Confirmation): Customer {
  return {
    buyer: input.buyer,
    buyerAddress: input.buyerAddress,
    buyerRegion: input.buyerRegion,
    buyerTaxId: input.buyerTaxId || '',
  }
}
function match(s: Snapshot, input: Confirmation) {
  const { buyer: name, buyerAddress, buyerTaxId } = s.billing
  guard(
    name === input.buyer &&
      buyerAddress === input.buyerAddress &&
      (s.billing.buyerRegion ?? 'unknown') === input.buyerRegion &&
      (buyerTaxId || '') === (input.buyerTaxId || ''),
    '账单已经锁定，请重新打开查看原件',
    'INVOICE_LOCKED',
  )
}
const missing = ['未找到可访问的订单', 'NOT_FOUND', 404] as const
function version(orderNo: string, member: string, v: number, input?: Confirmation, existing = false) {
  const revision = digest(['sample-v2', member, orderNo, v])
  if (input && !existing)
    guard(input.revision === revision, '订单状态已更新，请重新打开并核对', 'VERSION_CONFLICT')
  return revision
}
function statement(s: Snapshot, revision: string, papers: Paper[]) {
  const { orderNo, gross, currency, refunded, paidOn, method, billing } = s
  return { orderNo, gross, currency, refunded, paidOn, method, billing, revision, papers }
}
async function audit(tx: Tx, id: string, small: boolean) {
  await tx.auditEvent.create({
    data: {
      entityId: id,
      entityType: small ? 'small_order' : 'order',
      actor: 'member',
      action: 'invoice_sample',
      details: { scope: 'buyer', version: 1 },
    },
  })
}

async function booking(tx: Tx, orderNo: string, member: string, input?: Confirmation) {
  if (input)
    await tx.$queryRaw`SELECT id FROM "SmallOrder" WHERE "orderNo"=${orderNo} AND "buyerId"=${member} FOR UPDATE`
  const row = await tx.smallOrder.findFirst({
    where: { orderNo, buyerId: member },
    select: {
      id: true,
      brand: true,
      gross: true,
      currency: true,
      version: true,
      stage: true,
      refunded: true,
      invoice: true,
      events: {
        orderBy: { version: 'asc' },
        select: { action: true, actor: true, createdAt: true, version: true, refund: true },
      },
    },
  })
  guard(row, ...missing)
  const first = row.events[0]
  guard(
    first?.version === 1 &&
      first.action === 'place' &&
      first.actor === 'brand' &&
      row.gross > 0 &&
      (row.currency === 'USD' || row.currency === 'CNY'),
    '尚无有效的模拟付款记录',
    'UNPAID',
  )
  const refunds = row.events.filter((e) => e.refund > 0)
  guard(
    refunds.reduce((n, e) => n + e.refund, 0) === row.refunded &&
      row.refunded >= 0 &&
      row.refunded <= row.gross,
    '退款记录待核对',
  )
  const revision = version(orderNo, member, row.version, input, !!row.invoice)
  const number = 'SAMPLE-' + orderNo
  const paidOn = dateOf(first.createdAt)
  const context = 'small-invoice:' + row.id + ':' + member
  const s: Snapshot = row.invoice
    ? JSON.parse(unseal(row.invoice.cipher, context))
    : {
        orderNo,
        number,
        paidOn,
        currency: row.currency,
        gross: row.gross,
        refunded: 0,
        method: 'Simulated checkout',
        billing: sampleBilling(input ? buyer(input) : { buyer: row.brand, buyerAddress: '' }, paidOn),
      }
  guard(
    s.number === number &&
      s.gross === row.gross &&
      s.currency === row.currency &&
      s.paidOn === paidOn &&
      (!row.invoice || row.invoice.number === number),
    '原账单信息与订单不一致',
  )
  let record = row.invoice
  if (!record) {
    guard(row.stage !== 'disputed', '纠纷处理中，暂缓开单', 'ON_HOLD')
    guard(row.refunded < row.gross, '本单已全额退款，不能新开账单', 'REFUNDED')
    if (input) {
      record = await tx.smallInvoice.create({
        data: { orderId: row.id, number, cipher: seal(JSON.stringify(s), context) },
      })
      await audit(tx, row.id, true)
    }
  } else if (input) match(s, input)
  const papers: Paper[] = []
  if (record) {
    papers.push({ number, amount: s.gross, date: dateOf(record.createdAt), original: null })
    for (const e of refunds)
      papers.push({
        number: 'CN-' + number + '-' + papers.length,
        original: number,
        amount: e.refund,
        date: dateOf(Math.max(+e.createdAt, +record.createdAt)),
      })
  }
  return statement({ ...s, refunded: row.refunded }, revision, papers)
}

async function campaign(
  tx: Tx,
  orderNo: string,
  member: string,
  cookie: string | null,
  input?: Confirmation,
) {
  guard(cookie, ...missing)
  if (input)
    await tx.$queryRaw`SELECT id FROM "CampaignOrder" WHERE "orderNo"=${orderNo} AND "memberId"=${member} FOR UPDATE`
  const row = await tx.campaignOrder.findFirst({
    where: {
      orderNo,
      memberId: member,
      access: { grants: { some: { sessionHash: digest(cookie), expiresAt: { gt: new Date() } } } },
    },
    select: {
      id: true,
      version: true,
      status: true,
      brandName: true,
      paidAt: true,
      quotedTotalUsd: true,
      paidAmountUsd: true,
      paymentRef: true,
      confirmedBy: true,
      holdReason: true,
      stripeCheckout: { select: { blocked: true, charge: true, intent: true, grossUsd: true } },
      financeEvents: logQuery,
    },
  })
  guard(row, ...missing)
  const book = ledger(row.financeEvents),
    stripe = row.stripeCheckout
  guard(
    book &&
      row.paidAt &&
      row.paidAmountUsd &&
      row.quotedTotalUsd === row.paidAmountUsd &&
      row.paidAmountUsd * 100 === book.gross &&
      row.paymentRef &&
      row.paymentRef === book.entries[0].reference &&
      ['PAID', 'LIVE', 'COMPLETED'].includes(row.status),
    '请先确认品牌足额付款',
    'UNPAID',
  )
  guard(
    book.channel === 'stripe' && book.entries[0].currency === 'USD',
    '暂不支持该渠道开单',
    'CHANNEL_DISABLED',
  )
  guard(
    mode() === 'demo' &&
      row.paymentRef.startsWith('demo_') &&
      (stripe
        ? row.confirmedBy === 'stripe-sandbox' &&
          stripe.charge &&
          stripe.intent &&
          row.paymentRef === 'demo_' + stripe.intent &&
          stripe.grossUsd === book.gross
        : row.confirmedBy === 'operator'),
    '正式账单尚未开放，请联系财务核实',
    'ISSUER_PENDING',
  )
  const revision = version(orderNo, member, row.version, input, !!book.invoice)
  const paidOn = dateOf(row.paidAt)
  const number = 'SAMPLE-' + orderNo
  const s: Snapshot = {
    orderNo,
    number,
    paidOn,
    currency: 'USD',
    gross: book.gross,
    refunded: book.refunded,
    method: stripe ? 'Stripe test payment' : 'Simulated checkout',
    billing:
      book.invoice?.billing ??
      sampleBilling(input ? buyer(input) : { buyer: row.brandName, buyerAddress: '' }, paidOn),
  }
  if (book.invoice) {
    // A legacy operator document may have been addressed to a different billing contact.
    guard(
      book.invoice.number === number &&
        book.history.some((r) => r.action.kind === 'invoice' && r.action.source === 'brand'),
      '运营已开单，请联系财务领取原件',
      'STAFF_DOCUMENT',
    )
    if (input) match(s, input)
  } else {
    guard(
      !stripe?.blocked &&
        !row.holdReason &&
        !book.hold &&
        !book.lines.some((l) => l.frozen || l.refund || l.refunding),
      '止付、纠纷或退款核对期间暂缓开单',
      'ON_HOLD',
    )
    guard(book.gross > book.refunded, '本单已全额退款，不能新开账单', 'REFUNDED')
    if (input) {
      const saved = await append(tx, row.id, row.version + 1, {
        kind: 'invoice',
        number,
        source: 'brand',
        billing: s.billing,
      })
      await tx.campaignOrder.update({
        where: { id: row.id, version: row.version },
        data: { version: { increment: 1 } },
      })
      await audit(tx, row.id, false)
      const updated = ledger([...row.financeEvents, saved])!
      return statement(s, version(orderNo, member, row.version + 1), documents(updated))
    }
  }
  return statement(s, revision, documents(book))
}

export function handleInvoice(req: NextRequest) {
  return endpoint(req, async () => {
    const raw = req.cookies.get(betaCookie())?.value
    const { viewer, blocked } = await access(raw)
    guard(!blocked, '当前环境已暂停', 'PAUSED', 403)
    guard(viewer && raw, '请登录下单账号并完成二次验证', 'AUTH_REQUIRED', 401)
    const write = req.method === 'POST'
    await rate('invoice:' + req.method + ':' + viewer.id, write ? 8 : 24, 1)
    const orderNo = orderCode.parse(req.nextUrl.searchParams.get('orderNo'))
    const csrf = digest(['buyer-invoice', raw, orderNo])
    if (write) guard(req.headers.get('x-csrf') === csrf, '请重新打开账单', 'CSRF', 403)
    const input = write ? await body(req, confirm) : undefined
    const result = await db().$transaction((tx) =>
      orderNo.startsWith('XS-S')
        ? booking(tx, orderNo, viewer.id, input)
        : campaign(tx, orderNo, viewer.id, reader(req), input),
    )
    return reply({ csrf, ...result } satisfies BuyerStatement)
  })
}
