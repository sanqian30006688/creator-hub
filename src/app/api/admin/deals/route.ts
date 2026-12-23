import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { auth, body, endpoint, guard, reply } from '@/server/http'
import { mode } from '@/server/config'
import { adminAction, focusOrder } from '@/contracts/deals'
import { advance } from '@/server/deal-orders'
import { desk, dbConflict } from '@/server/deals'
async function handle(req: NextRequest) {
  return endpoint(req, async () => {
    const { csrf } = await auth(req)
    guard(mode() !== 'x_review', '核验环境未开放', 'NOT_FOUND', 404)
    if (req.method === 'GET') {
      const page = z.coerce
        .number()
        .int()
        .min(1)
        .max(10000)
        .parse(req.nextUrl.searchParams.get('orderPage') ?? 1)
      return reply(
        await desk(
          { role: 'operator' },
          csrf,
          1,
          page,
          focusOrder.parse(req.nextUrl.searchParams.get('order') ?? undefined),
        ),
      )
    }
    try {
      await advance({ role: 'operator' }, await body(req, adminAction))
      return reply({ ok: true })
    } catch (e) {
      dbConflict(e)
    }
  })
}
export { handle as GET, handle as POST }
