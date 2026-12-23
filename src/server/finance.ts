import { queueChanges } from './x-notices'
import { z } from 'zod'
import { Prisma } from '@/generated/prisma/client'
import { db } from './db'
import { buyerRegions, sampleBilling } from '@/domain/buyer-invoice'
import { seal, unseal } from './identity'
import { alipayBackup, features, mode } from './config'
import { guard, Problem } from './http'
import {
  canInvoice,
  currencies,
  nativeShare,
  project,
  splitGross,
  type Book,
  type Action,
  type Direction,
  type Transfer,
} from '@/domain/finance'

const proof = z.string().trim().min(3).max(500)
const cents = z.number().int().positive().max(100000000)
const itemId = z.string().min(1).max(100)
const transfer = {
  channel: z.enum(['stripe', 'wise', 'usdt', 'alipay']),
  reference: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9_-]{4,120}$/),
  currency: z.enum(['USD', 'EUR', 'GBP', 'CNY', 'USDT']),
  native: z.string().regex(/^(0|[1-9]\d{0,11})(\.\d{1,6})?$/),
  network: z.enum(['TRC20', 'ERC20']).optional(),
  fee: z.number().int().min(0).max(100000000),
  bearer: z.enum(['platform', 'creator']),
  feeConsent: proof.optional(),
  proof,
}
export const fundingInput = z.strictObject({
  transfer: z.strictObject(transfer),
  agreement: proof,
  allocations: z
    .array(z.strictObject({ itemId, gross: cents }))
    .min(1)
    .max(100)
    .optional(),
})
const command = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('accept'),
    itemId,
    stage: z.number().int().min(1).max(3),
    proof,
    publishedAt: z.iso.datetime().optional(),
  }),
  z.strictObject({
    kind: z.literal('open'),
    itemId,
    party: z.enum(['brand', 'creator']),
    category: z.enum(['missing', 'content', 'cancel', 'performance', 'other']),
    proof,
  }),
  z.strictObject({ kind: z.enum(['respond', 'appeal', 'decide']), itemId, proof }),
  z.strictObject({
    kind: z.literal('propose'),
    itemId,
    rate: z.union([z.literal(0), z.literal(30), z.literal(80), z.literal(100)]),
    reason: proof,
  }),
  z.strictObject({
    kind: z.literal('send'),
    itemId,
    direction: z.enum(['payout', 'refund', 'recovery']),
    cents,
    ...transfer,
  }),
  z.strictObject({ kind: z.literal('check'), entry: itemId, success: z.boolean(), proof }),
  z.strictObject({ kind: z.enum(['hold', 'release']), proof }),
  z.strictObject({
    kind: z.literal('invoice'),
    billing: z
      .strictObject({
        buyerRegion: z.enum(buyerRegions).optional(),
        buyer: z.string().trim().min(1).max(200),
        buyerAddress: proof,
        buyerTaxId: z.string().trim().max(60).optional(),
        serviceDate: z.iso.date().refine((s) => s <= new Date().toISOString().slice(0, 10)),
      })
      .transform(({ serviceDate, ...customer }) => sampleBilling(customer, serviceDate)),
  }),
])
const input = z.strictObject({ expectedVersion: z.number().int().positive(), command })
type Log = { id: string; data: unknown; createdAt: Date }
export const logQuery = {
  orderBy: { orderVersion: 'asc' },
  select: { id: true, data: true, createdAt: true },
} as const
export const ledger = (events: Log[]) =>
  project(
    events.map((e) => {
      const data = e.data as Action
      const action =
        data.kind === 'invoice' && 'cipher' in data && typeof data.cipher === 'string'
          ? {
              kind: data.kind,
              number: data.number,
              billing: JSON.parse(unseal(data.cipher, 'invoice:' + data.number)),
              source: 'brand' as const,
            }
          : data
      return { id: e.id, at: e.createdAt.toISOString(), action }
    }),
  )

