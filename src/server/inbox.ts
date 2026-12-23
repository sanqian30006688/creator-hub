import type { NextRequest } from 'next/server'
import { z } from 'zod'
import type { Prisma } from '@/generated/prisma/client'
import type { Inbox, Kind, Audience } from '@/domain/notices'
import { auth, body, digest, endpoint, guard, rate, reply } from './http'
import { db } from './db'
import { access } from './protection'
import { betaCookie } from './identity'
import { maintainDeals } from './deal-orders'
import { mode } from './config'

type Reader = { role: 'operator' } | { role: 'member'; id: string }
const request = z.union([
  z.strictObject({ id: z.string().min(1).max(80) }),
  z.strictObject({ through: z.iso.datetime() }),
])
const query = z.object({
  view: z.enum(['all', 'unread', 'count']).default('all'),
  page: z.coerce.number().int().min(1).max(10000).default(1),
})
const size = 12
function scope(reader: Reader): Prisma.SmallNoticeWhereInput {
  if (reader.role === 'operator') return { role: 'operator' }
  return {
    OR: [
      { role: 'brand', order: { buyerId: reader.id } },
      { role: 'creator', order: { store: { memberId: reader.id } } },
    ],
  }
}

export async function inbox(
  reader: Reader,
  csrf: string,
  { view, page }: z.infer<typeof query>,
): Promise<Inbox> {
  await maintainDeals(reader.role === 'member' ? reader.id : undefined)
  const now = new Date()
  const where = { ...scope(reader), availableAt: { lte: now } }
  const unread = await db().smallNotice.count({ where: { ...where, readAt: null } })
  const rows =
    view === 'count'
      ? []
      : await db().smallNotice.findMany({
          where: { ...where, ...(view === 'unread' ? { readAt: null } : {}) },
          select: {
            id: true,
            role: true,
            kind: true,
            task: true,
            version: true,
            availableAt: true,
            readAt: true,
            order: { select: { orderNo: true, version: true } },
          },
          orderBy: [{ availableAt: 'desc' }, { id: 'desc' }],
          skip: (page - 1) * size,
          take: size + 1,
        })
  return {
    unread,
    csrf,
    through: now.toISOString(),
    more: rows.length > size,
    items: rows.slice(0, size).map((n) => ({
      id: n.id,
      role: n.role as Audience,
      kind: n.kind as Kind,
      read: !!n.readAt,
      at: n.availableAt.toISOString(),
      orderNo: n.order.orderNo,
      task: n.task,
      current: n.version === n.order.version,
    })),
  }
}
async function mark(reader: Reader, value: z.infer<typeof request>) {
  const now = new Date()
  const single = 'id' in value
  const through = single ? now : new Date(Math.min(+now, Date.parse(value.through)))
  const where: Prisma.SmallNoticeWhereInput = {
    ...scope(reader),
    availableAt: { lte: through },
    ...(single ? { id: value.id } : {}),
  }
  const { count } = await db().smallNotice.updateMany({
    where: { ...where, readAt: null },
    data: { readAt: now },
  })
  if (single && !count) guard(await db().smallNotice.count({ where }), '未找到通知', 'NOT_FOUND', 404)
  return { updated: count }
}
export function handleInbox(req: NextRequest, operator: boolean) {
  return endpoint(req, async () => {
    let reader: Reader, csrf: string
    if (operator) {
      const result = await auth(req)
      guard(mode() !== 'x_review', '核验环境未开放', 'NOT_FOUND', 404)
      reader = { role: 'operator' }
      csrf = result.csrf
    } else {
      const raw = req.cookies.get(betaCookie())?.value
      const { viewer, blocked } = await access(raw)
      guard(!blocked, '公测已暂停', 'PAUSED', 403)
      guard(viewer, '请先完成公测登录', 'AUTH_REQUIRED', 401)
      reader = { role: 'member', id: viewer.id }
      csrf = digest(['deals', raw])
    }
    const target = reader.role === 'operator' ? 'operator' : reader.id
    await rate('inbox:' + target + ':' + req.method, 60, 1)
    if (req.method === 'GET')
      return reply(await inbox(reader, csrf, query.parse(Object.fromEntries(req.nextUrl.searchParams))))
    guard(req.headers.get('x-csrf') === csrf, '请刷新后重试', 'CSRF', 403)
    return reply(await mark(reader, await body(req, request)))
  })
}
