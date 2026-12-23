import { z } from 'zod'
import type { Prisma } from '@/generated/prisma/client'
import { storeKey } from '@/domain/catalog'
import { dateOf, quote, storeAlias } from '@/domain/deals'
import { storedOffers } from '@/contracts/deals'
import type { OrderInput } from '@/contracts/http'
import { db } from './db'
import { guard } from './http'
import { scope } from './config'
import { listedStores, storeNiche } from './market'
import { register } from './creators'
import { acceptingPayments } from './stripe/client'
import { externalAllowed } from './protection'

type Tx = Prisma.TransactionClient

export async function requestStore(tx: Tx, buyer: string, input: OrderInput) {
  const a = input.booking
  guard(
    a &&
      input.items.length === 1 &&
      input.items[0].publicId === storeKey(a.storeId) &&
      input.launchDate &&
      input.acceptManualQuote &&
      input.description,
    '请核对达人、档期及正式报价条款',
    'INVALID_INPUT',
    422,
  )
  await tx.$queryRaw`SELECT id FROM "CreatorStore" WHERE id=${a.storeId} FOR UPDATE`
  const store = await tx.creatorStore.findFirst({
    where: {
      id: a.storeId,
      ...listedStores(new Date(dateOf())),
      member: { disabledAt: null, provider: 'x' },
    },
  })
  guard(
    store && store.version === input.items[0].version,
    '档期或报价已变动，请刷新后重新确认',
    'CART_CHANGED',
  )
  guard(store.memberId !== buyer, '不能给自己下单', 'SELF_ORDER')
  guard(
    input.launchDate >= dateOf(store.availableOn) && input.launchDate <= dateOf(store.through),
    '请选择有效档期',
  )
  const offer = storedOffers
    .parse(store.offers)
    .find((o) => o.format === a.offer.format && o.currency === a.offer.currency && o.net === a.offer.net)
  guard(
    offer && quote(offer.currency, offer.net)?.gross === a.expectedGross,
    '请刷新并核对最新报价',
    'CART_CHANGED',
  )
  return {
    storeId: store.id,
    storeVersion: store.version,
    format: offer.format,
    currency: offer.currency,
    net: offer.net,
    gross: a.expectedGross,
    terms: a.terms,
  }
}

export const verifyRequest = z.strictObject({
  expectedVersion: z.number().int().positive(),
  handle: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9_]{1,15}$/),
  reference: z.string().trim().min(4).max(120),
  rightsUntil: z.iso.date(),
  confirmed: z.literal(true),
})

// No payment or external account is created here. Verification requires an
// authenticated operator and evidence of the creator's commercial consent.
export async function authorizeRequest(id: string, a: z.infer<typeof verifyRequest>, actor: string) {
  guard(acceptingPayments(), '正式合作暂不可用', 'PAUSED', 503)
  await externalAllowed()
  await db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CampaignOrder" WHERE id=${id} FOR UPDATE`
    const order = await tx.campaignOrder.findUnique({
      where: { id },
      include: { request: true, items: true, stripeCheckout: true },
    })
    guard(
      order?.stripeLive &&
        order.memberId &&
        order.request &&
        order.launchDate &&
        order.status === 'PENDING' &&
        !order.items.length &&
        !order.stripeCheckout &&
        !order.paidAt &&
        !order.holdReason &&
        order.version === a.expectedVersion,
      '订单已处理或已变化，请刷新',
      'VERSION_CONFLICT',
    )
    const request = order.request
    await tx.$queryRaw`SELECT id FROM "CreatorStore" WHERE id=${request.storeId} FOR UPDATE`
    const store = await tx.creatorStore.findFirst({
      where: {
        id: request.storeId,
        ...listedStores(new Date(dateOf())),
        member: { disabledAt: null, provider: 'x' },
      },
    })
    guard(
      store && store.handle === a.handle && store.memberId !== order.memberId,
      '店铺、收款人或上架状态不符',
    )
    guard(
      store.availableOn <= order.launchDate &&
        order.launchDate <= store.through &&
        dateOf(order.launchDate) >= dateOf(),
      '原档期已不可用，请与品牌重新确认后提交',
    )
    guard(
      storedOffers
        .parse(store.offers)
        .some(
          (o) => o.format === request.format && o.currency === request.currency && o.net === request.net,
        ),
      '原报价已变更，请与品牌重新确认后提交',
    )
    guard(a.rightsUntil >= dateOf(order.launchDate), '授权需覆盖约定档期')
    const platform = process.env.STRIPE_LIVE_ACCOUNT!
    const link = await tx.stripeRecipient.findUnique({ where: { memberId: store.memberId } })
    let creator
    if (link)
      guard(link.platform === platform && link.handle === store.handle, '已有收款关联异常，需核对原账户')
    if (link && !link.prebound) {
      await tx.$queryRaw`SELECT id FROM "Creator" WHERE id=${link.creatorId} FOR SHARE`
      creator = await tx.creator.findUnique({ where: { id: link.creatorId } })
      guard(
        creator?.isActive &&
          scope(creator, 'commercial') &&
          scope(creator, 'display') &&
          creator.rightsUntil &&
          creator.rightsUntil >= order.launchDate,
        '关联的商业授权不可用，请先核实原档案',
      )
    } else {
      const created = await register(
        {
          source: 'DIRECT',
          reference: a.reference,
          rightsUntil: a.rightsUntil,
          approved: true,
          allowModel: false,
          name: storeAlias(store.id),
          lang: 'other',
          niche: storeNiche(store.topics),
          style: '其他形式',
        },
        tx,
        link?.creatorId,
      )
      // Keep the verified payment profile out of the public catalog. The listing
      // remains the only authority for the creator's displayed rates and status.
      creator = await tx.creator.update({
        where: { id: created.id },
        data: { isActive: true, publicId: storeKey(store.id) },
      })
      if (link)
        await tx.stripeRecipient.update({
          where: {
            creatorId: creator.id,
            memberId: store.memberId,
            platform,
            handle: store.handle,
            prebound: true,
          },
          data: { prebound: false },
        })
      else
        await tx.stripeRecipient.create({
          data: { creatorId: creator.id, platform, memberId: store.memberId, handle: store.handle },
        })
    }
    await tx.campaignItem.create({
      data: {
        campaignId: id,
        creatorId: creator.id,
        collaborationForm: request.format,
        scheduledFor: order.launchDate,
        selectionSnapshot: {
          publicId: storeAlias(store.id),
          creatorVersion: creator.version,
          priceSource: 'STORE',
          minUsd: null,
          maxUsd: null,
          asOf: dateOf(request.createdAt),
          policyVersion: 'store-brief-v1',
        },
      },
    })
    await tx.campaignOrder.update({
      where: { id },
      data: { status: 'QUOTING', version: { increment: 1 } },
    })
    await tx.auditEvent.create({
      data: {
        actor,
        entityType: 'order',
        entityId: id,
        action: 'claim',
        details: {
          storeId: store.id,
          recipientVerified: true,
          linked: !link,
          reference: a.reference,
          rightsUntil: a.rightsUntil,
          from: 'PENDING',
          to: 'QUOTING',
        },
      },
    })
  })
}
