import type { Prisma, SmallNotice, SmallOrder } from '@/generated/prisma/client'
import { mode } from './config'

import { brand } from '@/domain/brand'
export function mailEnabled() {
  return (
    mode() === 'direct' &&
    process.env.ENABLE_HTTPS_BETA === 'true' &&
    process.env.APP_ORIGIN === brand.origin &&
    process.env.ENABLE_NOTIFICATION_MAIL === 'true'
  )
}

type Tx = Prisma.TransactionClient
// Hold the link until the new jobs have been inserted. Unsubscribing can only detach them.
async function binding(tx: Tx, memberId: string) {
  const [row] = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "MailSubscription"
    WHERE "memberId"=${memberId} AND "verifiedAt" IS NOT NULL FOR KEY SHARE`
  return row?.id
}

export async function queueReview(tx: Tx, memberId: string, approve: boolean, version: number) {
  if (!mailEnabled()) return
  const subscriptionId = await binding(tx, memberId)
  if (subscriptionId)
    await tx.mailDispatch.create({
      data: {
        key: 'review:' + memberId + ':' + version,
        subscriptionId,
        kind: approve ? 'storeApproved' : 'storeReturned',
        availableAt: new Date(),
      },
    })
}

export async function queueOrder(tx: Tx, order: SmallOrder, notices: SmallNotice[]) {
  if (!mailEnabled()) return
  for (const role of ['brand', 'creator']) {
    const selected = notices.filter((n) => n.role === role)
    if (!selected.length) continue
    const memberId =
      role === 'brand'
        ? order.buyerId
        : (
            await tx.creatorStore.findUniqueOrThrow({
              where: { id: order.storeId },
              select: { memberId: true },
            })
          ).memberId
    const subscriptionId = await binding(tx, memberId)
    if (!subscriptionId) continue
    await tx.mailDispatch.createMany({
      data: selected.map((n) => ({
        key: 'notice:' + n.id,
        kind: 'order',
        subscriptionId,
        noticeId: n.id,
        availableAt: n.availableAt,
      })),
      skipDuplicates: true,
    })
  }
}
