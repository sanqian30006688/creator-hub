import { test } from 'node:test'
import assert from 'node:assert/strict'
import { requestSource } from '../src/server/request-limits'
import { NextRequest } from 'next/server'
import { TOTP } from 'otpauth'
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT } from 'jose'
import { isolated } from './isolated'
import { authorization, exchange, start, callback, loginReadCap } from '../src/server/oauth'
import {
  sessionInfo,
  memberFrom,
  begin,
  inviteHash,
  confirm,
  betaCookie,
  seal,
  unseal,
} from '../src/server/identity'
import { access, disclose, visitor } from '../src/server/protection'
import { manage, consoleData } from '../src/server/console'
import { metered, usageContext } from '../src/server/budget'
import { body, digest } from '../src/server/http'
import { z } from 'zod'

const db = await isolated('direct')
const origin = process.env.APP_ORIGIN!
const req = (cookie = '', path = '/') => new NextRequest(origin + path, { headers: { cookie } })
Object.assign(process.env, {
  GOOGLE_OAUTH_CLIENT_ID: 'g-local',
  GOOGLE_OAUTH_CLIENT_SECRET: 'g-test',
  X_OAUTH_CLIENT_ID: 'x-local',
  X_OAUTH_CLIENT_SECRET: 'x-test',
})

