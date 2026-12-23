import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { reader } from '@/server/access'
import { db } from '@/server/db'
import { body, digest, endpoint, guard, rate, reply } from '@/server/http'
import { visitor } from '@/server/protection'
import { connect, liveEnabled } from '@/server/stripe/client'
import { checkout, currentCharge } from '@/server/stripe/checkout'
const base = { orderNo: z.string().regex(/^XS-[A-F0-9]{12}$/), checkout: z.uuid() }
const request = z.discriminatedUnion('action', [
  z.strictObject({
    ...base,
    action: z.literal('pay'),
    version: z.number().int().positive(),
    gross: z.number().int().positive(),
    accepted: z.literal(true),
  }),
  z.strictObject({ ...base, action: z.literal('receipt') }),
])
export function POST(req: NextRequest) {
  return endpoint(req, async () => {
    guard(liveEnabled(), '暂未开放', 'NOT_FOUND', 404)
    const user = await visitor(req, 'orders'),
      cookie = reader(req)
    guard(user && cookie, '请使用下单账号及查单授权', 'FORBIDDEN', 403)
    const a = await body(req, request)
    await rate('stripe-buyer:' + user.id, 12, 10)
    const order = await db().campaignOrder.findFirst({
      where: {
        orderNo: a.orderNo,
        memberId: user.id,
        stripeLive: true,
        access: { grants: { some: { sessionHash: digest(cookie), expiresAt: { gt: new Date() } } } },
        stripeCheckout: { id: a.checkout, live: true, platform: process.env.STRIPE_LIVE_ACCOUNT },
      },
      select: { id: true, stripeCheckout: true },
    })
    guard(order?.stripeCheckout, '未找到正式订单', 'NOT_FOUND', 404)
    const c = await connect()
    if (a.action === 'receipt') {
      const ch = await currentCharge(c, order.stripeCheckout)
      guard(
        ch.receipt_url && new URL(ch.receipt_url).origin === 'https://pay.stripe.com',
        '请稍后重试或联系财务索取收据',
      )
      return reply({ url: ch.receipt_url })
    }
    return reply({
      url: await checkout(c, order.id, a.version, {
        cookie,
        memberId: user.id,
        checkout: a.checkout,
        gross: a.gross,
      }),
    })
  })
}
