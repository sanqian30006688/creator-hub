import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { body, endpoint, guard, rate, reply } from '@/server/http'
import { controls } from '@/server/protection'
import { mode } from '@/server/config'
import { creatorInvitation } from '@/server/x-notices'

// A short-lived invitation allows its holder to see the subscription phrase only.
export function POST(req: NextRequest) {
  return endpoint(req, async () => {
    guard(mode() === 'direct' && !(await controls()).freeze, '邀请不可用', 'NOT_FOUND', 404)
    await rate('x-invite', 60, 1)
    const input = await body(
      req,
      z.strictObject({ id: z.uuid(), code: z.string().regex(/^[A-F0-9]{24}$/) }),
    )
    return reply(await creatorInvitation(input.id, input.code))
  })
}
