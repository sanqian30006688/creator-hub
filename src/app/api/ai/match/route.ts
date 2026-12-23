import { secureCookie } from '@/server/entry'
import type { NextRequest } from 'next/server'
import { visitor, disclose, controls } from '@/server/protection'
import { catalog } from '@/server/catalog'
import { body, digest, endpoint, guard, productHash, random, rate, reply } from '@/server/http'
import { db } from '@/server/db'
import { matchRequest } from '@/contracts/http'
import { mockMatch } from '@/adapters/demo'
import { features } from '@/server/config'
import { selectDirect } from '@/server/selection'
import { cartEligible } from '@/domain/catalog'
import { day } from '@/domain/metrics'
export function POST(req: NextRequest) {
  return endpoint(req, async () => {
    const user = await visitor(req, 'match')
    const f = features()
    if ((await controls()).pauseBilling) {
      f.claude = false
      f.web = false
    }
    guard(f.mode !== 'x_review', '核验环境不开放选人', 'SOURCE_NOT_ALLOWED', 403)
    const input = await body(req, matchRequest)
    const session = user ? digest(['visitor', user.id]) : req.cookies.get('hub_visit')?.value || random()
    await rate('match' + session, 5, 60)
    const cards = await catalog(undefined, user?.id, f.mode === 'direct')
    guard(
      input.cartIds.every((id) => cards.some((c) => c.publicId === id && cartEligible(c))),
      '选择已变化，请先更新投放车',
      'CART_CHANGED',
    )
    const result =
      f.mode === 'demo'
        ? mockMatch(input, cards)
        : await selectDirect(input, cards, f, undefined, user?.id)
    await disclose(
      user?.id,
      result.ranked.filter((r) => !r.creator.own).map((r) => r.creator.publicId),
    )
    const match = await db().matchRun.create({
      data: {
        product: result.product,
        sessionHash: digest(session),
        productHash: productHash(input),
        ranked: result.ranked.map((r) => ({
          id: r.creator.publicId,
          reason: r.reason,
          format: r.format,
        })),
        expiresAt: new Date(Date.now() + day),
      },
    })
    const res = reply({ ...result, matchId: match.id })
    res.cookies.set('hub_visit', session, {
      httpOnly: true,
      sameSite: 'lax',
      secure: secureCookie(req),
      maxAge: 86400,
      path: '/',
    })
    return res
  })
}
