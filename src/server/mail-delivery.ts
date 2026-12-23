import { createPrivateKey, createHash, randomBytes, sign, type KeyObject } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { endpoint, mailCaps, renderMail, type Template, type Envelope } from '@/domain/mail'
import { messages, type Kind } from '@/domain/notices'
import { db } from './db'
import { mailEnabled } from './mail-queue'
import { recipient, verificationCode } from './mail-settings'
import type { Prisma } from '@/generated/prisma/client'

const day = 86400000
const clock = (now: number, n: number) => new Date(now - n * day)
type Result = 'accepted' | 'unknown' | 'limited' | 'failed' | 'bounced' | 'suppressed'
type Tx = Prisma.TransactionClient
const ref = (id: string) =>
  createHash('sha256')
    .update('notify-v1:' + id)
    .digest('hex')
function privateKey() {
  return createPrivateKey(
    readFileSync(process.env.NOTIFICATION_KEY_FILE || '/var/lib/creator-hub/notify-ed25519.pem'),
  )
}
export async function transmit(
  payload: Envelope | { id: string; time: number; ping: true },
  key: KeyObject,
  request = fetch,
) {
  const body = JSON.stringify(payload)
  const signature = sign(null, Buffer.from(body), key).toString('base64')
  const response = await request(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Signature': signature },
    body,
    signal: AbortSignal.timeout(8000),
    redirect: 'error',
    cache: 'no-store',
  })
  if (response.status !== 200) return response.status === 403 ? 'failed' : 'unknown'
  const { state } = await response.json()
  if (
    typeof state === 'string' &&
    ['ready', 'accepted', 'limited', 'failed', 'suppressed', 'bounced'].includes(state)
  )
    return state
  return 'unknown'
}
export async function mailProbe() {
  return (
    (await transmit(
      { id: randomBytes(32).toString('hex'), time: Date.now(), ping: true },
      privateKey(),
    )) === 'ready'
  )
}

async function counts(client: Tx, now: number) {
  const count = (n: number) =>
    client.mailDispatch.count({ where: { attemptedAt: { gt: clock(now, n) } } })
  const daily = await count(1)
  const monthly = await count(31)
  return { daily, monthly }
}
export async function mailHealth() {
  const now = Date.now()
  const [usage, waiting, accepted, alerts] = await Promise.all([
    counts(db(), now),
    db().mailDispatch.count({ where: { state: 'waiting', availableAt: { lte: new Date() } } }),
    db().mailDispatch.count({ where: { state: 'accepted', attemptedAt: { gt: clock(now, 1) } } }),
    db().mailDispatch.count({
      where: {
        state: { in: ['unknown', 'failed', 'bounced', 'suppressed', 'limited'] },
        OR: [
          { attemptedAt: { gt: clock(now, 1) } },
          { attemptedAt: null, availableAt: { gt: clock(now, 1) } },
        ],
      },
    }),
  ])
  return { ...usage, waiting, accepted, alerts, enabled: mailEnabled(), caps: mailCaps }
}

async function prepare(tx: Tx, key: string, now: Date) {
  const job = await tx.mailDispatch.findUnique({
    where: { key },
    include: {
      subscription: {
        include: {
          member: {
            select: {
              disabledAt: true,
              provider: true,
              store: { select: { version: true, reviewStatus: true } },
            },
          },
        },
      },
      notice: {
        include: {
          order: {
            select: {
              version: true,
              buyerId: true,
              orderNo: true,
              store: { select: { memberId: true } },
            },
          },
        },
      },
    },
  })
  if (!job || job.state !== 'waiting' || job.availableAt > now) return null
  const sub = job.subscription
  if (
    !sub ||
    sub.member.disabledAt ||
    !['x', 'google'].includes(sub.member.provider) ||
    +now - +job.availableAt >= day
  )
    return null
  let template: Template
  if (job.kind === 'verify') {
    if (sub.verifiedAt || !sub.expiresAt || +sub.expiresAt <= +now + 15000 || sub.attempts >= 5)
      return null
    template = { kind: 'verify', code: verificationCode(sub) }
  } else {
    if (!sub.verifiedAt) return null
    if (job.kind === 'order') {
      const n = job.notice
      if (
        !n ||
        n.readAt ||
        n.availableAt > now ||
        n.version !== n.order.version ||
        !Object.hasOwn(messages, n.kind)
      )
        return null
      if (n.role !== 'creator' && n.role !== 'brand') return null
      if ((n.role === 'brand' ? n.order.buyerId : n.order.store.memberId) !== sub.memberId) return null
      template = { kind: 'order', event: n.kind as Kind, role: n.role, orderNo: n.order.orderNo }
    } else {
      const store = sub.member.store
      if (
        !store ||
        job.key !== 'review:' + sub.memberId + ':' + store.version ||
        (job.kind !== 'storeApproved' && job.kind !== 'storeReturned') ||
        store.reviewStatus !== (job.kind === 'storeApproved' ? 'approved' : 'returned')
      )
        return null
      template = { kind: job.kind }
    }
  }
  const payload: Envelope = { id: ref(key), time: +now, template, to: recipient(sub) }
  renderMail(payload)
  return payload
}

async function claim() {
  return db().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(735411,118)`
    const flags = await tx.protection.findUnique({ where: { id: 'site' } })
    if (flags?.freeze || flags?.pauseBilling) return null
    const now = new Date()
    const [job] = await tx.$queryRaw<{ key: string }[]>`
    SELECT key FROM "MailDispatch" WHERE state='waiting' AND "availableAt"<=${now}
    ORDER BY (kind='verify') DESC, "availableAt", key FOR UPDATE SKIP LOCKED LIMIT 1`
    if (!job) return null
    const { key } = job
    const update = (state: string) => tx.mailDispatch.update({ where: { key }, data: { state } })
    let payload
    try {
      payload = await prepare(tx, key, now)
    } catch {
      await update('failed')
      return { key }
    }
    if (!payload) {
      await update('skipped')
      return { key }
    }
    const usage = await counts(tx, +now)
    if (usage.daily >= mailCaps.day || usage.monthly >= mailCaps.month) {
      await update('limited')
      return { key }
    }
    await tx.mailDispatch.update({ where: { key }, data: { state: 'sending', attemptedAt: now } })
    return { key, payload }
  })
}

// Commit the reservation before any external request. A crash or timeout leaves an uncertain
// receipt. Neither this worker nor a restored snapshot may resubmit it as a new message.
export async function deliverMail(deliver?: (payload: Envelope) => Promise<Result>) {
  if (!mailEnabled()) return
  const now = Date.now()
  await db().mailDispatch.updateMany({
    where: { state: 'sending', attemptedAt: { lt: new Date(now - 300000) } },
    data: { state: 'unknown' },
  })
  await db().mailSubscription.deleteMany({
    where: { verifiedAt: null, expiresAt: { lt: new Date(now - 600000) } },
  })
  await db().mailDispatch.deleteMany({
    where: { createdAt: { lt: clock(now, 62) }, state: { notIn: ['waiting', 'sending'] } },
  })
  const signing = deliver ? null : privateKey()
  for (let i = 0; i < 10; i++) {
    const claimed = await claim()
    if (!claimed) break
    const { key, payload } = claimed
    if (!payload) continue
    let state: string = 'unknown'
    try {
      state = deliver ? await deliver(payload) : await transmit(payload, signing!)
      if (state === 'ready') state = 'unknown'
    } catch {
      state = 'unknown'
    }
    await db().mailDispatch.updateMany({ where: { key, state: 'sending' }, data: { state } })
    if (state === 'unknown' || state === 'failed') break
  }
}
