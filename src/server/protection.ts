import { exposureKey } from '@/domain/catalog'
import type { NextRequest } from 'next/server'
import { cookies } from 'next/headers'
import { redirect } from 'next/navigation'
import { db } from './db'
import { betaCookie, memberFrom } from './identity'
import { guard, rate } from './http'
import { mode } from './config'

export const controls = async () =>
  (await db().protection.findUnique({ where: { id: 'site' } })) ?? {
    id: 'site',
    freeze: false,
    pauseBilling: false,
    inviteOnly: false,
    version: 0,
  }
export async function externalAllowed() {
  const state = await controls()
  guard(!state.pauseBilling && !state.freeze, '管理员已暂停外部调用', 'EMERGENCY_STOP', 503)
}
export async function access(token?: string) {
  const [settings, viewer] = await Promise.all([controls(), memberFrom(token)])
  return {
    viewer,
    blocked: settings.freeze || mode() === 'x_review',
    required: mode() !== 'demo' || settings.inviteOnly,
  }
}
export async function pageAccess() {
  const a = await access((await cookies()).get(betaCookie())?.value)
  if (a.blocked) redirect('/beta?error=paused')
  if (a.required && !a.viewer) redirect('/beta')
  return a.viewer
}
export async function visitor(
  req: NextRequest,
  action: 'orders' | 'campaigns' | 'creators' | 'match' | 'feedback',
) {
  const a = await access(req.cookies.get(betaCookie())?.value)
  guard(!a.blocked, '当前环境未开放公测', 'PAUSED', 403)
  guard(a.viewer || (!a.required && action !== 'feedback'), '请先完成公测登录', 'AUTH_REQUIRED', 401)
  await rate(
    'site:' + action,
    { orders: 200, campaigns: 80, creators: 300, match: 40, feedback: 40 }[action],
    1,
  )
  if (a.viewer) {
    const [limit, minutes] = {
      orders: [30, 1],
      campaigns: [12, 60],
      creators: [30, 1],
      match: [5, 60],
      feedback: [10, 60],
    }[action]
    await rate(action + ':user:' + a.viewer.id, limit, minutes)
  }
  return a.viewer
}
// Distinct IDs across list, detail, cart, matching and page loads share one atomic UTC-day allowance.
export async function disclose(memberId: string | undefined, ids: string[]) {
  if (!memberId || !ids.length) return
  const day = new Date(new Date().toISOString().slice(0, 10))
  await db().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${memberId}, 7))`
    await tx.exposure.createMany({
      data: ids.map((publicId) => ({ memberId, day, publicId: exposureKey(publicId) })),
      skipDuplicates: true,
    })
    guard(
      (await tx.exposure.count({ where: { memberId, day } })) <= 60,
      '今日查看的达人数量已达公测上限',
      'VIEW_LIMIT',
      429,
    )
  })
}
