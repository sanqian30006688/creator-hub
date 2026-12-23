import type { XSubscription } from '@/generated/prisma/client'
import { noticeText } from '@/domain/x-notices'
import { db } from './db'
import { scope } from './config'
import { guard } from './http'
import { externalAllowed } from './protection'
import { activate, challengeHash, readRecipient, stopRecipient, xIdHash, xStatus } from './x-notices'

// Only the dedicated process has the owner's Chat credentials. No inbox API or arbitrary message API.
export type XChannel = {
  inspect(
    recipient: { handle: string; uid?: string },
    since: Date,
  ): Promise<{ uid: string; messages: string[] }>
  send(uid: string, text: string, check: () => Promise<void>): Promise<void>
}
const stopped = (text: string) =>
  /^(?:退订|取消订阅|取消提醒|停止提醒|stop|unsubscribe)[。.!！]*$/i.test(text.trim())
async function inspect(row: XSubscription, channel: XChannel) {
  const peer = readRecipient(row)
  // Overlap checks so a STOP arriving during verification cannot fall between windows.
  const before = new Date(Date.now() - 60000)
  const since =
    row.confirmedAt && row.checkedAt && row.checkedAt > row.createdAt ? row.checkedAt : row.createdAt
  const result = await channel.inspect(peer, since)
  guard(!peer.uid || (peer.uid === result.uid && row.xIdHash === xIdHash(result.uid)))
  if (result.messages.some(stopped)) {
    await stopRecipient(row)
    return
  }
  if (!row.confirmedAt) {
    const phrase = result.messages.find((s) => challengeHash(row.id, s) === row.codeHash)
    guard(phrase, '未找到有效的订阅私信')
    await activate(row, phrase, result.uid)
  } else {
    await db().xSubscription.updateMany({
      where: { id: row.id, checkedAt: { lt: before } },
      data: { checkedAt: before },
    })
  }
  return result.uid
}

export async function deliverNext(channel: XChannel) {
  const { owner, automatic } = xStatus()
  if (!automatic) return 'disabled'
  await externalAllowed()
  const client = db()
  const where = { owner, automatic: true }
  const pending = await client.xSubscription.findFirst({
    where: { ...where, checkRequested: true, confirmedAt: null, expiresAt: { gt: new Date() } },
    orderBy: { createdAt: 'asc' },
  })
  if (pending) {
    const claimed = await client.xSubscription.updateMany({
      where: { id: pending.id, checkRequested: true, checkedAt: pending.checkedAt },
      data: { checkRequested: false, checkedAt: new Date() },
    })
    if (!claimed.count) return 'busy'
    try {
      return (await inspect(pending, channel)) ? 'verified' : 'stopped'
    } catch {
      return 'verification_failed'
    }
  }
  const notice = await client.xNotice.findFirst({
    where: { state: 'pending', subscription: { ...where, confirmedAt: { not: null } } },
    include: { subscription: true, campaign: { select: { orderNo: true } } },
    orderBy: [{ createdAt: 'asc' }, { orderVersion: 'asc' }],
  })
  if (!notice) return 'idle'
  const { id, subscription: row, createdAt } = notice
  const claimed = await client.xNotice.updateMany({
    where: { id, state: 'pending' },
    data: { state: 'sending' },
  })
  if (!claimed.count) return 'busy'
  async function check() {
    guard(xStatus().automatic && xStatus().owner === owner)
    await externalAllowed()
    const current = await client.xNotice.findFirst({
      where: { id, state: 'sending', subscription: { ...where, confirmedAt: { not: null } } },
      select: {
        subscription: {
          select: { creator: { select: { rights: true, source: true, rightsUntil: true } } },
        },
        campaign: { select: { memberId: true } },
      },
    })
    guard(current && +createdAt > Date.now() - 86400000)
    const creator = current.subscription.creator
    if (creator) guard(scope(creator, 'commercial'))
    if (!creator && current.campaign.memberId)
      guard(await client.member.count({ where: { id: current.campaign.memberId, disabledAt: null } }))
  }
  try {
    await check()
    const text = noticeText(notice.event, !!row.creatorId, notice.campaign.orderNo)
    guard(text && row.xIdHash)
    const uid = await inspect(row, channel)
    if (!uid) return 'stopped'
    await channel.send(uid, '【自动通知】' + text, check)
    await client.xNotice.updateMany({ where: { id, state: 'sending' }, data: { state: 'sent' } })
    return 'sent'
  } catch {
    // An unknown delivery outcome is never retried automatically.
    await client.xNotice.updateMany({ where: { id, state: 'sending' }, data: { state: 'review' } })
    return 'review'
  }
}
