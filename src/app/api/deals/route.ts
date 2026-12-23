import { requestSource } from '@/server/request-limits'
import type { NextRequest } from 'next/server'
import { z } from 'zod'
import { body, digest, endpoint, guard, rate, reply } from '@/server/http'
import { mode } from '@/server/config'
import { access } from '@/server/protection'
import { betaCookie } from '@/server/identity'
import { desk, editStore, dbConflict } from '@/server/deals'
import { advance, place } from '@/server/deal-orders'
import { userAction, focusOrder, discovery } from '@/contracts/deals'
const index = z.coerce.number().int().min(1).max(10000)
async function handle(req: NextRequest) {
  return endpoint(req, async () => {
    const raw = req.cookies.get(betaCookie())?.value
    const { viewer, blocked } = await access(raw)
    guard(!blocked, '公测已暂停', 'PAUSED', 403)
    guard(viewer, '请先完成公测登录', 'AUTH_REQUIRED', 401)
    const csrf = digest(['deals', raw])
    const { id, provider } = viewer
    const admission = req.cookies.get('hub_admission')?.value
    const read = req.method === 'GET'
    await rate('deals:' + id + ':' + req.method, read ? 40 : 25, 1)
    if (read) {
      const q = req.nextUrl.searchParams
      const role = z.enum(['brand', 'creator']).parse(q.get('role'))
      return reply(
        await desk(
          { role, id, provider, xHandle: viewer.xHandle, admission },
          csrf,
          index.parse(q.get('page') ?? 1),
          index.parse(q.get('orderPage') ?? 1),
          focusOrder.parse(q.get('order') ?? undefined),
          discovery.parse({
            store: q.get('store') ?? undefined,
            topic: q.get('topic') ?? undefined,
            keyword: q.get('keyword') ?? undefined,
          }),
        ),
      )
    }
    guard(req.headers.get('x-csrf') === csrf, '请刷新后重试', 'CSRF', 403)
    // The production client cannot nominate a handle, even when it matches.
    const a = await body(
      req,
      z.preprocess((value) => {
        if (
          mode() !== 'direct' ||
          !value ||
          typeof value !== 'object' ||
          !('action' in value) ||
          value.action !== 'list'
        )
          return value
        guard(!('handle' in value), '账号由 X 登录自动绑定，不能手动提交', 'INVALID_INPUT', 422)
        guard(provider === 'x' && viewer.xHandle, '请使用本人 X 账号重新登录', 'X_IDENTITY', 403)
        return { ...value, handle: viewer.xHandle }
      }, userAction),
    )
    const source = requestSource(req.headers)
    if (source && (a.action === 'list' || a.action === 'place'))
      await rate('store:' + a.action + ':network:' + source, a.action === 'list' ? 12 : 24, 60)
    const proof = req.cookies.get('hub_store_proof')?.value
    try {
      if (a.action === 'place') {
        guard(
          mode() === 'demo',
          '原测试下单入口已关闭。请刷新后提交正式合作需求。',
          'SIMULATION_DISABLED',
          410,
        )
        return reply({ id: await place(id, a) }, 201)
      }
      if (a.action === 'list' || a.action === 'pause') await editStore(id, proof, a, admission)
      else await advance({ role: 'member', id, proof }, a)
      return reply({ ok: true })
    } catch (e) {
      dbConflict(e)
    }
  })
}
export { handle as GET, handle as POST }
