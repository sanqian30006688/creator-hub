import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { body, digest, endpoint, guard, rate, reply } from '@/server/http'
import { liveEnabled, connect } from '@/server/stripe/client'
import { db } from '@/server/db'
import { access, externalAllowed } from '@/server/protection'
import { betaCookie } from '@/server/identity'
import { creatorOnboarding, onboardingError, reserveRecipient } from '@/server/stripe/onboarding'
import { isTransferRegion } from '@/domain/stripe-onboarding'
import { isGlobalCountry } from '@/domain/global-regions'
const payload = z.strictObject({
  consent: z.literal(true),
  country: z.string().length(2).optional(),
  entity: z.enum(['individual', 'company']).optional(),
  email: z.email().max(254).optional(),
})
export function POST(req: NextRequest) {
  return endpoint(req, async () => {
    guard(liveEnabled(), '暂未开放', 'NOT_FOUND', 404)
    const raw = req.cookies.get(betaCookie())?.value
    const { viewer, blocked } = await access(raw)
    guard(
      !blocked &&
        viewer?.provider === 'x' &&
        viewer.xHandle &&
        raw &&
        req.headers.get('x-csrf') === digest(['deals', raw]),
      '请使用已核实的本人 X 身份',
      'FORBIDDEN',
      403,
    )
    const a = await body(req, payload)
    const existing = await db().stripeRecipient.findUnique({ where: { memberId: viewer.id } })
    guard(
      (!existing || existing.handle === viewer.xHandle) && (existing?.account || a.email),
      '请核对已绑定的达人账号和邮箱',
    )
    guard(
      existing?.account || isTransferRegion(a.country) || isGlobalCountry(a.country),
      '请选择真实居住地或企业注册地。若页面没有地区选项，请刷新达人工作台。',
      'STRIPE_REGION',
      422,
    )
    guard(
      !existing?.account || (!a.country && !a.email && !a.entity),
      '已有收款账户，请刷新工作台后继续入驻。',
      'STRIPE_REFRESH',
    )
    guard(!isGlobalCountry(a.country) || a.entity, '请选择个人或企业收款主体', 'STRIPE_ENTITY', 422)
    await rate('stripe-creator:' + viewer.id, 8, 30)
    await externalAllowed()
    try {
      const c = await connect()
      const r = existing ?? (await reserveRecipient(c, viewer.id, viewer.xHandle))
      return reply({
        url: await creatorOnboarding(c, r.creatorId, {
          id: viewer.id,
          handle: viewer.xHandle,
          email: a.email ?? '',
          country: a.country,
          entity: a.entity,
        }),
      })
    } catch (e) {
      onboardingError(e)
    }
  })
}
