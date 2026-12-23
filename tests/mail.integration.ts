import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { isolated } from './isolated'
import { GET, POST } from '../src/app/api/login/email/route'
import { digest, random } from '../src/server/http'
import { betaCookie } from '../src/server/identity'
import { brand } from '../src/domain/brand'
import type { Envelope } from '../src/domain/mail'
import { deliverMail, mailHealth } from '../src/server/mail-delivery'
import { place, advance } from '../src/server/deal-orders'
import { reviewStore } from '../src/server/deals'
import { catchUp, schedule } from '../src/server/deal-timers'
import { dateOf, day } from '../src/domain/deals'
import { verificationCode } from '../src/server/mail-settings'
const db = await isolated('direct')
Object.assign(process.env, {
  APP_ORIGIN: brand.origin,
  ENABLE_CREATOR_ADMISSION: 'false', // legacy review notification fixture
  ENABLE_HTTPS_BETA: 'true',
  ENABLE_NOTIFICATION_MAIL: 'true',
})
const create = async (provider = 'x') => {
  const raw = random()
  const user = await db.member.create({
    data: {
      provider,
      identityHash: random(),
      label: 'fixture',
      seedCipher: 'fake',
      lastStep: 1,
      backups: [],
      sessions: { create: { tokenHash: digest(raw), expiresAt: new Date(Date.now() + day) } },
    },
  })
  function call(
    data?: object,
    csrf = digest(['notification-mail', raw]),
    origin: string = brand.origin,
  ) {
    const req = new NextRequest(brand.origin + '/api/login/email', {
      method: data ? 'POST' : 'GET',
      body: data ? JSON.stringify(data) : undefined,
      headers: {
        host: new URL(brand.origin).host,
        'x-forwarded-proto': 'https',
        origin,
        cookie: betaCookie() + '=' + raw,
        'x-csrf': csrf,
        'content-type': 'application/json',
        'cf-connecting-ip': '192.0.2.12',
      },
    })
    return data ? POST(req) : GET(req)
  }
  return { user, call }
}
const request = (address: string) => ({ action: 'request', consent: true, address })
const sent: Envelope[] = []
const deliver = async (job: Envelope) => {
  sent.push(job)
  return 'accepted' as const
}
test('only verified new events, owner scoping, review, stale tasks, privacy, pause, unsubscribe and concurrency', async () => {
  const { user, call } = await create()
  const buyer = await create('google')
  const mail = 'tester@example.invalid'
  assert.equal((await call(request(mail), 'bad')).status, 403)
  assert.equal((await call(request(mail), undefined, 'https://example.invalid')).status, 403)
  assert.equal((await call({ ...request(mail), consent: false })).status, 422)
  assert.equal((await call(request(mail))).status, 200)
  assert.equal((await call(request(mail))).status, 429)
  const settings = await (await call()).json()
  assert.equal(settings.data.status, 'pending')
  assert(!JSON.stringify(settings).includes(mail))
  assert.equal((await (await buyer.call()).json()).data.status, 'off')
  const row = await db.mailSubscription.findUniqueOrThrow({ where: { memberId: user.id } })
  assert(!row.cipher.includes(mail))
  await Promise.all([deliverMail(deliver), deliverMail(deliver)])
  assert.equal(sent.length, 1)
  const template = sent[0].template
  assert(template.kind === 'verify')
  assert.equal(sent[0].to, mail)
  const verify = { action: 'verify', code: template.code }
  assert.equal((await buyer.call(verify)).status, 400)
  assert.equal((await call(verify)).status, 200)
  assert.equal((await call(verify)).status, 400)
  assert.equal((await (await call()).json()).data.status, 'on')
  const offer = { currency: 'CNY', format: 'POST', net: 30000 } as const
  const store = await db.creatorStore.create({
    data: {
      memberId: user.id,
      handle: 'demo',
      sampleUrl: 'https://x.com/demo/status/123',
      intro: 'private bio',
      topics: 'AI 编程',
      offers: [offer],
      availableOn: new Date(dateOf()),
      through: new Date(dateOf(Date.now() + 7 * day)),
    },
  })
  await reviewStore({ id: store.id, action: 'approveStore', checked: true, version: 1 })
  await db.protection.upsert({
    where: { id: 'site' },
    create: { pauseBilling: true },
    update: { pauseBilling: true },
  })
  await deliverMail(deliver)
  assert.equal(sent.length, 1)
  await db.protection.update({ where: { id: 'site' }, data: { pauseBilling: false } })
  await deliverMail(deliver)
  assert.equal(sent.at(-1)?.template.kind, 'storeApproved')
  const placement = {
    action: 'place',
    terms: 'platform-v2',
    version: 2,
    requestKey: randomUUID(),
    simulation: true,
    storeId: store.id,
    brand: 'private brand',
    brief: 'private brief',
    scheduled: dateOf(Date.now() + day),
    offer,
    expectedGross: 36000,
  } as const

  await assert.rejects(place(buyer.user.id, placement), { code: 'SIMULATION_DISABLED' })
  // Seed pre-cutover records directly. Legacy reminders and cancellations remain supported.
  const historical = async (scheduled = placement.scheduled) =>
    db.$transaction(async (tx) => {
      const row = await tx.smallOrder.create({
        data: {
          buyerId: buyer.user.id,
          storeId: store.id,
          handle: store.handle,
          requestHash: random(),
          requestKey: randomUUID(),
          orderNo: 'XS-S' + randomUUID().slice(-12).toUpperCase(),
          brand: placement.brand,
          brief: placement.brief,
          format: offer.format,
          currency: offer.currency,
          gross: placement.expectedGross,
          fee: 6000,
          scheduled: new Date(scheduled),
          events: { create: { action: 'place', actor: 'brand', version: 1, note: 'historical' } },
        },
      })
      await schedule(tx, row, 'place', 'brand')
      await schedule(tx, row, 'place', 'brand')
      return row.id
    })
  const id = await historical()
  await Promise.all([deliverMail(deliver), deliverMail(deliver)])
  assert.equal(sent.length, 3)
  assert.equal(sent.at(-1)?.template.kind, 'order')
  assert.doesNotMatch(JSON.stringify(sent), /private|demo\/status/)
  await advance({ role: 'member', id: buyer.user.id }, { id, version: 1, action: 'cancel' })
  await deliverMail(async () => {
    throw Error('unknown')
  })
  await deliverMail(deliver)
  assert.equal(await db.mailDispatch.count({ where: { state: 'unknown' } }), 1)
  const second = await historical()
  await db.smallNotice.deleteMany({ where: { orderId: second } })
  await catchUp({ id: second })
  await deliverMail(deliver)
  assert.equal(sent.length, 3)
  const third = await historical(dateOf(Date.now() + 2 * day))
  await advance({ role: 'member', id: buyer.user.id }, { id: third, version: 1, action: 'cancel' })
  await deliverMail(deliver)
  assert.equal(sent.length, 4)
  assert.deepEqual(sent.at(-1)?.template, {
    kind: 'order',
    role: 'creator',
    event: 'cancelled',
    orderNo: (await db.smallOrder.findUniqueOrThrow({ where: { id: third } })).orderNo,
  })
  await reviewStore({ action: 'returnStore', id: store.id, version: 2, note: 'internal note' })
  assert.equal((await call({ action: 'remove' })).status, 200)
  await deliverMail(deliver)
  assert.equal(sent.length, 4)
  assert.equal(await db.mailSubscription.count(), 0)
  assert.equal((await mailHealth()).daily, 5)
})
test('five incorrect codes invalidate a challenge and blocked members receive nothing', async () => {
  const { user, call } = await create()
  await call(request('second@example.invalid'))
  const sub = await db.mailSubscription.findUniqueOrThrow({ where: { memberId: user.id } })
  const code = verificationCode(sub)
  for (let i = 0; i < 5; i++)
    assert.equal(
      (await call({ action: 'verify', code: code === '000000' ? '999999' : '000000' })).status,
      400,
    )
  assert.equal((await call({ action: 'verify', code })).status, 400)
  const other = await create()
  await other.call(request('blocked@example.invalid'))
  await db.member.update({ where: { id: other.user.id }, data: { disabledAt: new Date() } })
  const before = sent.length
  await deliverMail(deliver)
  assert.equal(sent.length, before)
  assert.equal((await other.call()).status, 401)
})
test('daily and rolling 31 day quotas include pending attempts and verification messages', async () => {
  const { call } = await create()
  const add = (n: number, days: number) =>
    db.mailDispatch.createMany({
      data: Array.from({ length: n }, () => ({
        key: randomUUID(),
        kind: 'verify',
        state: 'sending',
        availableAt: new Date(),
        attemptedAt: new Date(Date.now() - days * day),
      })),
    })
  await add(100, 0)
  assert.equal((await call(request('quota@example.invalid'))).status, 429)
  await db.mailDispatch.updateMany({ data: { attemptedAt: new Date(Date.now() - 2 * day) } })
  await add(1900, 2)
  assert.equal((await call(request('quota@example.invalid'))).status, 429)
})
