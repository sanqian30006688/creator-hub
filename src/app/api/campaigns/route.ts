import { requestStore } from '@/server/managed-request'
import { externalAllowed } from '@/server/protection'
import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { visitor, disclose } from '@/server/protection'
import { orderRequest } from '@/contracts/http'
import { codeHash, grant, setReader } from '@/server/access'
import { db } from '@/server/db'
import { project } from '@/server/catalog'
import { guard, body, endpoint, reply, digest, productHash, rate } from '@/server/http'
import { randomBytes } from 'node:crypto'
import { pricePolicy } from '@/domain/metrics'
import { total } from '@/domain/catalog'
import { acceptingPayments } from '@/server/stripe/client'
import { mode } from '@/server/config'
import { Ranking } from '@/contracts/ai'
export function POST(req: NextRequest) {
  return endpoint(req, async () => {
    guard(mode() !== 'x_review', '核验环境不开放投放', 'SOURCE_NOT_ALLOWED', 403)
    const user = await visitor(req, 'campaigns')
    const key = z.uuid().parse(req.headers.get('idempotency-key'))
    const input = await body(req, orderRequest)
    if (input.booking || (mode() === 'direct' && process.env.ENABLE_HTTPS_BETA === 'true')) {
      guard(user && acceptingPayments(), '正式投放暂不可用，请稍后再试', 'PAUSED', 503)
      await externalAllowed()
    }
    const hash = digest(user ? [user.id, input] : input)
    await disclose(
      user?.id,
      input.items.map((i) => i.publicId),
    )
    const proof = z.uuid().nullable().parse(req.headers.get('x-receipt-proof'))
    // The submission key alone must not grant read access on replay.
    const code = proof
      ? Buffer.from(digest(['receipt-proof', key, proof]), 'hex').toString('base64url')
      : randomBytes(32).toString('base64url')
    const visit = user ? digest(['visitor', user.id]) : req.cookies.get('hub_visit')?.value
    return db().$transaction(async (tx) => {
      // Serialize retries of one submission without blocking unrelated orders.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 1))`
      const existing = await tx.campaignOrder.findUnique({ where: { idempotencyKey: key } })
      const receipt = async (o: { id: string; orderNo: string; createdAt: Date }) => {
        const check = codeHash(o.orderNo, code)
        let authorized = !existing
        if (!existing) {
          await tx.orderAccess.create({ data: { campaignId: o.id, codeHash: check } })
        } else if (proof) {
          await tx.$queryRaw`SELECT id FROM "CampaignOrder" WHERE id=${o.id} FOR UPDATE`
          authorized = !!(await tx.orderAccess.findUnique({
            where: { campaignId: o.id, codeHash: check },
            select: { campaignId: true },
          }))
        }
        const res = reply(
          {
            orderNo: o.orderNo,
            ...(authorized && { code }),
            createdAt: o.createdAt,
            itemCount: input.items.length,
            status: 'PENDING',
            contactEmailMasked: input.contactEmail[0] + '***@' + input.contactEmail.split('@')[1],
          },
          existing ? 200 : 201,
        )
        return authorized ? setReader(res, req, await grant(tx, req, o.id)) : res
      }
      if (existing) {
        guard(existing.requestHash === hash, '提交信息已改变，请重新确认', 'IDEMPOTENCY_CONFLICT')
        return receipt(existing)
      }
      await rate('orders' + (visit || input.contactEmail), 10, 60, tx)
      const request = input.booking && user ? await requestStore(tx, user.id, input) : undefined
      const managedItems = request ? [] : input.items
      const ids = managedItems.map((i) => i.publicId)
      await tx.$queryRaw`SELECT id FROM "Creator" WHERE "publicId" = ANY(${ids}::text[]) ORDER BY id FOR SHARE`
      const creators = await tx.creator.findMany({ where: { publicId: { in: ids } } })
      if (user) {
        const own = await tx.stripeRecipient.findFirst({
          where: { memberId: user.id, creatorId: { in: creators.map((c) => c.id) } },
          select: { creatorId: true },
        })
        guard(!own, '不能给自己下单', 'SELF_ORDER', 409)
      }
      guard(
        !ids.some((id) => id.startsWith('store_')),
        '请在达人预约页提交合作需求',
        'SELF_SERVICE_ONLY',
        409,
      )
      const selected = managedItems.map((item) => {
        const row = creators.find((c) => c.publicId === item.publicId)
        const c = row && project(row)
        guard(
          c && row && c.version === item.version,
          '创作者已下架或报价变动，请更新后再试',
          'CART_CHANGED',
          409,
          { publicId: item.publicId },
        )
        return { row, c }
      })
      const summary = total(selected.map((s) => s.c))
      guard(
        input.acceptManualQuote || (!summary.unknown && summary.max <= input.targetBudgetUsd),
        '请先接受人工核价',
        'QUOTE_ACK_REQUIRED',
        422,
      )
      const match =
        input.matchId && visit
          ? await tx.matchRun.findFirst({
              where: {
                id: input.matchId,
                sessionHash: digest(visit),
                productHash: productHash(input),
                expiresAt: { gt: new Date() },
              },
            })
          : null
      const ranked = match ? Ranking.parse({ ranked: match.ranked }).ranked : []
      const order = await tx.campaignOrder.create({
        data: {
          memberId: user?.id,
          stripeLive: !!user && acceptingPayments(),
          idempotencyKey: key,
          requestHash: hash,
          orderNo: 'XS-' + randomBytes(6).toString('hex').toUpperCase(),
          brandName: input.brandName,
          productSummary: input.description || (match?.product as { summary?: string } | null)?.summary,
          productUrl: input.productUrl,
          contactEmail: input.contactEmail,
          contactTwitter: input.contactTwitter,
          targetBudgetUsd: input.targetBudgetUsd,
          launchDate: input.launchDate ? new Date(input.launchDate) : undefined,
          acceptManualQuote: input.acceptManualQuote,
          ...(request && { request: { create: request } }),
          items: {
            create: selected.map(({ row, c }) => {
              const ai = ranked.find((r) => r.id === c.publicId)
              return {
                creatorId: row.id,
                selectionSnapshot: {
                  publicId: c.publicId,
                  creatorVersion: c.version,
                  priceSource: c.price?.source ?? 'UNKNOWN',
                  minUsd: c.price?.minUsd ?? null,
                  maxUsd: c.price?.maxUsd ?? null,
                  asOf: c.asOf,
                  policyVersion: pricePolicy,
                },
                aiMatchReason: ai?.reason,
                collaborationForm: ai?.format || 'POST',
              }
            }),
          },
        },
      })
      await tx.auditEvent.create({
        data: {
          entityType: 'order',
          entityId: order.id,
          actor: 'advertiser',
          action: 'PENDING',
          details: {
            count: input.items.length,
            ...(request && { channel: 'store', storeId: request.storeId }),
          },
        },
      })
      return receipt(order)
    })
  })
}
