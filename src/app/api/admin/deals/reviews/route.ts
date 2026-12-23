import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { reviewAction, reviewStatus } from '@/contracts/deals'
import { auth, body, endpoint, guard, reply } from '@/server/http'
import { mode } from '@/server/config'
import { controls } from '@/server/protection'
import { dbConflict, reviewQueue, reviewStore } from '@/server/deals'

async function handle(req: NextRequest) {
  return endpoint(req, async () => {
    await auth(req)
    guard(mode() !== 'x_review', '核验环境未开放', 'NOT_FOUND', 404)
    if (req.method === 'GET') {
      const q = req.nextUrl.searchParams
      return reply(
        await reviewQueue(
          reviewStatus.parse(q.get('status') ?? 'pending'),
          z.coerce
            .number()
            .int()
            .min(1)
            .max(10000)
            .parse(q.get('page') ?? 1),
        ),
      )
    }
    const decision = await body(req, reviewAction)
    if (decision.action === 'approveStore')
      guard(!(await controls()).freeze, '公测暂停期间不能上架', 'PAUSED', 403)
    try {
      await reviewStore(decision)
      return reply({ ok: true })
    } catch (e) {
      dbConflict(e)
    }
  })
}
export { handle as GET, handle as POST }
