import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { isolated, rightsUntil } from './isolated'
import { brand } from '../src/domain/brand'
import { catalog } from '../src/server/catalog'
import { desk, reviewStore } from '../src/server/deals'
import { dateOf, day, storeAlias } from '../src/domain/deals'
import { storeKey } from '../src/domain/catalog'
import { digest, random } from '../src/server/http'
import { betaCookie } from '../src/server/identity'
import { POST as submit } from '../src/app/api/campaigns/route'
import { POST as enterStripe } from '../src/app/api/stripe/creator/route'
import { POST as legacy } from '../src/app/api/deals/route'
import { authorizeRequest } from '../src/server/managed-request'
import { changeOrder, readOrder } from '../src/server/orders'
import { clientOrders } from '../src/server/reports'
import { reserveRecipient } from '../src/server/stripe/onboarding'
import { provider } from '../src/server/stripe/client'
import { ready } from '../src/server/stripe/live'
const client = await isolated('direct')
const origin = brand.origin
Object.assign(process.env, {
  ENABLE_CREATOR_ADMISSION: 'false',
  ENABLE_HTTPS_BETA: 'true',
  ENABLE_STRIPE_LIVE: 'true',
  ENABLE_STRIPE_CHECKOUT: 'true',
  ENABLE_STRIPE_SANDBOX: 'false',
  ENABLE_LIVE_ORDERS: 'false',
  ENABLE_ALIPAY_BACKUP: 'false',
  APP_ORIGIN: origin,
  STRIPE_LIVE_KEY: 'rk_' + 'live_' + 'x'.repeat(40),
  STRIPE_LIVE_ACCOUNT: 'acct_test123456',
  STRIPE_LIVE_WEBHOOK_SECRET: 'whsec_' + 'a'.repeat(30),
})
test('store requests are live only, idempotent, private and blocked from payment until approved and onboarded', async () => {
  const member = async (provider: string) => {
    const { id } = await client.member.create({
      data: {
        identityHash: random(),
        provider,
        label: 'local',
        seedCipher: 'test',
        lastStep: 1,
        backups: [],
      },
    })
    const raw = random()
    await client.betaSession.create({
      data: { memberId: id, tokenHash: digest(raw), expiresAt: new Date(Date.now() + day) },
    })
    return { id, raw }
  }
  const owner = await member('x'),
    buyer = await member('google')
  const offer = { currency: 'CNY', net: 30000, format: 'THREAD' } as const
  const store = await client.creatorStore.create({
    data: {
      memberId: owner.id,
      handle: 'secret_handle',
      sampleUrl: 'https://x.com/secret_handle/status/123',
      topics: '独立开发',
      intro: '测试软件和独立开发者工具',
      offers: [offer],
      availableOn: new Date(dateOf()),
      through: new Date(rightsUntil),
    },
  })
  await reviewStore({ action: 'approveStore', id: store.id, checked: true, version: 1 })
  const key = randomUUID(),
    proof = randomUUID()
  const req = (body: object, raw = buyer.raw, path = 'campaigns') =>
    new NextRequest(origin + '/api/' + path, {
      method: 'POST',
      headers: {
        origin,
        host: new URL(origin).host,
        'x-forwarded-proto': 'https',
        'content-type': 'application/json',
        'x-csrf': digest(['deals', raw]),
        'idempotency-key': key,
        'x-receipt-proof': proof,
        cookie: betaCookie() + '=' + raw,
      },
      body: JSON.stringify(body),
    })
  const booking = { storeId: store.id, offer, expectedGross: 36000, terms: 'managed-v1' }
  const items = [{ publicId: storeKey(store.id), version: 2 }]
  const input = {
    description: '面向独立开发者的自动化工具，寻找合作',
    contactEmail: 'sample@example.com',
    brandName: 'QA',
    targetBudgetUsd: 120,
    acceptManualQuote: true,
    launchDate: dateOf(Date.now() + day),
    booking,
    items,
  }
  const old = await legacy(
    req(
      {
        action: 'place',
        terms: 'platform-v2',
        storeId: store.id,
        version: 2,
        offer,
        expectedGross: 36000,
        scheduled: dateOf(),
        requestKey: randomUUID(),
        simulation: true,
        brief: input.description,
        brand: 'demo',
      },
      buyer.raw,
      'deals',
    ),
  )
  assert.equal(old.status, 410)
  assert.equal(await client.smallOrder.count(), 0)
  assert.equal((await (await submit(req(input, owner.raw))).json()).error.code, 'SELF_ORDER')
  assert.equal(
    (await submit(req({ ...input, booking: { ...booking, expectedGross: 35999 } }))).status,
    409,
  )
  assert.equal((await submit(req({ ...input, items: [{ ...items[0], version: 1 }] }))).status, 409)
  process.env.ENABLE_STRIPE_CHECKOUT = 'false'
  assert.equal((await submit(req(input))).status, 503)
  process.env.ENABLE_STRIPE_CHECKOUT = 'true'
  assert.equal(await client.campaignOrder.count(), 0)
  const first = await submit(req(input))
  const response = await first.json()
  assert.equal(first.status, 201, JSON.stringify(response.error))
  const replay = await submit(req(input))
  assert.equal(replay.status, 200)
  assert.equal((await replay.json()).data.code, response.data.code)
  assert.equal(await client.campaignOrder.count(), 1)
  const { id } = await client.campaignOrder.findFirstOrThrow()
  const pending = await readOrder(id)
  assert.equal(pending.stripeLive, true)
  assert.equal(pending.request?.gross, 36000)
  assert.equal(pending.items.length, 0)
  assert.equal(pending.paidAt, null)
  const cookie = first.cookies.get('hub_orders_direct')!.value
  const status = await clientOrders(cookie, buyer.id)
  assert.equal(status[0].items[0].publicId, storeAlias(store.id))
  assert.doesNotMatch(JSON.stringify(status), /secret_handle|sampleUrl|memberId/)
  assert.equal((await clientOrders(cookie, owner.id)).length, 0)
  const version = pending.version
  await assert.rejects(changeOrder(id, undefined, { action: 'claim', expectedVersion: version }), /核实/)
  const review = {
    handle: store.handle,
    reference: 'offline-consent',
    rightsUntil,
    confirmed: true as const,
    expectedVersion: version,
  }
  await assert.rejects(authorizeRequest(id, { ...review, handle: 'other' }, 'operator'), /不符/)
  assert.equal(await client.stripeRecipient.count(), 0)
  const before = await reserveRecipient(provider(), owner.id, store.handle)
  assert.equal(before.prebound, true)
  assert.equal((await reserveRecipient(provider(), owner.id, store.handle)).creatorId, before.creatorId)
  await authorizeRequest(id, review, 'operator')
  assert.equal((await client.stripeRecipient.findFirstOrThrow()).prebound, false)
  await assert.rejects(authorizeRequest(id, review, 'operator'), /已处理/)
  const order = await readOrder(id)
  assert.equal(order.status, 'QUOTING')
  assert.equal(order.items.length, 1)
  const item = order.items[0]
  assert.equal(item.creatorId, before.creatorId)
  assert.equal(item.collaborationForm, offer.format)
  assert.equal((await catalog(undefined, buyer.id)).length, 1)
  const account = await desk(
    { id: owner.id, provider: 'x', xHandle: store.handle, role: 'creator' },
    'csrf',
    1,
    1,
  )
  assert.deepEqual(account.totals, [])
  await client.betaSession.update({
    where: { tokenHash: digest(owner.raw) },
    data: { xHandle: store.handle },
  })
  const apiEntry = (data: object) =>
    enterStripe(req({ consent: true, email: 'owner@example.com', ...data }, owner.raw, 'stripe/creator'))
  for (const data of [{}, ...['ZZ', 'CN', 'KH'].map((country) => ({ country }))]) {
    const rejected = await apiEntry(data)
    assert.equal(rejected.status, 422)
    assert.equal((await rejected.json()).error.code, 'STRIPE_REGION')
  }
  for (const country of ['HK', 'SG', 'NZ', 'IS', 'SM', 'MC']) {
    const missing = await apiEntry({ country })
    assert.equal(missing.status, 422)
    assert.equal((await missing.json()).error.code, 'STRIPE_ENTITY')
  }
  assert.equal((await apiEntry({ country: 'GB', consent: false })).status, 422)
  assert.equal((await client.stripeRecipient.findFirstOrThrow()).startedAt, null)
  assert.equal(account.stripeRecipient?.ready, false)
  assert.equal(account.collaborations?.[0].brand, 'QA')
  await changeOrder(id, item.id, { action: 'contact', expectedVersion: item.version })
  await changeOrder(id, item.id, {
    action: 'confirm',
    expectedVersion: item.version + 1,
    amount: 50,
    form: offer.format,
  })
  const quoted = await client.campaignOrder.update({ where: { id }, data: { quotedTotalUsd: 60 } })
  await assert.rejects(ready(provider(), id, quoted.version), /本人先完成 Stripe 入驻/)
  assert.equal(await client.stripeCheckout.count(), 0)
  assert.equal(await client.smallOrder.count(), 0)
})
