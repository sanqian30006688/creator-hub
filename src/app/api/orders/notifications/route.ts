import { z } from 'zod'
import type { NextRequest } from 'next/server'
import { reader } from '@/server/access'
import { body, endpoint, reply, rate } from '@/server/http'
import { visitor } from '@/server/protection'
import { orderChange, orderSubscription } from '@/server/x-notices'

export function POST(req: NextRequest) {
  return endpoint(req, async () => {
    const viewer = await visitor(req, 'orders')
    const { orderNo, change } = await body(
      req,
      z.strictObject({
        orderNo: z.string().regex(/^XS-[A-F0-9]{12}$/),
        change: orderChange,
      }),
    )
    if (change.action === 'start') await rate('x-start:' + (viewer?.id ?? reader(req)), 12, 15)
    return reply(await orderSubscription(reader(req), viewer?.id ?? null, orderNo, change))
  })
}
