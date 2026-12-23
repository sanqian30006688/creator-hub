import { requestSource } from './request-limits'
import { brand } from '@/domain/brand'
import { secureCookie } from '@/server/entry'
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto'
import { verify } from '@node-rs/argon2'
import { Secret, TOTP } from 'otpauth'
import QRCode from 'qrcode'
import { NextRequest, NextResponse } from 'next/server'
import { acceptingPayments } from './stripe/client'
import { z } from 'zod'
import { db } from './db'
import { adminCookie, body, digest, guard, Problem, random, rate, reply } from './http'
import { admissionEnabled, mode } from './config'
import { providers } from './oauth'

export const betaCookie = () => 'hub_member_' + mode()
const flowCookie = (admin: boolean) => 'hub_' + (admin ? 'ops' : 'member') + '_challenge_' + mode()
const expiry = () => new Date(Date.now() + 300_000)
const cookieOptions = (req: NextRequest, maxAge: number, path = '/') => ({
  httpOnly: true,
  secure: secureCookie(req),
  sameSite: 'strict' as const,
  path,
  maxAge,
})
function secretKey() {
  const key = process.env.DATA_ENCRYPTION_KEY
  guard(key && key.length >= 32, '未配置登录加密密钥', 'NOT_CONFIGURED', 503)
  return createHash('sha256')
    .update('hub-login-v1:' + mode() + ':' + key)
    .digest()
}
export function seal(plain: string, context: string) {
  const iv = randomBytes(12),
    enc = createCipheriv('aes-256-gcm', secretKey(), iv)
  enc.setAAD(Buffer.from(context))
  const cipher = Buffer.concat([enc.update(plain, 'utf8'), enc.final()])
  return Buffer.concat([iv, enc.getAuthTag(), cipher]).toString('base64url')
}
export function unseal(record: string, context: string) {
  const b = Buffer.from(record, 'base64url'),
    dec = createDecipheriv('aes-256-gcm', secretKey(), b.subarray(0, 12))
  dec.setAAD(Buffer.from(context))
  dec.setAuthTag(b.subarray(12, 28))
  return Buffer.concat([dec.update(b.subarray(28)), dec.final()]).toString()
}
function otp(seed: string, provider: string) {
  return new TOTP({
    issuer: brand.name,
    label: mode() + ' / ' + provider,
    secret: Secret.fromBase32(seed),
    digits: 6,
    period: 30,
    algorithm: 'SHA1',
  })
}
export async function memberFrom(token?: string) {
  if (!token || !/^[\w-]{43}$/.test(token)) return null
  const row = await db().betaSession.findFirst({
    where: {
      tokenHash: digest(token),
      expiresAt: { gt: new Date() },
      member: { disabledAt: null, provider: { not: 'admin' } },
    },
    select: { xHandle: true, member: { select: { id: true, provider: true, label: true } } },
  })
  return row ? { ...row.member, xHandle: row.member.provider === 'x' ? row.xHandle : null } : null
}
export function setFlow(
  req: NextRequest,
  res: NextResponse,
  raw: string,
  admin = false,
  redirect = false,
) {
  res.cookies.set(flowCookie(admin), raw, {
    ...cookieOptions(req, raw ? 300 : 0, admin ? '/api/admin/' : '/api/login/'),
    sameSite: redirect ? 'lax' : 'strict',
  })
  return res
}
export const flowKey = (req: NextRequest, admin = false) =>
  digest(req.cookies.get(flowCookie(admin))?.value ?? '')
export const inviteHash = (token: string) => digest(['beta-invite', token])

function openRegistration(settings: { inviteOnly: boolean; freeze: boolean } | null) {
  return mode() === 'direct' && !settings?.inviteOnly && !settings?.freeze
}
const socialMember = (provider: string) => provider === 'google' || provider === 'x'

