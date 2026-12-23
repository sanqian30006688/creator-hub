import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { db } from '@/server/db'
import { mode } from '@/server/config'
import { guard, reply, body, endpoint, digest, rate } from '@/server/http'
import { visitor } from '@/server/protection'
import { reader, setReader, restore } from '@/server/access'
import { clientOrders } from '@/server/reports'

function handle(req: NextRequest) {
  return endpoint(req, async () => {
    guard(mode() !== 'x_review', '核验环境不开放投放', 'SOURCE_NOT_ALLOWED', 403)
    const user = await visitor(req, 'orders')
    const cookie = reader(req)
    if (req.method === 'GET') return reply(await clientOrders(cookie, user?.id ?? null))
    if (req.method === 'DELETE') {
      if (cookie) await db().orderGrant.deleteMany({ where: { sessionHash: digest(cookie) } })
      return setReader(reply({ ok: true }), req, null)
    }
    const input = await body(
      req,
      z.strictObject({
        orderNo: z
          .string()
          .trim()
          .toUpperCase()
          .regex(/^XS-[A-F0-9]{12}$/, '请填写完整订单号'),
        code: z
          .string()
          .trim()
          .regex(/^[\w-]{43}$/, '请填写完整查询码'),
      }),
    )
    await rate('order-restore:' + input.orderNo, 12, 15)
    const token = await restore(req, input.orderNo, input.code, user?.id ?? null)
    return setReader(reply({ ok: true }), req, token)
  })
}
export { handle as GET, handle as POST, handle as DELETE }
