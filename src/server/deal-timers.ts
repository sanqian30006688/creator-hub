import { queueOrder } from './mail-queue'
import type { Prisma, SmallOrder } from '@/generated/prisma/client'
import { closed, type Action, type Role } from '@/domain/deals'
import { plan } from '@/domain/notices'
import { db } from './db'

// Called while the order is locked. A failed write must also roll back the associated order action.
export async function schedule(
  tx: Prisma.TransactionClient,
  order: SmallOrder,
  action: Action,
  actor: Role,
  backfill = false,
) {
  const { id: orderId, version, updatedAt } = order
  if (version > 1) {
    const older = { orderId, version: { lt: version }, task: true }
    await tx.smallNotice.deleteMany({ where: { ...older, availableAt: { gt: updatedAt } } })
    await tx.smallNotice.updateMany({ where: { ...older, readAt: null }, data: { readAt: updatedAt } })
  }
  const notices = await tx.smallNotice.createManyAndReturn({
    data: plan(order, action, actor).map((item) => ({ ...item, orderId, version })),
    skipDuplicates: true,
  })
  if (!backfill) await queueOrder(tx, order, notices)
}

// Only open orders created before the migration can have no notifications.
// Lock and re-read to avoid recreating an obsolete task during a concurrent transition.
export async function catchUp(where: Prisma.SmallOrderWhereInput) {
  const rows = await db().smallOrder.findMany({
    where: { ...where, stage: { notIn: closed }, notices: { none: {} } },
    select: { id: true },
    orderBy: { id: 'asc' },
    take: 40,
  })
  if (!rows.length) return
  await db().$transaction(
    async (tx) => {
      for (const { id } of rows) {
        await tx.$queryRaw`SELECT id FROM "SmallOrder" WHERE id=${id} FOR UPDATE`
        const order = await tx.smallOrder.findFirst({
          where: { id, stage: { notIn: closed }, notices: { none: {} } },
          include: { events: { orderBy: { version: 'desc' }, take: 1 } },
        })
        const latest = order?.events[0]
        if (order && latest?.version === order.version) {
          await schedule(tx, order, latest.action as Action, latest.actor as Role, true)
        }
      }
    },
    { timeout: 15000 },
  )
}
