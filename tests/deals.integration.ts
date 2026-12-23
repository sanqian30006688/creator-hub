import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { TOTP } from 'otpauth'
import { sessionInfo, confirm, betaCookie } from '../src/server/identity'
import { GET, POST } from '../src/app/api/deals/route'
import { work } from '../src/server/jobs'
import { inbox } from '../src/server/inbox'
import { isolated } from './isolated'
import { digest } from '../src/server/http'
import { start, callback } from '../src/server/oauth'
import { editStore, desk, reviewStore, reviewQueue } from '../src/server/deals'
import { advance, place } from '../src/server/deal-orders'
import { profile, type Placement } from '../src/contracts/deals'
import { dateOf, day } from '../src/domain/deals'
import { disclose } from '../src/server/protection'

const db = await isolated('direct')
Object.assign(process.env, {
  ENABLE_CREATOR_ADMISSION: 'false',
  X_OAUTH_CLIENT_ID: 'x-local',
  X_OAUTH_CLIENT_SECRET: 'x-test',
})
const member = (provider: string, subject: string) =>
  db.member.create({
    data: {
      provider,
      identityHash: digest(['identity', provider, subject]),
      label: 'fixture',
      seedCipher: 'offline',
      lastStep: 1,
      backups: [],
    },
  })
