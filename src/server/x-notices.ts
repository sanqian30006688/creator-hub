import { randomBytes, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Prisma, XSubscription } from '@/generated/prisma/client'
import { normalizeHandle, noticeText, subscriptionText, xHandle } from '@/domain/x-notices'
import { db } from './db'
import { appEntry } from './entry'
import { digest, guard } from './http'
import { mode, scope } from './config'
import { seal, unseal } from './identity'

type Tx = Prisma.TransactionClient
export function xStatus() {
  const handle = process.env.X_NOTIFY_HANDLE?.trim() || ''
  const owner = mode() !== 'x_review' && xHandle.test(handle) ? normalizeHandle(handle) : ''
  const automatic =
    !!owner &&
    mode() === 'direct' &&
    process.env.ENABLE_X_CHAT === 'true' &&
    !!process.env.X_CHAT_APPROVAL_REFERENCE?.trim() &&
    Number.isSafeInteger(Number(process.env.X_CHAT_DAILY_CAP_MICROS)) &&
    Number(process.env.X_CHAT_DAILY_CAP_MICROS) > 0
  return { owner, automatic, demo: mode() === 'demo' }
}
const handleInput = z.string().trim().regex(xHandle, '请填写正确的 X 用户名').transform(normalizeHandle)
const id = z.uuid()
export const orderChange = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status') }),
  z.strictObject({ action: z.literal('start'), handle: handleInput }),
  z.strictObject({ action: z.literal('stop'), id }),
])
export const adminChange = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('invite'),
    creatorId: z.string().min(1).max(64),
    handle: handleInput,
  }),
  z.strictObject({
    action: z.literal('confirm'),
    id,
    handle: handleInput,
    phrase: z.string().trim().max(160),
  }),
  z.strictObject({ action: z.literal('stop'), id }),
  z.strictObject({ action: z.literal('stopAll'), id }),
  z.strictObject({ action: z.literal('sent'), id }),
  z.strictObject({ action: z.literal('dismiss'), id }),
])
export const challengeHash = (subId: string, phrase: string) => digest(['x-chat:consent', subId, phrase])
export const xIdHash = (uid: string) => digest(['x-chat:uid', uid])
export function readRecipient(row: XSubscription): { handle: string; uid?: string } {
  return JSON.parse(unseal(row.recipient, 'x-chat:' + row.id))
}
function binding(row: XSubscription) {
  return {
    id: row.id,
    handle: readRecipient(row).handle,
    active: !!row.confirmedAt,
    automatic: row.automatic,
    expires: row.expiresAt.toISOString(),
    checking: row.checkRequested,
  }
}
function current(row: XSubscription) {
  return row.owner === xStatus().owner && (!!row.confirmedAt || row.expiresAt > new Date())
}
async function begin(tx: Tx, target: { campaignId: string } | { creatorId: string }, handle: string) {
  const { owner, automatic } = xStatus()
  guard(owner && owner !== handle, '请使用与通知账号不同的个人 X 账号')
  const existing = await tx.xSubscription.findUnique({ where: target })
  guard(!existing?.confirmedAt || !current(existing), '已订阅，换绑前请先退订')
  if (existing) await tx.xSubscription.delete({ where: { id: existing.id } })
  const id = randomUUID()
  const code = randomBytes(12).toString('hex').toUpperCase()
  const phrase = subscriptionText('creatorId' in target, code, automatic)
  const row = await tx.xSubscription.create({
    data: {
      id,
      ...target,
      owner,
      automatic,
      codeHash: challengeHash(id, phrase),
      expiresAt: new Date(Date.now() + 24 * 3600000),
      recipientHash: digest(['x-chat:handle', handle]),
      recipient: seal(JSON.stringify({ handle }), 'x-chat:' + id),
    },
  })
  // The fragment stays out of HTTP access logs. Only offer remotely usable links.
  const inviteUrl =
    'creatorId' in target && appEntry()?.secure
      ? process.env.APP_ORIGIN + '/x-invite#' + id + '.' + code
      : undefined
  return { binding: binding(row), phrase, inviteUrl }
}
export async function creatorInvitation(id: string, code: string) {
  const row = await db().xSubscription.findUnique({
    where: { id },
    include: {
      creator: { select: { source: true, rightsUntil: true, rights: true } },
    },
  })
  const phrase = subscriptionText(true, code, !!row?.automatic)
  guard(
    mode() === 'direct' &&
      row?.creator &&
      scope(row.creator, 'commercial') &&
      current(row) &&
      !row.confirmedAt &&
      row.codeHash === challengeHash(id, phrase),
    '邀请不可用',
    'NOT_FOUND',
    404,
  )
  return { owner: row.owner, automatic: row.automatic, phrase }
}
export async function activate(row: XSubscription, phrase: string, uid?: string) {
  guard(
    row.automatic === !!uid &&
      current(row) &&
      !row.confirmedAt &&
      row.codeHash === challengeHash(row.id, phrase),
    '订阅口令错误、已过期或已使用',
  )
  const now = new Date()
  const result = await db().xSubscription.updateMany({
    where: { id: row.id, codeHash: row.codeHash, expiresAt: { gt: now }, confirmedAt: null },
    data: {
      confirmedAt: now,
      checkedAt: row.checkedAt ?? row.createdAt,
      checkRequested: false,
      codeHash: null,
      ...(uid && {
        xIdHash: xIdHash(uid),
        recipient: seal(JSON.stringify({ ...readRecipient(row), uid }), 'x-chat:' + row.id),
      }),
    },
  })
  guard(result.count, '订阅已变更，请刷新')
}
export async function orderSubscription(
  cookie: string | null,
  memberId: string | null,
  orderNo: string,
  change: z.infer<typeof orderChange>,
) {
  const status = xStatus()
  guard(mode() !== 'x_review' && cookie, '请先恢复订单访问权限', 'AUTH_REQUIRED', 403)
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CampaignOrder" WHERE "orderNo"=${orderNo} FOR UPDATE`
    const order = await tx.campaignOrder.findFirst({
      where: {
        orderNo,
        memberId,
        access: { grants: { some: { sessionHash: digest(cookie), expiresAt: { gt: new Date() } } } },
      },
      select: { id: true, status: true, xSubscription: true },
    })
    guard(order, '请先恢复订单访问权限', 'AUTH_REQUIRED', 403)
    const row = order.xSubscription
    if (change.action === 'start') {
      guard(order.status !== 'CANCELLED', '已关闭订单不能订阅')
      return { ...status, ...(await begin(tx, { campaignId: order.id }, change.handle)) }
    }
    if (change.action === 'status')
      return { ...status, binding: row && current(row) ? binding(row) : null }
    guard(row?.id === change.id, '订阅已变更，请刷新')
    await tx.xSubscription.delete({ where: { id: row.id } })
    return { ...status, binding: null }
  })
}
export async function stopRecipient(row: XSubscription) {
  await db().xSubscription.deleteMany({
    where: {
      OR: [{ recipientHash: row.recipientHash }, ...(row.xIdHash ? [{ xIdHash: row.xIdHash }] : [])],
    },
  })
}
export async function administer(change: z.infer<typeof adminChange>) {
  guard(mode() !== 'x_review', '核验环境不开放通知', 'SOURCE_NOT_ALLOWED', 403)
  if (change.action === 'invite')
    return db().$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Creator" WHERE id=${change.creatorId} FOR UPDATE`
      const c = await tx.creator.findUnique({ where: { id: change.creatorId } })
      guard(c?.name && (mode() === 'demo' || scope(c, 'commercial')), '创作者授权不可用')
      return begin(tx, { creatorId: c.id }, change.handle)
    })
  if (change.action === 'sent' || change.action === 'dismiss') {
    const result = await db().xNotice.updateMany({
      where: {
        id: change.id,
        state: { in: ['pending', 'review'] },
        subscription: {
          owner: xStatus().owner,
          ...(change.action === 'sent' ? { automatic: false } : {}),
        },
      },
      data: { state: change.action },
    })
    guard(result.count, '通知已变更，请刷新')
    return { ok: true }
  }
  const row = await db().xSubscription.findUnique({ where: { id: change.id } })
  guard(row, '订阅已失效')
  if (change.action === 'confirm') {
    guard(
      current(row) &&
        !row.confirmedAt &&
        readRecipient(row).handle === change.handle &&
        row.codeHash === challengeHash(row.id, change.phrase),
      '发送人或口令不匹配，或口令已失效',
    )
    if (row.automatic) {
      guard(
        xStatus().automatic &&
          !row.checkRequested &&
          (!row.checkedAt || +row.checkedAt < Date.now() - 60000),
        '请检查开关或稍后重试',
      )
      await db().xSubscription.update({
        where: { id: row.id, confirmedAt: null },
        data: { checkRequested: true },
      })
    } else await activate(row, change.phrase)
  }
  if (change.action === 'stop') await db().xSubscription.delete({ where: { id: row.id } })
  if (change.action === 'stopAll') await stopRecipient(row)
  return { ok: true }
}