function validateTransfer(t: Transfer, direction: Direction, amount: number, verified = false) {
  const { reference: r, channel: c, network, currency, native } = t
  guard((currencies[c] as readonly string[]).includes(currency), '币种与渠道不匹配')
  guard((c === 'usdt') === !!network, '仅 USDT 需要指定网络')
  guard(
    Number(native) > 0 && (c === 'usdt' || (native.split('.')[1]?.length ?? 0) <= 2),
    '原币精度不正确或金额为零',
  )
  if (currency === 'USD')
    guard(Math.round(Number(native) * 100) === amount, '美元原币金额须与入账金额完全一致')
  guard(t.bearer === 'platform' && !t.feeConsent, '渠道费用计入品牌报价，不得从达人报酬中扣除')
  if (mode() === 'demo') {
    guard(/^demo_[a-zA-Z0-9_-]{4,100}$/.test(r), '演示凭据须以 demo_ 开头')
    return
  }
  if (verified) {
    guard(
      mode() === 'direct' &&
        c === 'stripe' &&
        (direction === 'fund'
          ? /^pi_[a-zA-Z0-9]{8,100}$/.test(r)
          : /^reserved_[a-f0-9-]+_[0-9]+$/.test(r)),
      'Stripe 实时流水不符',
    )
    return
  }
  guard(features().liveOrders && !r.startsWith('demo_'), '人工核款开关未打开或流水无效')
  if (c === 'stripe') {
    const prefix = { fund: 'pi', payout: 'tr', refund: 're', recovery: 'trr' }[direction]
    guard(
      new RegExp('^' + prefix + '_[a-zA-Z0-9]{8,100}$').test(r),
      '请核对 Stripe ' + prefix + '_ 流水编号',
    )
  }
  if (c === 'wise') guard(/^\d{4,30}$/.test(r), '请填写 Wise 数字转账编号')
  if (c === 'usdt')
    guard(
      (network === 'ERC20' ? /^0x[a-fA-F0-9]{64}$/ : /^[a-fA-F0-9]{64}$/).test(r),
      '请按网络核对 USDT 交易哈希',
    )
  if (c === 'alipay') guard(/^[a-zA-Z0-9_-]{8,64}$/.test(r), '请核对支付宝交易号或退款请求号')
}

export async function append(tx: Prisma.TransactionClient, id: string, version: number, a: Action) {
  const t = a.kind === 'fund' ? a.transfer : a.kind === 'send' ? a : null
  if (t)
    guard(
      t.channel === 'stripe' || (t.channel === 'alipay' && alipayBackup()),
      '该交易渠道未启用',
      'CHANNEL_DISABLED',
    )
  const saved =
    a.kind === 'invoice' && a.source === 'brand'
      ? {
          kind: a.kind,
          number: a.number,
          cipher: seal(JSON.stringify(a.billing), 'invoice:' + a.number),
        }
      : a
  const externalKey = t
    ? [t.channel, t.network ?? '', t.channel === 'usdt' ? t.reference.toLowerCase() : t.reference].join(
        ':',
      )
    : null
  return tx.financeEvent.create({
    data: {
      campaignId: id,
      orderVersion: version,
      kind: a.kind,
      externalKey,
      documentNumber: a.kind === 'invoice' ? a.number : null,
      data: saved as Prisma.InputJsonValue,
    },
  })
}

export function funding(
  amount: number,
  items: { id: string; agreedPriceUsd: number | null }[],
  info: z.infer<typeof fundingInput>,
  verified = false,
  taxCents = 0,
): Action {
  validateTransfer(info.transfer, 'fund', amount, verified)
  const lines = splitGross(amount, items)
  const custom = info.allocations
  if (custom) {
    guard(custom.length === items.length, '每位达人都需要一个品牌分项价')
    for (const l of lines) {
      const row = custom.find((c) => c.itemId === l.itemId)
      guard(row, '分项缺失或重复')
      l.gross = row.gross
    }
  }
  guard(
    lines.length === items.length &&
      lines.every((l) => l.price > 0 && l.gross >= l.price) &&
      lines.reduce((n, l) => n + l.gross, 0) === amount,
    '每项须覆盖达人报酬且合计等于实收',
  )
  if (taxCents) {
    const extra = lines.reduce((sum, l) => sum + l.gross - l.price, 0)
    guard(
      verified && Number.isSafeInteger(taxCents) && taxCents > 0 && taxCents <= extra,
      '税额超出品牌报价',
    )
    // Allocate the locked included tax only across the brand-funded amount.
    // Cumulative integer rounding preserves cents even on multi-creator quotes.
    let running = 0n,
      previous = 0
    for (const l of lines) {
      running += BigInt(l.gross - l.price) * BigInt(taxCents)
      const allocated = Number((running + BigInt(Math.floor(extra / 2))) / BigInt(extra))
      l.taxCents = allocated - previous
      previous = allocated
    }
  }
  return { kind: 'fund', transfer: info.transfer, agreement: info.agreement, lines }
}