export async function begin(
  req: NextRequest,
  provider: string,
  subject: string,
  invite: string | null,
  redirect = false,
  xHandle?: string,
) {
  const admin = provider === 'admin'
  const identityHash = digest(['identity', provider, subject])
  const member = await db().member.findUnique({ where: { identityHash } })
  guard(!member?.disabledAt, '此账号已暂停', 'DISABLED', 403)
  if (
    !member &&
    !admin &&
    (invite !== null ||
      !socialMember(provider) ||
      !openRegistration(await db().protection.findUnique({ where: { id: 'site' } })))
  ) {
    guard(
      invite &&
        (await db().betaInvite.count({
          where: { tokenHash: invite, expiresAt: { gt: new Date() }, claimedAt: null, revokedAt: null },
        })),
      '首次登录需有效的注册邀请',
      'INVITE_REQUIRED',
      403,
    )
  }
  const raw = random()
  const seed = member ? null : new Secret({ size: 20 }).base32
  await db().loginFlow.create({
    data: {
      tokenHash: digest(raw),
      provider,
      identityHash,
      inviteHash: member ? null : invite,
      xHandle: provider === 'x' && xHandle && /^[a-z0-9_]{1,15}$/.test(xHandle) ? xHandle : null,
      expiresAt: expiry(),
      sealed: seed ? seal(seed, identityHash) : null,
    },
  })
  const res = redirect
    ? NextResponse.redirect(new URL('/beta', process.env.APP_ORIGIN), 303)
    : reply(await describe(seed, provider))
  return setFlow(req, res, raw, admin)
}
async function describe(seed: string | null, provider: string) {
  return {
    provider,
    seed,
    qr: seed ? await QRCode.toDataURL(otp(seed, provider).toString(), { width: 228, margin: 3 }) : null,
  }
}
export async function sessionInfo(req: NextRequest) {
  const member = await memberFrom(req.cookies.get(betaCookie())?.value)
  const f = req.cookies.has(flowCookie(false))
    ? await db().loginFlow.findFirst({
        where: {
          tokenHash: flowKey(req),
          expiresAt: { gt: new Date() },
          provider: { not: 'admin' },
          identityHash: { not: null },
        },
      })
    : null
  const feedback = member
    ? await db().feedback.findMany({
        where: { memberId: member.id },
        orderBy: { createdAt: 'desc' },
        take: 25,
        select: {
          id: true,
          category: true,
          state: true,
          message: true,
          response: true,
          createdAt: true,
        },
      })
    : []
  return {
    member,
    providers: providers(),
    creatorAdmission: admissionEnabled(),
    managedPayments: acceptingPayments(),
    openRegistration: openRegistration(await db().protection.findUnique({ where: { id: 'site' } })),
    feedback,
    local: mode() === 'demo',
    pending: f ? await describe(f.sealed ? unseal(f.sealed, f.identityHash!) : null, f.provider) : null,
  }
}

const factor = z
  .string()
  .trim()
  .regex(/^(?:[0-9]{6}|[a-f0-9]{24})$/, '请输入六位动态码或备用码')
