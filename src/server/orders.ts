import type { GlobalPreview } from './stripe/global-payout'
import { queueChanges } from './x-notices'
import { sandboxEnabled, liveEnabled } from './stripe/client'
import { ledger, logQuery, fundingInput, funding, append } from './finance'
import { z } from 'zod'
import { available, itemActions } from '@/domain/orders'
import { performance, reportInput, postLink } from './reports'
import { expire } from './creators'
import { alipayBackup, features, mode, scope } from './config'
import { pricingInput, fromEvent, recordedPricing } from './pricing'
import type { PricingSnapshot } from '@/domain/pricing'
import { money } from '@/contracts/http'
import { guard, Problem } from './http'
import { db } from './db'
import { ContactChannel, OutreachKind } from '@/generated/prisma/enums'
import { Prisma } from '@/generated/prisma/client'
export const version = z.number().int().positive()
const calendarDay = z.iso
  .date()
  .refine((s) => s >= new Date().toISOString().slice(0, 10), '日期不能早于今天（UTC）')
const outreach = z.strictObject({
  kind: z.enum(OutreachKind),
  channel: z.enum(ContactChannel),
  note: z.string().trim().max(500).optional(),
  followUpDate: calendarDay.optional(),
})
const action = z.strictObject({
  funding: fundingInput.optional(),
  outreach: outreach.optional(),
  report: reportInput.optional(),
  scheduledFor: calendarDay.optional(),
  expectedVersion: version,
  action: z.enum([
    'claim',
    'quote',
    'pay',
    'finish',
    'cancel',
    'pause',
    'resume',
    'refund',
    'contact',
    'followUp',
    'schedule',
    'confirm',
    'drop',
    'publish',
    'verify',
    'report',
    'edit',
  ]),
  amount: money.optional(),
  pricing: pricingInput.optional(),
  reason: z.string().trim().min(1).max(500).optional(),
  paymentLink: z
    .string()
    .regex(/^https:\/\/buy\.stripe\.com\/[a-zA-Z0-9]{8,140}$/, '请使用正式的 Stripe Payment Link')
    .optional(),
  reference: z.string().trim().max(120).optional(),
  notes: z.string().trim().max(2000).optional(),
  form: z.enum(['POST', 'THREAD', 'VIDEO']).optional(),
  url: z.string().max(500).optional(),
  dm: z.string().trim().min(1).max(900).optional(),
  brief: z.string().trim().min(1).max(3000).optional(),
  summary: z.string().trim().min(1).max(2000).optional(),
})
const orderBy = [{ createdAt: 'desc' as const }, { id: 'desc' as const }]
export async function readOrder(id: string, payoutPreview: GlobalPreview | null = null) {
  guard(mode() !== 'x_review', '核验工作台没有投放权限', 'SOURCE_NOT_ALLOWED', 403)
  await expire()
  const [order, events, history, reports] = await db().$transaction(
    [
      db().campaignOrder.findUnique({
        where: { id },
        include: {
          request: { include: { store: { select: { handle: true, topics: true, sampleUrl: true } } } },
          financeEvents: logQuery,
          stripeCheckout: {
            select: {
              grossUsd: true,
              settlementCurrency: true,
              settledMinor: true,
              feeMinor: true,
              taxUsd: true,
              startedAt: true,
              grossGbp: true,
              feeGbp: true,
              blocked: true,
              session: true,
              charge: true,
              moves: {
                orderBy: { createdAt: 'desc' },
                select: {
                  id: true,
                  kind: true,
                  itemId: true,
                  amount: true,
                  globalCountry: true,
                  globalGbp: true,
                  usd: true,
                  reference: true,
                  state: true,
                },
              },
            },
          },
          items: {
            include: {
              creator: { select: { source: true, rights: true, rightsUntil: true } },
            },
            orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
          },
        },
      }),
      db().auditEvent.findMany({ where: { entityType: 'order', entityId: id }, orderBy }),
      db().outreach.findMany({ where: { item: { campaignId: id } }, orderBy: { itemVersion: 'desc' } }),
      db().deliveryReport.findMany({
        where: { item: { campaignId: id } },
        orderBy: { itemVersion: 'desc' },
      }),
    ],
    { isolationLevel: 'RepeatableRead' },
  )
  guard(order, '需求不存在', 'NOT_FOUND', 404)
  const last = events.find((e) => e.action === 'pay' || e.action === 'quote')
  const items = order.items.map(({ creator, ...item }) => {
    const permitted = mode() === 'demo' || scope(creator, 'commercial')
    return {
      ...item,
      permitted,
      outreach: permitted ? history.filter((r) => r.itemId === item.id) : [],
      reports: permitted
        ? reports
            .filter((r) => r.itemId === item.id)
            .map((r) => ({
              ...performance(r),
              shareLink: r.shareLink,
              createdAt: r.createdAt,
              id: r.id,
            }))
        : [],
    }
  })
  const { financeEvents, stripeCheckout, ...header } = order
  const live = order.stripeLive && liveEnabled()
  const recipients =
    sandboxEnabled() || live
      ? await db().stripeRecipient.findMany({
          where: {
            creatorId: { in: items.map((i) => i.creatorId) },
            platform: live ? process.env.STRIPE_LIVE_ACCOUNT : process.env.STRIPE_SANDBOX_ACCOUNT,
          },
          select: { creatorId: true, ready: true, handle: true, globalCountry: true },
        })
      : []
  return {
    ...header,
    stripeManaged: !!stripeCheckout,
    alipayAvailable:
      alipayBackup() && !stripeCheckout && (mode() === 'demo' || !order.stripePaymentLink),
    connect:
      sandboxEnabled() || live
        ? {
            live,
            recipients,
            payoutPreview,
            checkout: stripeCheckout && { ...stripeCheckout, session: !!stripeCheckout.session },
          }
        : null,
    finance: ledger(financeEvents),
    items,
    pricing: fromEvent(last?.details),
    pricingEventId: last?.id ?? null,
    events,
  }
}
export async function changeOrder(id: string, itemId: string | undefined, raw: unknown) {
  const a = action.parse(raw)
  const key = a.action
  guard(!a.funding || key === 'pay', '仅在核款时锁价')
  guard(!!a.report === (key === 'report'), '请填写完整的报告数据', 'INVALID_INPUT', 422)
  guard(!a.pricing || key === 'quote', '仅报价操作可提交成本参数', 'INVALID_INPUT', 422)
  guard(
    !a.outreach || key === 'contact' || key === 'followUp',
    '仅联系时可登记邀约',
    'INVALID_INPUT',
    422,
  )
  guard(
    !a.scheduledFor || key === 'confirm' || key === 'schedule',
    '仅确认或改期时可登记发布日期',
    'INVALID_INPUT',
    422,
  )
  const f = features()
  guard(f.mode !== 'x_review', '核验环境禁止投放', 'SOURCE_NOT_ALLOWED', 403)
  try {
    await db().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "CampaignOrder" WHERE id=${id} FOR UPDATE`
      // Serialize consent checks and new private notes with creator withdrawal.
      if (f.mode === 'direct')
        await tx.$queryRaw`SELECT c.id FROM "Creator" c JOIN "CampaignItem" i ON i."creatorId"=c.id WHERE i."campaignId"=${id} ORDER BY c.id FOR SHARE OF c`
      const order = await tx.campaignOrder.findUnique({
        where: { id },
        include: {
          financeEvents: logQuery,
          request: true,
          items: {
            include: {
              creator: true,
            },
          },
        },
      })
      guard(order, '需求不存在', 'NOT_FOUND', 404)
      if (order.stripeLive && !order.items.length)
        guard(key === 'cancel', '请先完成达人授权与收款身份核实')
      if (order.stripeLive) guard(key !== 'pay' && !a.paymentLink, '正式订单只接受 Stripe 服务端确认')
      if (['quote', 'pay', 'cancel', 'drop', 'confirm', 'refund'].includes(key))
        guard(
          !(await tx.stripeCheckout.findUnique({ where: { campaignId: id } })),
          'Stripe 收银台已锁定该订单，请先同步支付状态',
        )
      const book = ledger(order.financeEvents)
      const active = order.items.filter((i) => i.deliveryStatus !== 'DROPPED')
      if (f.mode === 'direct' && !['pause', 'cancel', 'refund', 'drop'].includes(key))
        guard(
          active.every((i) => scope(i.creator, 'commercial')),
          '有创作者授权到期或已撤回，请先移除或暂停履约',
          'SOURCE_NOT_ALLOWED',
          403,
        )
      let pricing: PricingSnapshot | undefined
      const update: Prisma.CampaignOrderUpdateInput = { version: { increment: 1 } }
      if (itemId) {
        const item = active.find((i) => i.id === itemId)
        guard(item, '无效的明细', 'NOT_FOUND', 404)
        const line = book?.lines.find((l) => l.itemId === item.id)
        guard(!line?.dispute || key === 'report', '此分项已有纠纷，请在结算面板处理')
        guard(item.version === a.expectedVersion, '明细已变更，请刷新', 'VERSION_CONFLICT')
        guard(
          !order.holdReason &&
            (itemActions(order.status, item.deliveryStatus).includes(key) ||
              (key === 'edit' && available(order.status, false).includes('generate'))),
          '当前阶段不允许此操作',
        )
        const patch: Prisma.CampaignItemUpdateInput = { version: { increment: 1 } }
        const lastContact =
          item.deliveryStatus === 'CONTACTED'
            ? await tx.outreach.findFirst({
                where: { itemId: item.id },
                orderBy: { itemVersion: 'desc' },
                select: { kind: true },
              })
            : null
        const declined = lastContact?.kind === 'DECLINED'
        if (key === 'contact' || key === 'followUp') {
          // The original one-click contact endpoint did not record a channel.
          const entry: z.infer<typeof outreach> | null =
            a.outreach ?? (key === 'contact' ? ({ kind: 'SENT', channel: 'OTHER' } as const) : null)
          guard(
            entry && (entry.kind === 'SENT') === (key === 'contact'),
            '请选择正确的邀约结果',
            'INVALID_INPUT',
            422,
          )
          guard(!declined || entry.kind === 'INTERESTED', '对方已婉拒，仅在对方重新表达意向后恢复')
          guard(entry.kind !== 'DECLINED' || !entry.followUpDate, '婉拒后不再跟进', 'INVALID_INPUT', 422)
          patch.outreach = {
            create: {
              kind: entry.kind,
              channel: entry.channel,
              itemVersion: item.version + 1,
              note: entry.note || null,
              followUpDate: entry.followUpDate ? new Date(entry.followUpDate) : null,
            },
          }
          patch.deliveryStatus = 'CONTACTED'
        }
        if (key === 'schedule') {
          guard(
            a.scheduledFor && item.scheduledFor?.toISOString().slice(0, 10) !== a.scheduledFor,
            '请填写新的约定发布日期',
          )
        }
        if (a.scheduledFor) patch.scheduledFor = new Date(a.scheduledFor)
        if (key === 'confirm') {
          guard(!order.request || a.form === order.request.format, '合作形式须与原预约一致')
          guard(!declined, '对方已婉拒，不能确认合作')
          guard(a.amount && a.form, '请填写成交价和合作形式')
          patch.agreedPriceUsd = a.amount
          patch.collaborationForm = a.form
          patch.deliveryStatus = 'CONFIRMED'
        }
        if (key === 'drop') {
          guard(a.reason, '请填写移除原因')
          patch.deliveryStatus = 'DROPPED'
          if (active.length === 1) update.status = 'CANCELLED'
        }
        if (key === 'publish') {
          guard(a.url && postLink.test(a.url), '请填写有效 X 帖子链接')
          patch.publishedTweetUrl = a.url
          patch.deliveryStatus = 'PUBLISHED'
          update.status = 'LIVE'
        }
        if (key === 'report' && a.report) {
          guard(item.publishedTweetUrl && postLink.test(item.publishedTweetUrl), '发布链接不可用')
          const previous = await tx.deliveryReport.findFirst({
            where: { itemId: item.id },
            orderBy: { itemVersion: 'desc' },
            select: { measuredOn: true },
          })
          const start = previous?.measuredOn ?? order.paidAt ?? order.createdAt
          guard(
            a.report.measuredOn >= start.toISOString().slice(0, 10),
            '统计日不能早于核款日或上次统计日',
            'INVALID_INPUT',
            422,
          )
          const { measuredOn, impressions, likes, reposts, replies, bookmarks, shareLink } = a.report
          patch.reports = {
            create: {
              itemVersion: item.version + 1,
              measuredOn: new Date(measuredOn),
              impressions,
              likes,
              reposts,
              replies,
              bookmarks,
              shareLink,
            },
          }
        }
        if (key === 'verify') {
          guard(item.publishedTweetUrl, '缺失链接')
          patch.deliveryStatus = 'VERIFIED'
        }
        if (key === 'edit') {
          guard(a.dm && a.brief, '请填写素材')
          patch.generatedDm = a.dm
          patch.generatedBrief = { text: a.brief }
          patch.editedAt = new Date()
        }
        await tx.campaignItem.update({ where: { id: item.id }, data: patch })
      } else {
        guard(a.expectedVersion === order.version, '订单已更新，请重新载入', 'VERSION_CONFLICT')
        guard(
          available(order.status, !!order.holdReason).includes(key) ||
            (key === 'finish' && order.status === 'PAID' && !order.holdReason && book?.settled),
          '当前阶段不允许此操作',
        )
        guard(key !== 'refund' || !book, '请在分项结算内登记退款，不可跳过核对')
        if (key === 'claim') update.status = 'QUOTING'
        if (key === 'quote') {
          guard(a.amount, '请填写给品牌的总报价')
          guard(a.amount <= order.targetBudgetUsd || a.reason, '超出预算，需记录品牌同意依据')
          pricing = recordedPricing(a.amount, active, a.pricing)
          guard(
            a.amount >= active.reduce((n, i) => n + (i.agreedPriceUsd ?? 0), 0),
            '品牌总价须覆盖已确认的达人报酬',
          )
          update.quotedTotalUsd = a.amount
          update.quoteApprovalRef = a.reason ?? null
          update.adminNotes = a.notes
          update.productSummary = a.summary
          guard(!a.paymentLink || f.liveOrders, '当前未开放收款链接')
          update.stripePaymentLink =
            f.mode === 'demo' ? 'demo_' + order.orderNo + '_' + a.amount : (a.paymentLink ?? null)
        }
        if (key === 'pay') {
          guard(
            active.length && active.every((i) => i.deliveryStatus === 'CONFIRMED'),
            '请先确认每位创作者的合作价格',
          )
          guard(order.quotedTotalUsd && a.amount === order.quotedTotalUsd, '金额必须与核准的报价一致')
          guard(f.mode === 'demo' || (f.liveOrders && a.funding), '请启用人工核款并填写完整流水')
          guard(a.funding || a.reference, '请填写流水')
          guard(!a.funding || !a.reference, '请勿重复填写流水号')
          if (a.funding?.transfer.channel === 'alipay')
            guard(
              alipayBackup() && (f.mode === 'demo' || !order.stripePaymentLink),
              '支付宝备用未开启或订单已绑定 Stripe',
              'CHANNEL_DISABLED',
            )
          if (f.mode !== 'demo' && a.funding?.transfer.channel === 'stripe')
            guard(order.stripePaymentLink, '请先保存 Stripe 收款链接')
          const saved = await tx.auditEvent.findFirst({
            where: { entityType: 'order', entityId: id, action: 'quote' },
            orderBy,
            select: { details: true },
          })
          pricing = recordedPricing(order.quotedTotalUsd, active, undefined, fromEvent(saved?.details))
          const info = a.funding ?? {
            agreement: '历史演示接口 · 按采购价分摊',
            transfer: {
              channel: 'stripe' as const,
              currency: 'USD' as const,
              native: String(a.amount),
              reference: a.reference!,
              bearer: 'platform' as const,
              fee: pricing.result.costs!.processingCents,
              proof: '模拟核款',
            },
          }
          await append(tx, id, order.version + 1, funding(a.amount * 100, active, info))
          update.paymentRef = info.transfer.reference
          update.paidAt = new Date()
          update.paidAmountUsd = a.amount
          update.confirmedBy = 'operator'
          update.status = 'PAID'
        }
        if (key === 'finish') {
          guard(
            !book?.hold &&
              active.length &&
              active.every((i) => {
                const l = book?.lines.find((l) => l.itemId === i.id)
                return l?.dispute ? l.settled : i.deliveryStatus === 'VERIFIED'
              }),
            '仍有未核验的交付',
          )
          update.status = 'COMPLETED'
          update.completedAt = new Date()
        }
        if (['cancel', 'pause', 'resume', 'refund'].includes(key))
          guard(a.reason, '请记录原因或处理凭据')
        if (key === 'pause') update.holdReason = a.reason
        if (key === 'resume') update.holdReason = null
        if (key === 'cancel' || key === 'refund') {
          update.status = 'CANCELLED'
          update.stripePaymentLink = null
          update.holdReason = null
        }
      }
      await tx.campaignOrder.update({ where: { id }, data: update })
      if (itemId && (key === 'drop' || a.outreach?.kind === 'DECLINED')) {
        await tx.xNotice.deleteMany({
          where: {
            campaignId: id,
            subscription: { creatorId: active.find((i) => i.id === itemId)!.creatorId },
            state: { in: ['pending', 'review', 'sending'] },
          },
        })
      }
      if (update.status === 'CANCELLED') {
        await tx.xNotice.deleteMany({
          where: { campaignId: id, state: { in: ['pending', 'review', 'sending'] } },
        })
      }
      if (key !== 'contact' || a.outreach?.channel !== 'X_DM') {
        await queueChanges(
          tx,
          id,
          order.version + 1,
          key === 'drop' && update.status === 'CANCELLED' ? 'cancel' : key,
          itemId,
        )
      }
      await tx.auditEvent.create({
        data: {
          entityType: 'order',
          entityId: id,
          actor: 'operator',
          action: key,
          details: {
            ...(pricing && { pricing }),
            ...(a.scheduledFor && { scheduledFor: a.scheduledFor }),
            itemId: itemId ?? null,
            amount: a.amount ?? null,
            reason: a.reason ?? null,
            from: order.status,
            to: String(update.status || order.status),
          },
        },
      })
    })
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
      throw new Problem(409, 'DUPLICATE_PAYMENT', '该流水已使用')
    throw e
  }
  return readOrder(id)
}