type Order = {
  orderNo: string
  holdReason: string | null
  paidAt: Date | null
  items: { id: string; deliveryStatus: string; reports: { measuredOn: Date }[] }[]
}
export function authorize(
  book: Book,
  order: Order,
  a: z.infer<typeof command>,
  verified = false,
): Action {
  const stopped = book.hold || order.holdReason
  if (a.kind === 'invoice') {
    guard(canInvoice(book.channel), '支付宝收款不支持 Invoice', 'INVOICE_UNAVAILABLE')
    guard(!stopped && !book.invoice, '止付中或已生成账单')
    return { ...a, number: 'SAMPLE-' + order.orderNo }
  }
  if (a.kind === 'hold' || a.kind === 'release') {
    guard(a.kind === 'hold' ? !book.hold : book.hold, '止付状态已变化')
    return a
  }
  if (a.kind === 'check') {
    guard(
      book.entries.some((e) => e.id === a.entry && e.state === 'pending'),
      '只能核对待确认流水',
    )
    // Recording a prior transfer's actual outcome must remain possible during a hold.
    return a
  }
  guard('itemId' in a, '缺少分项')
  const line = book.lines.find((l) => l.itemId === a.itemId)
  const item = order.items.find((i) => i.id === a.itemId)
  guard(line && item, '分项不属于该订单')
  const dispute = line.dispute
  if (a.kind === 'accept') {
    guard(!stopped && !dispute && line.stage + 1 === a.stage, '请按顺序验收，争议或止付期间暂停')
    guard((a.stage === 2) === !!a.publishedAt, '发布验收时请记录实际发布时刻')
    if (a.stage === 2) {
      const time = Date.parse(a.publishedAt!)
      guard(
        ['PUBLISHED', 'VERIFIED'].includes(item.deliveryStatus) &&
          order.paidAt &&
          time >= +order.paidAt &&
          time + 86400000 <= Date.now(),
        '需已发布且核款后连续可见满 24 小时',
      )
    }
    if (a.stage === 3) {
      const prior = book.history
        .map((h) => h.action)
        .find((e) => e.kind === 'accept' && e.itemId === item.id && e.stage === 2)
      guard(prior?.kind === 'accept' && prior.publishedAt, '缺失发布时刻')
      const end = new Date(Date.parse(prior.publishedAt) + 7 * 86400000)
      guard(
        item.deliveryStatus === 'VERIFIED' &&
          +end <= Date.now() &&
          item.reports.some(
            (r) => r.measuredOn.toISOString().slice(0, 10) >= end.toISOString().slice(0, 10),
          ),
        '需核验交付，满 7 天后更新报告',
      )
    }
  } else if (a.kind === 'open') {
    guard(!dispute, '该分项已有案件')
  } else if (a.kind === 'send') {
    guard(!stopped && !line.frozen, '止付或争议处理中，禁止新增流水')
    validateTransfer(a, a.direction, a.cents, verified)
    const available = { payout: line.due, refund: line.refund, recovery: line.recover }[a.direction]
    guard(a.cents <= available, '超过当前可登记余额，含在途额度')
    const src = book.entries[0]
    if (a.direction === 'refund') {
      guard(
        a.channel === src.channel && a.network === src.network && a.currency === src.currency,
        '退款必须关联原收款渠道、网络和币种',
      )
      guard(!book.lines.some((l) => l.refunding), '请先核对在途退款')
      const expected = nativeShare(src.native, src.currency, a.cents, book.gross, book.refunded)
      guard(expected === nativeShare(a.native, a.currency, 1, 1), '请按原收款折算比例核对退款原币额')
    }
  } else {
    guard(dispute && !dispute.decided, '当前没有待处理案件')
    if (a.kind === 'respond') guard(!dispute.response, '已记录对方答辩')
    if (a.kind === 'propose')
      guard(dispute.response && !dispute.proposal, '请先核对对方答辩，已有方案须先复核')
    if (a.kind === 'appeal') guard(dispute.proposal && !dispute.appealed, '可对初步方案申请一次复核')
    if (a.kind === 'decide') guard(dispute.proposal && !line.reserved, '请先出具方案并核清在途金额')
  }
  return a
}