export async function confirm(req: NextRequest, code: string, admin = false) {
  factor.parse(code)
  const tokenHash = flowKey(req, admin)
  const f = await db().loginFlow.findFirst({ where: { tokenHash, expiresAt: { gt: new Date() } } })
  guard(f?.identityHash && (f.provider === 'admin') === admin, '登录已过期，请重新登录', 'EXPIRED', 401)
  const identityHash = f.identityHash
  await rate('mfa:' + identityHash, 8, 10)
  const user = await db().member.findUnique({ where: { identityHash } })
  guard(!user?.disabledAt && !!user === !f.sealed, '绑定状态变化，请重新登录', 'EXPIRED', 401)
  const cipher = user?.seedCipher ?? f.sealed!
  const authenticator = otp(unseal(cipher, identityHash), f.provider)
  const time = Date.now()
  const delta = authenticator.validate({ token: code, window: 1, timestamp: time })
  const step = Math.floor(time / 30000) + (delta ?? 0)
  const key = digest(['backup', identityHash, code])
  const recovery = code.length === 24 && !!user?.backups.includes(key)
  guard(
    recovery || (delta !== null && step > (user?.lastStep ?? 0)),
    '动态码无效或已使用，请等下一组',
    'MFA_FAILED',
    401,
  )
  const backups = user ? [] : Array.from({ length: 8 }, () => randomBytes(12).toString('hex'))
  const raw = random()
  const expiresAt = new Date(time + 8 * 3600000)
  await db().$transaction(async (tx) => {
    const claimed = await tx.loginFlow.deleteMany({
      where: { tokenHash, expiresAt: { gt: new Date() } },
    })
    guard(claimed.count, '验证已失效，请重新登录')
    let memberId = user?.id
    if (user) {
      const changed = await tx.member.updateMany({
        where: {
          id: user.id,
          disabledAt: null,
          ...(recovery
            ? { backups: { equals: user.backups }, lastStep: user.lastStep }
            : { lastStep: { lt: step } }),
        },
        data: recovery
          ? { backups: user.backups.filter((b) => b !== key), lastStep: Math.max(step, user.lastStep) }
          : { lastStep: step },
      })
      guard(changed.count, '验证码已使用，请重新登录')
      if (recovery) {
        if (admin) await tx.adminSession.deleteMany()
        else await tx.betaSession.deleteMany({ where: { memberId: user.id } })
      }
    } else {
      let label = '运营管理员',
        inviteId: string | undefined
      if (!admin && f.inviteHash === null) {
        const source = requestSource(req.headers)
        if (source) await rate('registration:network:' + source, 6, 60, tx)
        // A switch to invite-only during MFA must also apply to an in-flight signup.
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(218737)`
        guard(
          socialMember(f.provider) &&
            openRegistration(await tx.protection.findUnique({ where: { id: 'site' } })),
          '当前仅限受邀用户注册，请重新登录',
          'INVITE_REQUIRED',
          403,
        )
        label =
          (f.provider === 'x' ? 'X' : 'Google') + ' 用户 ' + randomBytes(5).toString('hex').toUpperCase()
      } else if (!admin) {
        const accepted = await tx.betaInvite.updateManyAndReturn({
          where: {
            tokenHash: f.inviteHash!,
            revokedAt: null,
            claimedAt: null,
            expiresAt: { gt: new Date() },
          },
          data: { claimedAt: new Date() },
        })
        guard(accepted.length === 1, '邀请已使用或失效', 'INVITE_REQUIRED', 403)
        label = accepted[0].label
        inviteId = accepted[0].id
      }
      const created = await tx.member.create({
        data: {
          identityHash,
          label,
          provider: f.provider,
          inviteId,
          seedCipher: cipher,
          lastStep: step,
          backups: backups.map((b) => digest(['backup', identityHash, b])),
        },
      })
      memberId = created.id
    }
    if (admin)
      await tx.adminSession.create({
        data: { tokenHash: digest(raw), actor: 'operator:mfa', expiresAt },
      })
    else
      await tx.betaSession.create({
        data: { tokenHash: digest(raw), memberId: memberId!, xHandle: f.xHandle, expiresAt },
      })
    await tx.auditEvent.create({
      data: {
        entityType: 'security',
        entityId: memberId!,
        actor: admin ? 'operator' : 'tester',
        action: recovery ? 'backup_login' : user ? 'login' : 'enrolled',
        details: {
          provider: f.provider,
          ...(user || admin ? {} : { registration: f.inviteHash ? 'invite' : 'open' }),
        },
      },
    })
  })
  const res = reply({ backups, ...(admin ? { csrf: digest(['csrf', raw]) } : { ok: true }) })
  setFlow(req, res, '', admin)
  if (admin) res.cookies.set(adminCookie(), raw, cookieOptions(req, 28800, '/api/admin/'))
  else {
    res.cookies.set(betaCookie(), raw, cookieOptions(req, 28800))
    clearVisitor(req, res)
  }
  return res
}
function clearVisitor(req: NextRequest, res: NextResponse) {
  res.cookies.set('hub_orders_' + mode(), '', cookieOptions(req, 0, '/api/'))
  res.cookies.set('hub_visit', '', cookieOptions(req, 0))
}
export async function logout(req: NextRequest) {
  const token = req.cookies.get(betaCookie())?.value
  if (token) await db().betaSession.deleteMany({ where: { tokenHash: digest(token) } })
  await db().loginFlow.deleteMany({ where: { tokenHash: flowKey(req) } })
  const res = setFlow(req, reply({ ok: true }), '')
  res.cookies.set(betaCookie(), '', cookieOptions(req, 0))
  res.cookies.set('hub_store_proof', '', cookieOptions(req, 0, '/api/deals'))
  res.cookies.set('hub_admission', '', cookieOptions(req, 0, '/api/deals'))
  clearVisitor(req, res)
  return res
}
export async function adminLogin(req: NextRequest) {
  const input = await body(
    req,
    z.union([
      z.strictObject({ password: z.string().min(1).max(256) }),
      z.strictObject({ code: factor }),
    ]),
  )
  if ('code' in input) return confirm(req, input.code, true)
  const source = requestSource(req.headers)
  if (source) await rate('operator:network:' + source, 4, 15)
  await rate('admin-password', 15, 15)
  const hash = Buffer.from(process.env.ADMIN_PASSWORD_HASH || '', 'base64url').toString()
  if (!hash || !(await verify(hash, input.password))) {
    await rate('admin-failure', 5, 15)
    throw new Problem(401, 'AUTH_REQUIRED', '密码不正确')
  }
  return begin(req, 'admin', 'operator', null)
}