test('OAuth uses provider-specific callbacks and S256. Validate Google issuer, audience, nonce and signature, X uses the current user', async () => {
  const { privateKey, publicKey } = await generateKeyPair('RS256')
  const jwks = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'toy' }] })
  const sign = (nonce: string, aud: string, iss: string) =>
    new SignJWT({ nonce })
      .setProtectedHeader({ alg: 'RS256', kid: 'toy' })
      .setAudience(aud)
      .setIssuer(iss)
      .setSubject('12345')
      .setIssuedAt()
      .setExpirationTime('5m')
      .sign(privateKey)
  for (const p of ['google', 'x'] as const) {
    const url = new URL(authorization(p, 'test-state', 'v'.repeat(43), 'nonce'))
    assert.equal(url.searchParams.get('code_challenge_method'), 'S256')
    assert.equal(url.searchParams.get('redirect_uri'), origin + '/api/login/callback/' + p)
    assert.ok(!url.searchParams.has('client_secret'))
  }
  const data = { nonce: 'test', verifier: 'v'.repeat(43) }
  const google = async (nonce = 'test', aud = 'g-local', issuer = 'https://accounts.google.com') => {
    const id_token = await sign(nonce, aud, issuer)
    return exchange('google', 'example', data, async () => Response.json({ id_token }), jwks)
  }
  assert.equal(await google(), '12345')
  await assert.rejects(google('other'))
  await assert.rejects(google('test', 'other'))
  await assert.rejects(google('test', 'g-local', 'https://example.invalid'))
  const calls: string[] = []
  const result = await exchange('x', 'code', data, async (url, options) => {
    calls.push(String(url))
    if (calls.length === 1) {
      assert.equal(new URLSearchParams(String(options!.body)).get('code_verifier'), data.verifier)
      assert.match(new Headers(options?.headers).get('authorization')!, /^Basic /)
      return Response.json({ access_token: 'mock-access' })
    }
    assert.equal(new Headers(options?.headers).get('authorization'), 'Bearer mock-access')
    return Response.json({ data: { id: '997' } })
  })
  assert.deepEqual(calls, [
    'https://api.x.com/2/oauth2/token',
    'https://api.x.com/2/users/me?user.fields=public_metrics,created_at',
  ])
  assert.equal(result, '997')
})
test('X identity lookups have a separate daily limit even with valid OAuth tokens', async () => {
  const id = digest(['login:x:me', Math.floor(Date.now() / 86400000)])
  await db.rateCounter.upsert({
    where: { id },
    create: { id, count: loginReadCap, expiresAt: new Date(Date.now() + 86400000) },
    update: { count: loginReadCap },
  })
  let lookups = 0
  await assert.rejects(
    exchange('x', 'mock', { nonce: 'n', verifier: 'v' }, async (url) => {
      if (new URL(String(url)).pathname.endsWith('/users/me')) lookups++
      return Response.json({ access_token: 'mock' })
    }),
    /过于频繁/,
  )
  assert.equal(lookups, 0)
})
test('An exhausted network cannot trigger an external X token exchange or paid identity read', async () => {
  const original = globalThis.fetch
  const previous = process.env.ENABLE_HTTPS_BETA
  process.env.ENABLE_HTTPS_BETA = 'true'
  process.env.APP_ORIGIN = 'https://beta.example.com'
  let calls = 0
  try {
    const res = await start(req(), 'x')
    const flow = res.cookies.getAll()[0]
    const state = new URL((await res.json()).data.href).searchParams.get('state')
    const request = req(flow.name + '=' + flow.value, '/api/login/callback/x?code=mock&state=' + state)
    request.headers.set('cf-connecting-ip', '192.0.2.7')
    const id = digest([
      'login:x:network:' + requestSource(request.headers),
      Math.floor(Date.now() / 3600000),
    ])
    await db.rateCounter.create({ data: { id, count: 6, expiresAt: new Date(Date.now() + 3600000) } })
    globalThis.fetch = async () => {
      calls++
      throw Error('unexpected external request')
    }
    const blocked = await callback(request, 'x')
    assert.match(blocked.headers.get('location')!, /error=rate/)
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = original
    process.env.APP_ORIGIN = origin
    if (previous === undefined) delete process.env.ENABLE_HTTPS_BETA
    else process.env.ENABLE_HTTPS_BETA = previous
  }
})
test('A mismatched OAuth state or provider grants no session. A consumed authorization cannot be retried.', async () => {
  const res = await start(req(), 'x')
  const flow = res.cookies.getAll()[0]
  const { href } = (await res.json()).data
  const state = new URL(href).searchParams.get('state')
  const attempt = (state: string | null, p: 'x' | 'google') =>
    callback(
      req(flow.name + '=' + flow.value, '/api/login/callback/' + p + '?state=' + state + '&code=demo'),
      p,
    )
  const bad = await attempt('b'.repeat(43), 'x')
  assert.match(bad.headers.get('location')!, /error=login/)
  await attempt(state, 'google')
  assert.equal(await db.loginFlow.count(), 1)
  await attempt(state, 'x') // isolated() blocks all external transport
  assert.equal(await db.loginFlow.count(), 0)
  await attempt(state, 'x')
  assert.equal(await db.betaSession.count(), 0)
})
test('Invites are single-use only after MFA. Revocation is immediate, TOTP is encrypted and not reusable across accounts.', async () => {
  assert.equal((await access()).required, true)
  await assert.rejects(visitor(req(), 'creators'), /登录/)
  const grant = await manage({ kind: 'invite', label: 'team', days: 2 })
  assert('token' in grant && grant.token)
  const invite = inviteHash(grant.token)
  const open = async (id: string) => {
    const response = await begin(req(), 'google', id, invite)
    const flow = response.cookies.getAll()[0]
    const { seed } = (await response.json()).data
    return {
      seed,
      verify: () => confirm(req(flow.name + '=' + flow.value), new TOTP({ secret: seed }).generate()),
    }
  }
  const first = await open('first')
  const second = await open('second')
  assert.equal(await db.betaSession.count(), 0)
  const success = await first.verify()
  const token = success.cookies.get(betaCookie())!.value
  await assert.rejects(second.verify())
  await assert.rejects(first.verify())
  const member = await db.member.findFirstOrThrow()
  assert.notEqual(member.seedCipher, first.seed)
  assert.equal(unseal(member.seedCipher, member.identityHash), first.seed)
  assert.throws(() => unseal(seal('seed', 'owner'), 'other'))
  assert.equal((await memberFrom(token))?.label, 'team')
  const dashboard = await consoleData()
  assert.doesNotMatch(
    JSON.stringify(dashboard),
    /identityHash|seedCipher|backups|tokenHash|first|second/,
  )
  await manage({ kind: 'revoke', id: dashboard.invites[0].id })
  assert.equal(await memberFrom(token), null)
})
test('Open OAuth registration still requires MFA, respects invite-only at confirmation, and can be revoked', async () => {
  assert.equal((await sessionInfo(req())).openRegistration, true)
  await assert.rejects(begin(req(), 'local', 'offline-no-invite', null), /邀请/)
  const signup = async (p: string, id: string) => {
    const challenge = await begin(req(), p, id, null)
    const f = challenge.cookies.getAll()[0]
    const verifyReq = req(f.name + '=' + f.value)
    const seed = (await challenge.json()).data.seed
    return () => confirm(verifyReq, new TOTP({ secret: seed }).generate())
  }
  const enroll = await signup('google', 'public-one')
  const pending = await signup('x', 'public-two')
  assert.equal(await db.member.count({ where: { inviteId: null } }), 0)
  const response = await enroll()
  const token = response.cookies.get(betaCookie())!.value
  const viewer = await memberFrom(token)
  assert.equal(viewer?.provider, 'google')
  assert.equal((await consoleData()).registrations[0].id, viewer!.id)
  await assert.rejects(enroll())
  const toggle = async (value: boolean) =>
    manage({
      kind: 'control',
      flag: 'inviteOnly',
      value,
      version: (await consoleData()).settings.version,
    })
  await toggle(true)
  assert.equal((await sessionInfo(req())).openRegistration, false)
  await assert.rejects(pending(), /受邀/)
  await assert.rejects(begin(req(), 'google', 'public-three', null), /邀请/)
  const existing = await begin(req(), 'google', 'public-one', null)
  assert.equal((await existing.json()).data.seed, null)
  await toggle(false)
  await pending()
  assert.equal(await db.member.count({ where: { inviteId: null } }), 2)
  await manage({ kind: 'disableMember', id: viewer!.id })
  assert.equal(await memberFrom(token), null)
  await assert.rejects(begin(req(), 'google', 'public-one', null), /暂停/)
  assert.equal((await access()).required, true)
})
test('Shared daily exposure allowance counts distinct cards atomically', async () => {
  const ids = Array.from({ length: 59 }, (_, i) => 'C' + i)
  await disclose('tester', ids)
  await disclose('tester', ids)
  const gate = await Promise.allSettled([disclose('tester', ['next']), disclose('tester', ['last'])])
  assert.equal(gate.filter((g) => g.status === 'fulfilled').length, 1)
  assert.equal(await db.exposure.count({ where: { memberId: 'tester' } }), 60)
  await disclose('other', ids)
})
test('Import review binds the entire batch and prevents duplicates. No automatic publication.', async () => {
  const input = {
    source: 'DIRECT',
    niche: 'AI_CODING',
    lang: 'zh',
    name: 'test',
    style: '实操教程',
    rightsUntil: '2099-01-01',
    reference: 'granted',
    approved: true,
    allowModel: false,
  }
  const rows = [input, { ...input, reference: 'other' }]
  const preview = await manage({ kind: 'import', preview: true, rows })
  assert('proof' in preview)
  assert.equal(await db.creator.count(), 0)
  await assert.rejects(manage({ kind: 'import', preview: false, proof: preview.proof, rows: [input] }))
  await manage({ kind: 'import', preview: false, proof: preview.proof, rows })
  await assert.rejects(manage({ kind: 'import', preview: true, rows }))
  assert.equal(await db.creator.count(), 2)
  assert.equal(await db.creator.count({ where: { isActive: true } }), 0)
})
test('Service stop blocks billed work before the transport. Diagnostics never retain the response.', async () => {
  Object.assign(process.env, { ENABLE_CLAUDE: 'true', CLAUDE_DAILY_CAP_MICROS: '100000' })
  const run = () =>
    usageContext.run({ kind: 'audit', creatorId: 'test' }, () =>
      metered('CLAUDE', 1000, async () => ({ value: 'personal data', cost: 801 })),
    )
  await run()
  const report = await consoleData()
  assert.equal(report.costs[0].cost, 801)
  assert.doesNotMatch(JSON.stringify(report), /personal data/)
  await manage({ kind: 'control', flag: 'pauseBilling', version: report.settings.version, value: true })
  await assert.rejects(run(), /暂停/)
  await assert.rejects(start(req(), 'google'), /暂停/)
  let requests = 0
  await assert.rejects(
    exchange('x', 'fake', { verifier: 'v', nonce: 'test' }, async () => {
      requests++
      return Response.json({})
    }),
    /暂停/,
  )
  assert.equal(requests, 0)
  assert.equal(await db.serviceCall.count(), 1)
  await assert.rejects(
    manage({ kind: 'control', flag: 'freeze', value: true, version: report.settings.version }),
  )
  await manage({ kind: 'control', flag: 'freeze', value: true, version: report.settings.version + 1 })
  assert.equal((await access()).blocked, true)
})
test('Body limit applies even without an advertised size', async () => {
  const request = new NextRequest(origin, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ a: 'a'.repeat(64001) }),
  })
  await assert.rejects(body(request, z.unknown()), /请求过大/)
})