async function loginProof(
  subject: string,
  username = 'Sample_X',
  metrics: Record<string, unknown> = {},
) {
  const sessionCount = await db.betaSession.count()
  const origin = process.env.APP_ORIGIN!
  const login = await start(new NextRequest(origin), 'x')
  const flow = login.cookies.getAll()[0]
  const state = new URL((await login.json()).data.href).searchParams.get('state')
  const saved = globalThis.fetch
  const calls: string[] = []
  try {
    globalThis.fetch = async (url) => {
      calls.push(String(url))
      return Response.json(
        calls.length === 1
          ? { access_token: 'fixture' }
          : { data: { id: subject, username, ...metrics } },
      )
    }
    const req = new NextRequest(origin + '/api/login/callback/x?code=fixture&state=' + state, {
      headers: { cookie: flow.name + '=' + flow.value },
    })
    const result = await callback(req, 'x')
    assert.deepEqual(calls, [
      'https://api.x.com/2/oauth2/token',
      'https://api.x.com/2/users/me' +
        (process.env.ENABLE_CREATOR_ADMISSION === 'false'
          ? ''
          : '?user.fields=public_metrics,created_at'),
    ])
    const admission = result.cookies.get('hub_admission')
    assert.equal(admission?.path, '/api/deals')
    assert(admission.httpOnly)
    const cookie = result.cookies.get('hub_store_proof')
    assert.equal(cookie?.path, '/api/deals')
    assert(cookie.httpOnly)
    assert.equal(await db.betaSession.count(), sessionCount)
    const challenge = result.cookies.getAll().find((c) => c.name.includes('challenge'))!
    return {
      proof: cookie.value,
      admission: admission.value,
      challenge: challenge.name + '=' + challenge.value,
    }
  } finally {
    globalThis.fetch = saved
  }
}
test('X identity proof, competing acceptances, stale invitations and disabled sellers in direct mode', async () => {
  const seller = await member('x', '777')
  const google = await member('google', '777')
  const other = await member('x', '888')
  const { proof } = await loginProof('777')
  const offer = { currency: 'CNY', format: 'POST', net: 30000 } as const
  const listing = profile.parse({
    action: 'list',
    terms: 'platform-v2',
    version: 0,
    handle: '@Sample_X',
    sampleUrl: 'https://x.com/sample_x/status/123',
    topics: 'AI 编程',
    intro: '分享开发工具和使用经验',
    availableOn: dateOf(),
    through: dateOf(Date.now() + 7 * day),
    offers: [offer],
    consent: true,
  })
  await assert.rejects(editStore(google.id, proof, listing), /重新登录/)
  await assert.rejects(editStore(other.id, proof, listing), /重新登录/)
  await assert.rejects(editStore(seller.id, undefined, listing), /重新登录/)
  await assert.rejects(editStore(seller.id, proof, { ...listing, handle: 'other_x' }), /重新登录/)
  await editStore(seller.id, proof, listing)
  const buyer = { role: 'brand', id: google.id, provider: 'google' } as const
  assert.equal((await desk(buyer, 'csrf')).listings.length, 0)
  const [application] = (await reviewQueue('pending', 1)).items
  const approve = {
    action: 'approveStore',
    id: application.id,
    version: application.version,
    checked: true,
  } as const
  await assert.rejects(
    place(google.id, {
      action: 'place',
      terms: 'platform-v2',
      offer,
      expectedGross: 36000,
      version: 1,
      storeId: application.id,
      brand: 'test',
      brief: 'offline test',
      scheduled: dateOf(),
      requestKey: randomUUID(),
      simulation: true,
    }),
    /可用的达人/,
  )
  const decisions = await Promise.allSettled([reviewStore(approve), reviewStore(approve)])
  assert.equal(decisions.filter((d) => d.status === 'fulfilled').length, 1)
  const [store] = (await desk(buyer, 'csrf')).listings
  assert(!('sampleUrl' in store) && !('reviewNote' in store))
  assert(!('handle' in store))
  const invitation: Placement = {
    action: 'place',
    terms: 'platform-v2',
    version: store.version,
    requestKey: randomUUID(),
    simulation: true,
    storeId: store.id,
    brand: 'Sample',
    brief: '请就产品的特性做一次简短介绍。',
    scheduled: dateOf(),
    offer,
    expectedGross: 36000,
  }
  const ids = await Promise.all([
    place(google.id, invitation),
    place(other.id, { ...invitation, requestKey: randomUUID() }),
  ])
  const accept = (id: string) => ({ action: 'accept', terms: 'platform-v2', id, version: 1 }) as const
  const actor = { role: 'member', id: seller.id, proof } as const
  await assert.rejects(advance({ ...actor, proof: undefined }, accept(ids[0])), /重新登录/)
  const results = await Promise.allSettled(ids.map((id) => advance(actor, accept(id))))
  assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1)
  const orders = await db.smallOrder.findMany({ orderBy: { stage: 'asc' }, include: { events: true } })
  assert.deepEqual(
    orders.map((o) => [o.stage, o.refunded, o.events.length]),
    [
      ['accepted', 0, 2],
      ['declined', 36000, 2],
    ],
  )
  await assert.rejects(place(google.id, { ...invitation, requestKey: randomUUID() }), /预约/)
  const pending = await place(google.id, {
    ...invitation,
    requestKey: randomUUID(),
    scheduled: dateOf(Date.now() + day),
  })
  await db.smallOrder.update({
    where: { id: pending },
    data: { scheduled: new Date(dateOf(Date.now() - day)) },
  })
  const expired = (await desk(buyer, 'csrf')).orders.find((o) => o.id === pending)!
  assert.equal(expired.stage, 'expired')
  assert.equal(expired.refunded, 36000)
  assert.equal(expired.events.at(-1)?.actor, 'system')
  await disclose(
    google.id,
    Array.from({ length: 59 }, (_, i) => 'demo-' + i),
  )
  await editStore(other.id, digest(['creator', other.identityHash, 'other_x']), {
    ...listing,
    handle: 'other_x',
    sampleUrl: 'https://x.com/other_x/status/456',
  })
  const otherStore = (await reviewQueue('pending', 1)).items[0]
  await reviewStore({ ...approve, id: otherStore.id, version: otherStore.version })
  const capped = await desk(buyer, 'csrf')
  assert.equal(capped.listings.length, 0)
  assert.match(capped.marketMessage!, /上限/)
  assert.equal(capped.orders.length, 2)
  await db.member.update({ where: { id: seller.id }, data: { disabledAt: new Date() } })
  await assert.rejects(
    place(google.id, { ...invitation, requestKey: randomUUID(), scheduled: dateOf(Date.now() + day) }),
    /可用的达人/,
  )
  const own = (await desk({ role: 'brand', id: other.id, provider: 'x' }, 'csrf')).listings
  assert.equal(own.length, 1)
  assert.equal(own[0].own, true)
  assert.equal(own[0].id, otherStore.id)
})