export async function xOverview() {
  guard(mode() !== 'x_review', '核验环境不开放通知', 'SOURCE_NOT_ALLOWED', 403)
  const status = xStatus()
  const rows = await db().xSubscription.findMany({
    where: {
      owner: status.owner,
      OR: [{ confirmedAt: { not: null } }, { expiresAt: { gt: new Date() } }],
    },
    orderBy: { createdAt: 'desc' },
    include: {
      creator: { select: { publicId: true } },
      campaign: { select: { orderNo: true } },
      notices: {
        where: { state: { in: ['pending', 'review', 'sending'] } },
        include: { campaign: { select: { orderNo: true } } },
        orderBy: { createdAt: 'asc' },
      },
    },
  })
  const labels = rows.map((row) => ({
    ...binding(row),
    label: row.creator ? '创作者 ' + row.creator.publicId : '品牌方 ' + row.campaign!.orderNo,
  }))
  return {
    ...status,
    bindings: labels,
    notices: rows.flatMap((row, i) =>
      row.notices.map((n) => ({
        id: n.id,
        label: labels[i].label,
        handle: labels[i].handle,
        automatic: row.automatic,
        state: n.state,
        time: n.createdAt.toISOString(),
        text:
          (row.automatic ? '【自动通知】' : '') +
          noticeText(n.event, !!row.creatorId, n.campaign.orderNo),
      })),
    ),
  }
}

