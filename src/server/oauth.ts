import { requestSource } from './request-limits'
import { createHash } from 'node:crypto'
import { createRemoteJWKSet, jwtVerify } from 'jose'
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { db } from './db'
import { admissionEnabled, mode } from './config'
import type { XSnapshot } from '@/domain/admission'
import { externalAllowed } from './protection'
import { begin, flowKey, inviteHash, seal, setFlow, unseal } from './identity'
import { digest, guard, random, reply, rate, Problem } from './http'

// X sign-in uses user context, independently of the creator data budget in x_review.
export const loginReadCap = 100
export const social = z.enum(['google', 'x'])
type Provider = z.infer<typeof social>
const googleKeys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'), {
  timeoutDuration: 6000,
})
function config(provider: Provider) {
  const prefix = provider.toUpperCase() + '_OAUTH_'
  return {
    id: process.env[prefix + 'CLIENT_ID']?.trim(),
    secret: process.env[prefix + 'CLIENT_SECRET']?.trim(),
    redirect: new URL('/api/login/callback/' + provider, process.env.APP_ORIGIN).href,
  }
}
export function providers() {
  const has = (p: Provider) => {
    const c = config(p)
    return mode() === 'direct' && !!(c.id && c.secret)
  }
  return { google: has('google'), x: has('x') }
}
export function authorization(p: Provider, state: string, verifier: string, nonce: string) {
  const c = config(p)
  guard(providers()[p] && c.id, '该登录方式暂未配置', 'NOT_CONFIGURED', 403)
  const url = new URL(
    p === 'google' ? 'https://accounts.google.com/o/oauth2/v2/auth' : 'https://x.com/i/oauth2/authorize',
  )
  url.search = new URLSearchParams({
    client_id: c.id,
    redirect_uri: c.redirect,
    response_type: 'code',
    state,
    scope: p === 'x' ? 'tweet.read users.read' : 'openid',
    code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    ...(p === 'google' ? { nonce } : {}),
  }).toString()
  return url.href
}
export async function start(req: NextRequest, p: Provider, invite?: string) {
  await externalAllowed()
  const origin = req.headers.get('origin')
  guard(
    !origin || origin === process.env.APP_ORIGIN,
    '请使用配置中的 APP_ORIGIN 地址登录',
    'ORIGIN',
    403,
  )
  if (invite) {
    guard(
      await db().betaInvite.count({
        where: {
          tokenHash: inviteHash(invite),
          expiresAt: { gt: new Date() },
          claimedAt: null,
          revokedAt: null,
        },
      }),
      '邀请已使用或失效',
      'INVITE_REQUIRED',
      403,
    )
  }
  const state = random(),
    verifier = random(),
    nonce = random(),
    raw = random()
  const href = authorization(p, state, verifier, nonce)
  const tokenHash = digest(raw)
  await db().loginFlow.create({
    data: {
      tokenHash,
      provider: p,
      stateHash: digest(state),
      sealed: seal(JSON.stringify({ verifier, nonce }), tokenHash),
      inviteHash: invite ? inviteHash(invite) : null,
      expiresAt: new Date(Date.now() + 300000),
    },
  })
  return setFlow(req, reply({ href }), raw, false, true)
}
const secrets = z.object({ verifier: z.string(), nonce: z.string() })
export async function exchange(
  p: Provider,
  code: string,
  { verifier, nonce }: z.infer<typeof secrets>,
  transport = fetch,
  keys: Parameters<typeof jwtVerify>[1] = googleKeys,
  onHandle?: (handle: string, snapshot: XSnapshot | null) => void,
) {
  const c = config(p)
  guard(c.id && c.secret && providers()[p], '登录不可用')
  const options = { cache: 'no-store', signal: AbortSignal.timeout(9000), redirect: 'error' } as const
  await externalAllowed()
  const response = await transport(
    p === 'google' ? 'https://oauth2.googleapis.com/token' : 'https://api.x.com/2/oauth2/token',
    {
      ...options,
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        ...(p === 'x'
          ? { Authorization: 'Basic ' + Buffer.from(c.id + ':' + c.secret).toString('base64') }
          : {}),
      },
      body: new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        redirect_uri: c.redirect,
        code_verifier: verifier,
        client_id: c.id,
        ...(p === 'google' ? { client_secret: c.secret } : {}),
      }),
    },
  )
  guard(response.ok, '登录未完成')
  const data = await response.json()
  await externalAllowed()
  if (p === 'google') {
    const { payload } = await jwtVerify(z.string().parse(data.id_token), keys, {
      issuer: ['accounts.google.com', 'https://accounts.google.com'],
      audience: c.id,
      algorithms: ['RS256'],
      requiredClaims: ['exp', 'iat', 'sub', 'nonce'],
      maxTokenAge: 600,
    })
    guard(payload.nonce === nonce && (!payload.azp || payload.azp === c.id), '身份验证失败')
    return z.string().min(1).max(255).parse(payload.sub)
  }
  const access = z.string().min(1).parse(data.access_token)
  await rate('login:x:me', loginReadCap, 1440)
  const screen = admissionEnabled()
  const url = 'https://api.x.com/2/users/me' + (screen ? '?user.fields=public_metrics,created_at' : '')
  const me = await transport(url, {
    ...options,
    headers: { Authorization: 'Bearer ' + access },
  })
  guard(me.ok, '获取账号失败')
  const user = z
    .object({
      data: z.object({
        id: z.string().regex(/^\d{1,30}$/),
        username: z.string().optional(),
        public_metrics: z
          .object({ followers_count: z.number().int().nonnegative() })
          .optional()
          .catch(undefined),
        created_at: z.iso.datetime({ offset: true }).optional().catch(undefined),
      }),
    })
    .parse(await me.json()).data
  // Optional admission data must never interrupt brand login or an existing order.
  if (user.username)
    onHandle?.(
      user.username.toLowerCase(),
      screen && user.public_metrics && user.created_at
        ? {
            followers: user.public_metrics.followers_count,
            createdAt: Date.parse(user.created_at),
            checkedAt: Date.now(),
          }
        : null,
    )

  return user.id
}
export async function callback(req: NextRequest, p: Provider) {
  const tokenHash = flowKey(req)
  const { searchParams: q } = req.nextUrl
  try {
    const state = z.string().length(43).parse(q.get('state'))
    const code = z.string().min(1).max(3000).parse(q.get('code'))
    const f = await db().$transaction(async (tx) => {
      const flow = await tx.loginFlow.findFirst({
        where: {
          tokenHash,
          stateHash: digest(state),
          provider: p,
          identityHash: null,
          expiresAt: { gt: new Date() },
        },
      })
      guard(flow?.sealed, '登录已过期')
      await tx.loginFlow.delete({ where: { tokenHash } })
      return flow
    })
    const data = secrets.parse(JSON.parse(unseal(f.sealed!, tokenHash)))
    // Check the source after valid, single-use OAuth state, before any provider requests.
    const source = requestSource(req.headers)
    if (p === 'x' && source) await rate('login:x:network:' + source, 6, 60)
    let handle = ''
    let snapshot: XSnapshot | null = null
    const subject = await exchange(p, code, data, fetch, googleKeys, (value, metrics) => {
      handle = value
      snapshot = metrics
    })
    const response = await begin(req, p, subject, f.inviteHash, true, handle)
    // Reuse the existing /users/me response. Only the authenticated member can prove this handle.
    if (p === 'x') {
      const identity = digest(['identity', 'x', subject])
      const owner = handle ? digest(['creator', identity, handle]) : ''
      const options = {
        path: '/api/deals',
        httpOnly: true,
        sameSite: 'lax' as const,
        secure: process.env.APP_ORIGIN?.startsWith('https://'),
        maxAge: handle ? 8 * 3600 : 0,
      }
      response.cookies.set('hub_store_proof', owner, options)
      const attestation = snapshot && owner ? seal(JSON.stringify(snapshot), 'admission:' + owner) : ''
      response.cookies.set('hub_admission', attestation, {
        ...options,
        maxAge: attestation ? options.maxAge : 0,
      })
    }
    return response
  } catch (error) {
    if (error instanceof Problem && error.status === 429)
      return NextResponse.redirect(new URL('/beta?error=rate', process.env.APP_ORIGIN), 303)
    // Never surface OAuth codes, token responses or provider error payloads.
    return NextResponse.redirect(new URL('/beta?error=login', process.env.APP_ORIGIN), 303)
  }
}