test('Registration uses the authenticated X handle, rejects identity fields and never exposes an unreviewed listing', async () => {
  const { proof, challenge } = await loginProof('990', 'Real_Author')
  const origin = process.env.APP_ORIGIN!
  const req = new NextRequest(origin, { headers: { cookie: challenge } })
  const flow = (await sessionInfo(req)).pending!
  const success = await confirm(req, new TOTP({ secret: flow.seed! }).generate())
  const token = success.cookies.get(betaCookie())!.value
  const headers = {
    origin,
    host: new URL(origin).host,
    cookie: betaCookie() + '=' + token + '; hub_store_proof=' + proof,
    'content-type': 'application/json',
    'x-csrf': digest(['deals', token]),
  }
  const url = origin + '/api/deals?role=creator'
  const get = async () => (await (await GET(new NextRequest(url, { headers }))).json()).data
  assert.equal((await get()).verifiedHandle, 'real_author')
  const list = {
    action: 'list',
    version: 0,
    terms: 'platform-v2',
    consent: true,
    intro: '测试自动验证本人资料',
    topics: 'AI 编程',
    sampleUrl: 'https://x.com/Real_Author/status/123',
    availableOn: dateOf(),
    through: dateOf(Date.now() + day * 10),
    offers: [{ format: 'POST', net: 30000, currency: 'CNY' }],
  }
  const post = async (fields: object, cookie = headers.cookie) =>
    (
      await POST(
        new NextRequest(url, {
          method: 'POST',
          headers: { ...headers, cookie },
          body: JSON.stringify({ ...list, ...fields }),
        }),
      )
    ).status
  assert.equal(await post({ handle: 'other_x' }), 422)
  assert.equal(await post({ handle: 'real_author' }), 422)
  assert.equal(await post({ memberId: 'someone-else' }), 422)
  assert.equal(await post({ sampleUrl: 'https://x.com/other_x/status/123' }), 422)
  assert.equal(await post({ sampleUrl: 'https://example.org/real_author/status/123' }), 422)
  assert.equal(await post({}, betaCookie() + '=' + token), 403)
  assert.equal(await post({}), 200)
  const mine = (await get()).store
  assert.equal(mine.handle, 'real_author')
  assert.equal(mine.listed, false)
  await reviewStore({ action: 'approveStore', version: mine.version, id: mine.id, checked: true })
  assert.equal(await post({ version: 2, through: dateOf(Date.now() + day * 9) }), 200)
  assert.equal((await get()).store.listed, true)
  await reviewStore({ action: 'returnStore', version: 3, id: mine.id, note: '作品归属需要进一步核实' })
  assert.equal((await get()).store.listed, false)
  assert.equal(await post({ version: 4 }), 200)
  assert.equal((await get()).store.reviewStatus, 'pending')
})
test('worker catches up legacy orders, respects freeze and expires each invitation only once without visitors', async () => {
  const owner = await member('x', '980')
  const buyer = await member('google', '981')
  const offer = { currency: 'USD', format: 'POST', net: 1500 } as const
  const listing = profile.parse({
    action: 'list',
    terms: 'platform-v2',
    version: 0,
    handle: 'qa_980',
    sampleUrl: 'https://x.com/qa_980/status/789',
    topics: '效率工具',
    intro: '分享有趣的工具体验',
    availableOn: dateOf(),
    through: dateOf(Date.now() + 30 * day),
    offers: [offer],
    consent: true,
  })
  await editStore(owner.id, digest(['creator', owner.identityHash, listing.handle]), listing)
  const { id: storeId } = await db.creatorStore.findUniqueOrThrow({ where: { memberId: owner.id } })
  await reviewStore({ action: 'approveStore', id: storeId, version: 1, checked: true })
  const invite = (offset: number) =>
    place(buyer.id, {
      action: 'place',
      terms: 'platform-v2',
      version: 2,
      requestKey: randomUUID(),
      simulation: true,
      storeId,
      brand: 'demo',
      brief: '请演示如何在手机上使用产品。',
      scheduled: dateOf(Date.now() + offset * day),
      offer,
      expectedGross: 1800,
    })
  const old = await invite(1)
  const live = await invite(2)
  await db.smallNotice.deleteMany({ where: { orderId: live } })
  await db.smallOrder.update({
    where: { id: old },
    data: { scheduled: new Date(dateOf(Date.now() - day)) },
  })
  await db.protection.upsert({
    where: { id: 'site' },
    create: { id: 'site', freeze: true },
    update: { freeze: true },
  })
  await work()
  assert.equal((await db.smallOrder.findUniqueOrThrow({ where: { id: old } })).stage, 'pending')
  assert.equal(await db.smallNotice.count({ where: { orderId: live } }), 0)
  await db.protection.update({ where: { id: 'site' }, data: { freeze: false } })
  await Promise.all([work(), work()])
  await work()
  const order = await db.smallOrder.findUniqueOrThrow({
    where: { id: old },
    include: { events: true, notices: true },
  })
  assert.equal(order.stage, 'expired')
  assert.equal(order.refunded, 1800)
  assert.equal(order.events.filter((e) => e.action === 'expire').length, 1)
  assert.deepEqual(
    order.notices
      .filter((n) => n.kind === 'expired')
      .map((n) => n.role)
      .sort(),
    ['brand', 'creator'],
  )
  assert(!order.notices.some((n) => n.kind === 'lastCall'))
  assert.deepEqual(
    (await db.smallNotice.findMany({ where: { orderId: live } })).map((n) => n.kind).sort(),
    ['invite', 'lastCall'],
  )
  const read = (id: string, page = 1) => inbox({ role: 'member', id }, 'test', { view: 'unread', page })
  assert.deepEqual(
    (await read(buyer.id)).items.map((n) => n.kind),
    ['expired'],
  )
  assert.equal((await read(owner.id)).unread, 2)
  for (let i = 3; i <= 12; i++) await invite(i)
  const secondBuyer = await member('google', '982')
  await place(secondBuyer.id, {
    action: 'place',
    terms: 'platform-v2',
    version: 2,
    requestKey: randomUUID(),
    simulation: true,
    storeId,
    brand: 'new',
    brief: '请介绍新产品的主要特性和使用体验。',
    scheduled: dateOf(Date.now() + 15 * day),
    offer,
    expectedGross: 1800,
  })
  const page = await read(owner.id)
  assert.equal(page.items.length, 12)
  assert.equal(page.unread, 13)
  assert.equal(page.more, true)
  const next = await read(owner.id, 2)
  assert.equal(next.items.length, 1)
  assert.equal(next.more, false)
  assert(!page.items.some((n) => n.id === next.items[0].id))
})

