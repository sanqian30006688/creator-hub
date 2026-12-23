import { fundingAccount } from './global-recipient'
import type { Prisma } from '@/generated/prisma/client'
import { brand } from '@/domain/brand'
import { managedSplit } from '@/domain/pricing'
import { db } from '../db'
import { scope } from '../config'
import { digest, guard } from '../http'
import { externalAllowed } from '../protection'
import { acceptingPayments, liveEnabled, recipient, type Connection } from './client'

type Tx = Prisma.TransactionClient
const items = {
  where: { deliveryStatus: { not: 'DROPPED' } },
  orderBy: { id: 'asc' },
  include: { creator: true },
} as const
const details = {
  items,
  stripeCheckout: true,
  request: {
    select: {
      storeId: true,
      format: true,
      store: {
        select: { memberId: true, handle: true, listed: true, availableOn: true, through: true },
      },
    },
  },
}
type Order = Prisma.CampaignOrderGetPayload<{ include: typeof details }>

async function locked(tx: Tx, id: string, version: number) {
  await tx.$queryRaw`SELECT id FROM "CampaignOrder" WHERE id=${id} FOR UPDATE`
  await tx.$queryRaw`SELECT c.id FROM "Creator" c JOIN "CampaignItem" i ON c.id=i."creatorId" WHERE i."campaignId"=${id} ORDER BY c.id FOR SHARE OF c`
  const o = await tx.campaignOrder.findUniqueOrThrow({ where: { id }, include: details })
  guard(
    o.stripeLive &&
      o.memberId &&
      !o.stripePaymentLink &&
      !o.paidAt &&
      !o.holdReason &&
      o.status === 'QUOTING' &&
      o.version === version,
    '订单不属于正式交易或已变更',
  )
  return o
}
function approvedItems(o: Order) {
  guard(
    o.quotedTotalUsd &&
      o.quotedTotalUsd <= 999999 &&
      o.items.length &&
      o.items.every(
        (i) =>
          i.deliveryStatus === 'CONFIRMED' &&
          i.agreedPriceUsd &&
          i.agreedPriceUsd > 0 &&
          i.creator.isActive &&
          scope(i.creator, 'commercial') &&
          scope(i.creator, 'display'),
      ),
    '须先确认所有达人价格、上架状态及有效商业授权',
  )
  if (o.request) {
    const s = o.request.store
    const item = o.items[0]
    guard(
      o.items.length === 1 &&
        s.listed &&
        item.scheduledFor &&
        item.scheduledFor >= s.availableOn &&
        item.scheduledFor <= s.through &&
        item.creator.rightsUntil &&
        item.creator.rightsUntil >= item.scheduledFor &&
        item.scheduledFor.toISOString().slice(0, 10) >= new Date().toISOString().slice(0, 10) &&
        item.collaborationForm === o.request.format,
      '请确认达人上架、合作形式和有效档期',
    )
  }
  return o.quotedTotalUsd * 100
}
export function quoteHash(
  o: Pick<Order, 'id' | 'memberId' | 'orderNo' | 'quotedTotalUsd' | 'contactEmail' | 'items'>,
) {
  return digest([
    'gb-quote-v1',
    o.id,
    o.memberId,
    o.orderNo,
    o.quotedTotalUsd,
    o.contactEmail,
    o.items.map((i) => [i.id, i.creatorId, i.agreedPriceUsd, i.collaborationForm, i.scheduledFor]),
  ])
}
export async function assign(
  c: Connection,
  id: string,
  version: number,
  itemId: string,
  handle: string,
  actor: string,
) {
  guard(c.live && acceptingPayments(), '正式入驻已暂停')
  await externalAllowed()
  await db().$transaction(async (tx) => {
    const o = await locked(tx, id, version)
    const item = o.items.find((i) => i.id === itemId)
    guard(!o.request || o.request.store.handle === handle, '达人必须与原始合作需求一致')
    guard(!o.stripeCheckout && item && scope(item.creator, 'commercial'), '当前无法关联达人')
    const store = await tx.creatorStore.findUnique({
      where: { handle },
      include: { member: { select: { provider: true, disabledAt: true } } },
    })
    guard(
      store &&
        store.memberId !== o.memberId &&
        store.reviewStatus === 'approved' &&
        store.listed &&
        store.member.provider === 'x' &&
        !store.member.disabledAt,
      '请核对已通过审核的本人 X 店铺，不能向下单人分账',
    )
    const creatorId = item.creatorId
    guard(
      !(await tx.stripeRecipient.findFirst({
        where: { OR: [{ creatorId }, { memberId: store.memberId }] },
      })),
      '已绑定，不能重定向收款账户',
    )
    await tx.stripeRecipient.create({
      data: { platform: c.platform, creatorId, memberId: store.memberId, handle },
    })
    await tx.campaignOrder.update({ where: { id }, data: { version: { increment: 1 } } })
    await tx.auditEvent.create({
      data: {
        actor,
        entityType: 'order',
        entityId: id,
        action: 'stripe_bind',
        details: { itemId, store: store.id },
      },
    })
  })
}
export async function ready(c: Connection, id: string, version: number) {
  guard(c.live && liveEnabled() && acceptingPayments(), '已暂停新收款')
  await externalAllowed()
  const o = await db().campaignOrder.findUniqueOrThrow({ where: { id }, include: details })
  guard(o.version === version && o.stripeLive && o.memberId, '请刷新订单')
  approvedItems(o)
  for (const i of o.items) {
    const r = await recipient(c, i.creatorId)
    if (r.globalCountry) await fundingAccount(c)
    guard(
      r.ready &&
        r.memberId &&
        r.memberId !== o.memberId &&
        (!o.request || o.request.store.memberId === r.memberId),
      '达人尚未取得 Stripe 分账与提现权限，或与下单人为同一账号',
    )
  }
}
export async function approve(
  c: Connection,
  id: string,
  version: number,
  taxUsd: number,
  reviewRef: string,
  actor: string,
) {
  await ready(c, id, version)
  return db().$transaction(async (tx) => {
    const o = await locked(tx, id, version)
    const grossUsd = approvedItems(o)
    guard(
      !o.stripeCheckout && reviewRef.trim().length >= 4 && managedSplit(grossUsd, taxUsd, o.items),
      '已锁价或税后总价不足以支付达人',
    )
    const row = await tx.stripeCheckout.create({
      data: {
        campaignId: id,
        platform: c.platform,
        grossUsd,
        live: true,
        taxUsd,
        reviewedBy: actor,
        reviewRef,
        quoteHash: quoteHash(o),
      },
    })
    await tx.campaignOrder.update({ where: { id }, data: { version: { increment: 1 } } })
    await tx.auditEvent.create({
      data: {
        actor,
        entityType: 'order',
        entityId: id,
        action: 'stripe_approve',
        details: {
          seller: brand.merchant,
          currency: 'USD',
          grossUsd,
          taxUsd,
          reviewRef,
          checkout: row.id,
        },
      },
    })
    return row
  })
}
export type Buyer = { cookie: string; memberId: string; checkout: string; gross: number }
export async function beginPayment(c: Connection, id: string, version: number, b: Buyer) {
  await ready(c, id, version)
  return db().$transaction(async (tx) => {
    const o = await locked(tx, id, version),
      r = o.stripeCheckout
    guard(
      o.memberId === b.memberId &&
        (await tx.orderGrant.findFirst({
          where: { campaignId: id, sessionHash: digest(b.cookie), expiresAt: { gt: new Date() } },
        })),
      '查单授权已失效',
      'FORBIDDEN',
      403,
    )
    guard(
      r?.live &&
        r.platform === c.platform &&
        r.id === b.checkout &&
        !r.blocked &&
        r.taxUsd !== null &&
        r.grossUsd === approvedItems(o) &&
        r.grossUsd === b.gross &&
        r.quoteHash === quoteHash(o),
      '请重新审核收款明细',
    )
    const row = r.startedAt
      ? r
      : await tx.stripeCheckout.update({ where: { id: r.id }, data: { startedAt: new Date() } })
    if (!r.startedAt)
      await tx.auditEvent.create({
        data: {
          actor: 'buyer',
          entityId: id,
          entityType: 'order',
          action: 'stripe_consent',
          details: {
            checkout: r.id,
            version: 1,
            grossUsd: b.gross,
            taxUsd: r.taxUsd,
            seller: brand.merchant,
          },
        },
      })
    return { row, orderNo: o.orderNo }
  })
}
