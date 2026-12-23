import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { auth, body, endpoint, guard, reply, digest, rate } from '@/server/http'
import { db } from '@/server/db'
import { readOrder } from '@/server/orders'
import { assign, approve } from '@/server/stripe/live'
import { connect, onboard, sandboxEnabled, liveEnabled } from '@/server/stripe/client'
import { checkout, expireCheckout, syncPayment } from '@/server/stripe/checkout'
import {
  reserve,
  settle,
  bankDecision,
  syncBank,
  verifyCharge,
  reconcileMove,
  release,
} from '@/server/stripe/moves'

const itemId = z.string().min(1).max(100)
const expectedVersion = z.number().int().positive()
const command = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('bind'),
    expectedVersion,
    itemId,
    handle: z
      .string()
      .trim()
      .toLowerCase()
      .regex(/^[a-z0-9_]{1,15}$/),
    confirmed: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('approve'),
    expectedVersion,
    taxUsd: z.number().int().nonnegative(),
    reviewRef: z.string().trim().min(4).max(120),
    confirmed: z.literal(true),
  }),
  z.strictObject({ action: z.enum(['checkout', 'sync', 'expire']), expectedVersion }),
  z.strictObject({
    action: z.literal('confirmGlobal'),
    entry: itemId,
    token: z.string().regex(/^[a-f0-9]{64}$/),
    expectedVersion,
    confirmed: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('cancelGlobal'),
    entry: itemId,
    expectedVersion,
    confirmed: z.literal(true),
  }),
  z.strictObject({
    action: z.enum(['onboard', 'payout', 'refund', 'recovery']),
    gbpPerUsd: z
      .string()
      .regex(/^0\.\d{1,8}$/)
      .optional(),
    itemId,
    expectedVersion,
    confirmed: z.literal(true).optional(),
  }),
  z.strictObject({ action: z.literal('release'), expectedVersion, confirmed: z.literal(true) }),
  z.strictObject({
    action: z.literal('retry'),
    entry: itemId,
    expectedVersion,
    confirmed: z.literal(true).optional(),
  }),
])

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return endpoint(req, async () => {
    const { session } = await auth(req)
    const live = liveEnabled()
    const actor = 'operator:' + digest(['payments', session.tokenHash]).slice(0, 16)
    if (live) await rate(actor, 30, 1)
    guard(live || sandboxEnabled(), '未启用测试收款', 'NOT_FOUND', 404)
    const { id } = await params
    const a = await body(req, command)
    const order = await readOrder(id)
    guard(a.expectedVersion === order.version, '请刷新订单', 'VERSION_CONFLICT')
    guard(live === order.stripeLive, '订单交易环境不符')
    if (live) {
      guard(!['checkout', 'onboard'].includes(a.action), '仅限本人操作')
      if (!['sync', 'expire'].includes(a.action))
        guard('confirmed' in a && a.confirmed, '请明确确认正式操作')
    } else guard(a.action !== 'bind' && a.action !== 'approve', '操作无效')
    const c = await connect()
    let preview
    let url: string | null = null
    if (a.action === 'bind') await assign(c, id, a.expectedVersion, a.itemId, a.handle, actor)
    else if (a.action === 'approve')
      await approve(c, id, a.expectedVersion, a.taxUsd, a.reviewRef, actor)
    else if (a.action === 'checkout') url = await checkout(c, id, a.expectedVersion)
    else if (a.action === 'expire') await expireCheckout(c, id, a.expectedVersion)
    else if (a.action === 'onboard') {
      const item = order.items.find((i) => i.id === a.itemId && i.deliveryStatus !== 'DROPPED')
      guard(item, '无效的演示达人')
      url = await onboard(c, id, item.creatorId)
    } else if (a.action === 'sync') {
      const row = await db().stripeCheckout.findUniqueOrThrow({ where: { campaignId: id } })
      if (!row.charge) await syncPayment(c, row)
      else {
        await verifyCharge(c, row)
        const moves = await db().stripeMove.findMany({
          where: { campaignId: id, reference: { not: null }, kind: { not: 'recovery' } },
        })
        for (const m of moves)
          if (m.globalCountry) await syncBank(c, row, m)
          else await reconcileMove(c, row, m.reference!, m.kind === 'payout' ? 'transfer' : 'refund')
      }
    } else if (a.action === 'confirmGlobal' || a.action === 'cancelGlobal') {
      const move = await db().stripeMove.findFirst({
        where: { id: a.entry, campaignId: id, state: 'pending', globalCountry: { not: null } },
      })
      guard(live && move, '无待确认的全球付款')
      await bankDecision(
        c,
        move,
        a.expectedVersion,
        actor,
        a.action === 'confirmGlobal' ? a.token : null,
      )
    } else if (a.action === 'release') {
      guard(live, '仅正式订单需要人工解除')
      await release(c, id, a.expectedVersion, actor)
    } else if (a.action === 'retry') {
      const m = await db().stripeMove.findFirst({
        where: { id: a.entry, campaignId: id, state: 'pending' },
      })
      guard(m, '无待核对分账')
      const row = await db().stripeCheckout.findUniqueOrThrow({ where: { campaignId: id } })
      await verifyCharge(c, row)
      preview = await settle(c, m)
    } else if ('itemId' in a) {
      const move = await reserve(c, id, a.expectedVersion, a.itemId, a.action, a.gbpPerUsd)
      preview = await settle(c, move)
    }
    return reply({ url, order: await readOrder(id, preview) })
  })
}