export async function finance(id: string, raw: unknown) {
  guard(mode() !== 'x_review', '核验环境禁止结算', 'SOURCE_NOT_ALLOWED', 403)
  const { expectedVersion, command } = input.parse(raw)
  try {
    await db().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "CampaignOrder" WHERE id=${id} FOR UPDATE`
      const o = await tx.campaignOrder.findUnique({
        where: { id },
        include: {
          financeEvents: logQuery,
          items: {
            select: {
              id: true,
              deliveryStatus: true,
              reports: { orderBy: { measuredOn: 'desc' }, take: 1, select: { measuredOn: true } },
            },
          },
        },
      })
      guard(o, '订单不存在', 'NOT_FOUND', 404)
      guard(o.version === expectedVersion, '订单已更新，请重载', 'VERSION_CONFLICT')
      const book = ledger(o.financeEvents)
      guard(
        book &&
          o.paidAmountUsd &&
          book.gross === o.paidAmountUsd * 100 &&
          ['PAID', 'LIVE', 'COMPLETED'].includes(o.status),
        '请先核款并锁定分项',
      )
      if (o.stripeLive)
        guard(
          !['invoice', 'send', 'check'].includes(command.kind),
          '正式订单仅支持 Stripe 收据及渠道对账',
        )
      if (command.kind === 'invoice')
        guard(book.channel === 'stripe', '仅支持 Stripe 订单开单', 'CHANNEL_DISABLED')
      if (command.kind === 'send') {
        guard(
          book.channel === 'stripe' || (book.channel === 'alipay' && alipayBackup()),
          '该交易渠道未启用',
          'CHANNEL_DISABLED',
        )
        guard(command.channel === book.channel, '同一订单不可切换结算渠道', 'CHANNEL_DISABLED')
      }
      // Turning off new fallback transfers must not strand a previously submitted operation.
      if (command.kind === 'check')
        guard(
          book.entries.some(
            (e) =>
              e.id === command.entry &&
              e.channel === book.channel &&
              (e.channel === 'stripe' || e.channel === 'alipay'),
          ),
          '请核对原渠道流水',
          'CHANNEL_DISABLED',
        )
      if (command.kind === 'send' || command.kind === 'check')
        guard(
          !(await tx.stripeCheckout.findUnique({ where: { campaignId: id } })),
          '该订单由 Stripe 自动核对，请在 Connect 面板处理',
        )
      const a = authorize(book, o, command)
      await append(tx, id, o.version + 1, a)
      if (a.kind === 'check') {
        const entry = book.entries.find((e) => e.id === a.entry)
        if (entry?.direction === 'payout')
          await queueChanges(tx, id, o.version + 1, 'payout', entry.itemId)
        if (entry?.direction === 'refund') await queueChanges(tx, id, o.version + 1, 'refundCheck')
      }
      await tx.campaignOrder.update({ where: { id }, data: { version: { increment: 1 } } })
      await tx.auditEvent.create({
        data: {
          entityType: 'order',
          entityId: id,
          actor: 'operator',
          action: 'finance',
          details: { kind: a.kind, itemId: 'itemId' in a ? a.itemId : null },
        },
      })
    })
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
      throw new Problem(409, 'DUPLICATE_PAYMENT', '流水或单据号已使用')
    throw e
  }
}