test('X login screens only new creators, with one identity read and a separate recent-original review', async (t) => {
  delete process.env.ENABLE_CREATOR_ADMISSION
  t.after(() => {
    process.env.ENABLE_CREATOR_ADMISSION = 'false'
  })
  const metrics = (followers: number, age: number) => ({
    public_metrics: { followers_count: followers },
    created_at: new Date(Date.now() - age * day).toISOString(),
  })
  const handle = 'gate_sample'
  const subject = '87900'
  const { proof, admission, challenge } = await loginProof(subject, handle, metrics(500, 90))
  assert(admission)
  const origin = process.env.APP_ORIGIN!
  const req = new NextRequest(origin, { headers: { cookie: challenge } })
  const info = await sessionInfo(req)
  assert(info.creatorAdmission)
  const success = await confirm(req, new TOTP({ secret: info.pending!.seed! }).generate())
  const token = success.cookies.get(betaCookie())!.value
  const viewer = await db.betaSession.findUniqueOrThrow({ where: { tokenHash: digest(token) } })
  const headers = (ticket: string) => ({
    origin,
    host: new URL(origin).host,
    cookie: betaCookie() + '=' + token + '; hub_store_proof=' + proof + '; hub_admission=' + ticket,
    'content-type': 'application/json',
    'x-csrf': digest(['deals', token]),
  })
  const get = async (ticket: string, role = 'creator') =>
    (
      await (
        await GET(new NextRequest(origin + '/api/deals?role=' + role, { headers: headers(ticket) }))
      ).json()
    ).data
  const list = {
    action: 'list',
    terms: 'platform-v2',
    version: 0,
    consent: true,
    intro: '分享摄影创作和数码体验',
    topics: 'AI 编程',
    sampleUrl: 'https://x.com/' + handle + '/status/123',
    availableOn: dateOf(),
    through: dateOf(Date.now() + day * 7),
    offers: [{ currency: 'CNY', format: 'POST', net: 30000 }],
  }
  const post = async (ticket: string, fields = {}) =>
    (
      await POST(
        new NextRequest(origin + '/api/deals', {
          method: 'POST',
          headers: headers(ticket),
          body: JSON.stringify({ ...list, ...fields }),
        }),
      )
    ).status
  const below = (await loginProof(subject, handle, metrics(499, 120))).admission
  const young = (await loginProof(subject, handle, metrics(5000, 89))).admission
  const missing = await loginProof(subject, handle, { public_metrics: { followers_count: '500' } })
  const foreign = (await loginProof('87901', 'not_me', metrics(1000, 100))).admission
  assert.equal(missing.admission, '')
  assert.equal(missing.proof, proof)
  assert.equal((await get(admission)).admission.status, 'eligible')
  assert.equal((await get(below)).admission.followers, 499)
  assert.equal((await get(young)).admission.status, 'below')
  assert.equal((await get(missing.admission)).admission.status, 'unknown')
  assert.equal((await get(foreign)).admission.status, 'unknown')
  assert.equal((await get(below, 'brand')).admission, undefined)
  assert.equal((await get(admission)).pricingTier, 500)
  assert.equal((await get(admission, 'brand')).pricingTier, undefined)
  assert.equal((await get(foreign)).pricingTier, undefined)
  assert.equal((await get(below)).pricingTier, undefined)
  assert.equal(await post(admission, { pricingTier: 50000 }), 422)
  for (const ticket of [below, young, missing.admission, foreign, admission.slice(2)])
    assert.equal(await post(ticket), 403)
  assert.equal(await post(below, { followers: 999999 }), 422)
  assert.equal(await db.creatorStore.count({ where: { memberId: viewer.memberId } }), 0)
  assert.equal(await post(admission), 200)
  const store = (await get(admission)).store
  const pending = (await reviewQueue('pending', 1)).items.find((s) => s.id === store.id)!
  assert.equal(pending.screening, 'verified')
  assert(!('memberId' in pending))
  const decision = { id: store.id, version: 1, action: 'approveStore', checked: true } as const
  await assert.rejects(reviewStore(decision), /原创/)
  await reviewStore({ ...decision, recentOriginal: true })
  assert.equal((await get(below)).admission, undefined)
  const returning = await get(admission)
  assert.equal(returning.admission, undefined)
  assert.equal(returning.pricingTier, 500)
  assert.deepEqual(returning.store.offers, list.offers)
  assert.equal((await get('')).pricingTier, undefined)
  assert.doesNotMatch(JSON.stringify(returning), /followers|ageDays/)
  assert.equal(await post('', { version: 2, offers: [{ ...list.offers[0], net: 31000 }] }), 200)
  assert.equal(
    (await reviewQueue('pending', 1)).items.find((s) => s.id === store.id)?.screening,
    'existing',
  )
  await reviewStore({ ...decision, version: 3 })
  assert.equal((await get('')).store.listed, true)
  const events = await db.auditEvent.findMany({
    where: { entityType: 'creator_store', entityId: viewer.memberId },
    select: { details: true },
  })
  assert.doesNotMatch(JSON.stringify(events), /followers|ageDays|public_metrics|checkedAt/)
})
