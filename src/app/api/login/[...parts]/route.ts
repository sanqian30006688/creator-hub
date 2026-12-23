import { requestSource } from '@/server/request-limits'
import { NextRequest } from 'next/server'
import { z } from 'zod'
import { begin, confirm, logout, inviteHash, sessionInfo } from '@/server/identity'
import { body, endpoint, guard, rate, reply, Problem } from '@/server/http'
import { mode } from '@/server/config'
import { start, callback, social } from '@/server/oauth'
import { controls, visitor } from '@/server/protection'
import { db } from '@/server/db'
import {
  appealMessage,
  appealTargets,
  eraseMessage,
  eraseScopes,
  type AppealTarget,
  type EraseScope,
} from '@/domain/creator-rights'
const keys = <T extends object>(o: T) => Object.keys(o) as [keyof T & string, ...(keyof T & string)[]]
const rightsRequest = z.discriminatedUnion('category', [
  z.strictObject({
    category: z.literal('ERASE'),
    scope: z.enum(keys(eraseScopes)),
    note: z.string().trim().max(600).default(''),
    confirm: z.literal(true, '请勾选确认删除后不可恢复'),
  }),
  z.strictObject({
    category: z.literal('APPEAL'),
    target: z.enum(keys(appealTargets)),
    reason: z.string().trim().min(10, '请写明异议理由，至少 10 个字').max(1200),
  }),
])
const invite = z
  .string()
  .trim()
  .regex(/^[A-Za-z0-9_-]{43}$/, '请核对注册邀请码')
async function handle(req: NextRequest, { params }: { params: Promise<{ parts: string[] }> }) {
  return endpoint(req, async () => {
    guard(mode() !== 'x_review', '核验环境未开放', 'NOT_FOUND', 404)
    const parts = (await params).parts,
      path = parts.join('/')
    const get = req.method === 'GET'
    if (!get && path === 'logout') return logout(req)
    if (get && path === 'session') return reply(await sessionInfo(req))
    guard(!(await controls()).freeze, '公测入口已暂停', 'PAUSED', 403)
    if (path === 'feedback' && !get) {
      const m = await visitor(req, 'feedback')
      const data = await body(
        req,
        z.strictObject({
          category: z.enum(['BUG', 'IDEA', 'DATA']),
          message: z.string().trim().min(4).max(1200),
        }),
      )
      await db().feedback.create({ data: { ...data, memberId: m!.id } })
      return reply({ ok: true }, 201)
    }
    // Creator data rights (SPEC 4.5): erasure requests and score appeals.
    if (path === 'rights' && !get) {
      const m = await visitor(req, 'feedback')
      const r = await body(req, rightsRequest)
      const message =
        r.category === 'ERASE'
          ? eraseMessage(r.scope as EraseScope, r.note)
          : appealMessage(r.target as AppealTarget, r.reason)
      await db().$transaction(async (tx) => {
        const open = await tx.feedback.count({
          where: { memberId: m!.id, category: r.category, state: { not: 'CLOSED' } },
        })
        guard(!open, '已有一条同类申请正在处理，请等待运营回复', 'RIGHTS_PENDING', 409)
        const row = await tx.feedback.create({
          data: { category: r.category, message, memberId: m!.id },
        })
        await tx.auditEvent.create({
          data: {
            entityType: 'creator-rights',
            entityId: row.id,
            actor: 'member',
            action: r.category === 'ERASE' ? 'erase.requested' : 'appeal.requested',
            details: r.category === 'ERASE' ? { scope: r.scope } : { target: r.target },
          },
        })
      })
      return reply({ ok: true }, 201)
    }
    const source = requestSource(req.headers)
    if (source) {
      await rate('auth:network:' + source, 24, 5)
      if (path === 'start') await rate('auth:start:' + source, 8, 5)
    }
    await rate('auth:site', 80, 5)
    if (get && parts.length === 2 && parts[0] === 'callback')
      return callback(req, social.parse(parts[1]))
    if (!get && path === 'confirm')
      return confirm(req, (await body(req, z.strictObject({ code: z.string().trim().max(24) }))).code)
    if (!get && path === 'local' && mode() === 'demo') {
      const { token } = await body(req, z.strictObject({ token: invite }))
      return begin(req, 'local', token, inviteHash(token))
    }
    if (!get && path === 'start') {
      const data = await body(req, z.strictObject({ provider: social, invite: invite.optional() }))
      return start(req, data.provider, data.invite)
    }
    throw new Problem(404, 'NOT_FOUND', '登录操作不存在')
  })
}
export { handle as GET, handle as POST }
