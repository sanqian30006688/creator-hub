import { randomUUID, timingSafeEqual } from 'node:crypto'
import type { NextRequest } from 'next/server'
import { z } from 'zod'
import type { MailSubscription } from '@/generated/prisma/client'
import { db } from './db'
import { betaCookie, seal, unseal } from './identity'
import { guard, body, reply, rate, digest, endpoint } from './http'
import { access, externalAllowed } from './protection'
import { requestSource } from './request-limits'
import { mailCaps } from '@/domain/mail'
import { mailEnabled } from './mail-queue'

const changes = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('request'),
    address: z.string().trim().max(254).pipe(z.email()),
    consent: z.literal(true),
  }),
  z.strictObject({ action: z.literal('verify'), code: z.string().regex(/^\d{6}$/) }),
  z.strictObject({ action: z.literal('remove') }),
])
type Change = z.infer<typeof changes>
const context = (memberId: string, id: string) => 'notification-mail:' + memberId + ':' + id
export function recipient(row: MailSubscription) {
  return z.email().parse(unseal(row.cipher, context(row.memberId, row.id)))
}
// This code cannot authenticate a login. It is unique to this member and verification attempt.
export function verificationCode(row: MailSubscription) {
  const hex = digest(['email-verification-v1', row.memberId, row.id, row.cipher])
  return String(parseInt(hex.slice(0, 12), 16) % 1000000).padStart(6, '0')
}
function mask(address: string) {
  const [local, domain] = address.split('@')
  return local.slice(0, 1) + '•••@' + domain
}
async function preferences(memberId: string, csrf: string) {
  const row = await db().mailSubscription.findUnique({ where: { memberId } })
  const enabled = mailEnabled()
  const expired = row?.expiresAt && (+row.expiresAt <= Date.now() || row.attempts >= 5)
  const status = !row ? 'off' : row.verifiedAt ? 'on' : expired ? 'expired' : 'pending'
  return {
    csrf,
    enabled,
    status,
    address: row ? mask(recipient(row)) : null,
    expiresAt: row?.expiresAt?.toISOString() ?? null,
  }
}
export type MailSettings = Awaited<ReturnType<typeof preferences>>

async function change(memberId: string, input: Change, network: string) {
  if (input.action === 'request') {
    const lower = input.address.toLowerCase()
    // Count common Gmail aliases together without changing the delivery address.
    const target = /@(gmail|googlemail)\.com$/.test(lower)
      ? lower.split('@')[0].split('+')[0].replaceAll('.', '') + '@gmail.com'
      : lower
    const [day, month] = await Promise.all(
      [1, 31].map((n) =>
        db().mailDispatch.count({ where: { attemptedAt: { gt: new Date(Date.now() - 86400000 * n) } } }),
      ),
    )
    guard(day < mailCaps.day && month < mailCaps.month, '邮件额度已用完，请稍后再试', 'MAIL_LIMIT', 429)
    await rate('mail:minute:' + memberId, 1, 1)
    await rate('mail:source:' + network, 8, 60)
    await rate('mail:start:' + memberId, 3, 60)
    // Do not give readers of the rate table an address directory.
    await rate('mail:recipient:' + digest(['mail', target]), 3, 60)
  }
  const valid = await db().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${memberId}, 41))`
    const where = { memberId }
    const row = await tx.mailSubscription.findUnique({ where })
    if (input.action === 'request') {
      guard(!row?.verifiedAt, '请先关闭当前订阅再更换邮箱')
      guard(
        !row || Date.now() - +row.createdAt >= 60000,
        '请至少间隔一分钟再申请验证码',
        'RATE_LIMITED',
        429,
      )
      if (row) await tx.mailSubscription.delete({ where })
      const id = randomUUID()
      const now = new Date()
      await tx.mailSubscription.create({
        data: {
          id,
          memberId,
          cipher: seal(input.address, context(memberId, id)),
          expiresAt: new Date(+now + 600000),
          dispatches: { create: { key: 'verify:' + id, kind: 'verify', availableAt: now } },
        },
      })
    } else if (input.action === 'verify') {
      guard(
        row && !row.verifiedAt && row.expiresAt && +row.expiresAt > Date.now() && row.attempts < 5,
        '验证码已失效，请重新申请',
        'EXPIRED',
        400,
      )
      if (!timingSafeEqual(Buffer.from(input.code), Buffer.from(verificationCode(row)))) {
        await tx.mailSubscription.update({ where, data: { attempts: { increment: 1 } } })
        return false
      }
      await tx.mailSubscription.update({ where, data: { verifiedAt: new Date(), expiresAt: null } })
    } else {
      if (!row) return true
      await tx.mailSubscription.delete({ where })
    }
    await tx.auditEvent.create({
      data: {
        entityType: 'mail',
        entityId: memberId,
        actor: 'member',
        action: input.action,
        details: { policy: 'transactional-v1' },
      },
    })
    return true
  })
  guard(valid, '验证码有误，连续输错五次后需要重新申请', 'INVALID_CODE', 400)
}

export function handleMail(req: NextRequest) {
  return endpoint(req, async () => {
    const raw = req.cookies.get(betaCookie())?.value
    const { viewer, blocked } = await access(raw)
    guard(viewer && raw, '请先登录并完成二次验证', 'AUTH_REQUIRED', 401)
    const csrf = digest(['notification-mail', raw])
    await rate('mail:settings:' + viewer.id, 20, 5)
    if (req.method === 'POST') {
      guard(req.headers.get('x-csrf') === csrf, '请刷新后重试', 'CSRF', 403)
      const input = await body(req, changes)
      if (input.action !== 'remove') {
        guard(!blocked && mailEnabled(), '邮件暂未启用', 'EMAIL_DISABLED', 503)
        await externalAllowed()
      }
      await change(viewer.id, input, requestSource(req.headers) ?? 'local')
    }
    return reply(await preferences(viewer.id, csrf))
  })
}