// Order changes and their reminders commit together. Never enqueue a contact field from checkout.
export async function queueChanges(
  tx: Tx,
  campaignId: string,
  orderVersion: number,
  event: string,
  itemId?: string,
) {
  const { owner } = xStatus()
  if (!owner) return
  const targets: Prisma.XSubscriptionWhereInput[] = []
  if (noticeText(event, false, '')) targets.push({ campaignId })
  if (noticeText(event, true, ''))
    targets.push({
      creator: {
        items: {
          some: {
            campaignId,
            ...(itemId
              ? { id: itemId, deliveryStatus: { not: 'DROPPED' } }
              : { deliveryStatus: { in: ['CONFIRMED', 'PUBLISHED', 'VERIFIED'] } }),
          },
        },
      },
    })
  if (!targets.length) return
  const rows = await tx.xSubscription.findMany({
    where: { owner, confirmedAt: { not: null }, OR: targets },
    select: { id: true, creator: { select: { rights: true, rightsUntil: true, source: true } } },
  })
  const eligible = rows.filter((r) => !r.creator || mode() === 'demo' || scope(r.creator, 'commercial'))
  if (!eligible.length) return
  // A withdrawal can race with insertion. Re-select live subscriptions while writing.
  const ids = eligible.map((r) => r.id)
  const live = await tx.$queryRaw<
    { id: string }[]
  >`SELECT id FROM "XSubscription" WHERE id=ANY(${ids}::text[]) ORDER BY id FOR KEY SHARE`
  await tx.xNotice.createMany({
    data: live.map((r) => ({ subscriptionId: r.id, campaignId, orderVersion, event })),
    skipDuplicates: true,
  })
}
