import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { isolated, fakeModel, rightsUntil } from './isolated'
import { catalog } from '../src/server/catalog'
import { reviewStore, desk } from '../src/server/deals'
import { place } from '../src/server/deal-orders'
import { features } from '../src/server/config'
import { dateOf, day } from '../src/domain/deals'
import { selectDirect } from '../src/server/selection'
import { filterCards, storeKey, cartEligible } from '../src/domain/catalog'
import { digest, random } from '../src/server/http'
import { betaCookie } from '../src/server/identity'
import { POST as submit } from '../src/app/api/campaigns/route'
import { GET as list } from '../src/app/api/creators/route'
import { intake, register } from '../src/server/creators'
const client = await isolated('direct')
process.env.ENABLE_CREATOR_ADMISSION = 'false'

test('Unified catalog respects review, owner, consent, currencies and refreshed availability', async () => {
  const owner = await client.member.create({
    data: {
      identityHash: random(),
      provider: 'x',
      label: 'local',
      seedCipher: 'test',
      lastStep: 1,
      backups: [],
    },
  })
  const viewer = await client.member.create({
    data: {
      identityHash: random(),
      provider: 'google',
      label: 'brand',
      seedCipher: 'test',
      lastStep: 1,
      backups: [],
    },
  })
  const offer = { currency: 'CNY', net: 30000, format: 'THREAD' } as const
  const store = await client.creatorStore.create({
    data: {
      memberId: owner.id,
      handle: 'secret_handle',
      sampleUrl: 'https://x.com/secret_handle/status/123',
      topics: '独立开发',
      intro: '测试软件和独立开发者工具',
      offers: [offer, { currency: 'USD', net: 30000, format: 'VIDEO' }],
      availableOn: new Date(dateOf()),
      through: new Date(rightsUntil),
    },
  })
  const key = storeKey(store.id)
  const read = () => catalog(undefined, viewer.id)
  assert.equal((await read()).length, 0)
  await reviewStore({ action: 'approveStore', id: store.id, checked: true, version: 1 })
  const cards = await read()
  assert.equal(cards.length, 1)
  assert.equal((await catalog()).length, 0)
  const first = cards[0]
  assert.equal(first.publicId, key)
  assert.equal(first.own, false)
  assert.equal(first.store?.rates[0].gross, 36000)
  assert.equal(first.price?.minUsd, 53.68)
  assert.equal(first.price?.maxUsd, 360)
  assert.equal(filterCards(cards, { niche: ['INDIE_HACKER'], minPrice: 55, maxPrice: 100 }).length, 0)
  assert.equal(filterCards(cards, { niche: ['INDIE_HACKER'], maxPrice: 54 }).length, 1)
  assert.doesNotMatch(
    JSON.stringify(cards),
    /secret_handle|memberId|sampleUrl|reviewNote|https:|identityHash|verifiedPrice/,
  )
  const mine = (await catalog([key], owner.id))[0]
  assert.equal(mine.own, true)
  assert(!cartEligible(mine))
  const input = { description: '面向独立开发者的自动化工具，寻找合作', budgetUsd: 54, cartIds: [] }
  const match = await selectDirect(input, cards, features(), undefined, viewer.id)
  assert.equal(match.ranked[0].format, 'THREAD')
  assert(!match.ranked[0].reason.includes('视频'))
  assert.equal(match.suggestedIds.length, 0)
  assert.equal(
    (await selectDirect({ ...input, budgetUsd: 53 }, cards, features(), undefined, viewer.id)).ranked
      .length,
    0,
  )
  const calls: string[] = []
  const model = fakeModel((s) => {
    calls.push(s)
    return { summary: 'product', niches: ['INDIE_HACKER'], sellingPoints: ['product'] }
  })
  const local = await selectDirect(input, cards, { ...features(), claude: true }, model, viewer.id)
  assert.equal(local.ranked[0].creator.publicId, key)
  assert.equal(calls.length, 1)
  assert(!calls[0].includes(store.intro))
  assert(!calls[0].includes(key))
  const token = random()
  await client.betaSession.create({
    data: { memberId: viewer.id, tokenHash: digest(token), expiresAt: new Date(Date.now() + day) },
  })
  const origin = process.env.APP_ORIGIN!
  const req = new NextRequest(origin + '/api/creators', {
    headers: { host: new URL(origin).host, cookie: betaCookie() + '=' + token },
  })
  assert.equal((await list(req)).status, 200)
  const listings = await desk(
    { role: 'brand', id: viewer.id, provider: 'google' },
    'csrf',
    1,
    1,
    undefined,
    { store: store.id },
  )
  assert.equal(listings.listings[0].id, store.id)
  assert.equal(await client.exposure.count({ where: { memberId: viewer.id } }), 1)
  await assert.rejects(
    place(owner.id, {
      action: 'place',
      terms: 'platform-v2',
      storeId: store.id,
      version: 2,
      offer,
      expectedGross: 36000,
      scheduled: dateOf(),
      requestKey: randomUUID(),
      simulation: true,
      brief: '本人不可下单的模拟测试',
      brand: 'demo',
    }),
    { code: 'SELF_ORDER' },
  )
  const direct = await register(
    intake.parse({
      source: 'DIRECT',
      name: 'Private',
      reference: 'reference',
      rightsUntil,
      approved: true,
      lang: 'zh',
      niche: 'INDIE_HACKER',
      style: '深度测评',
      publicPriceUsd: 500,
    }),
  )
  await client.creator.update({ where: { id: direct.id }, data: { isActive: true } })
  assert.equal((await read()).length, 2)
  await client.stripeRecipient.create({
    data: { memberId: owner.id, creatorId: direct.id, handle: store.handle, platform: 'test' },
  })
  const linked = await read()
  assert.equal(linked.length, 1)
  assert.equal(linked[0].alternateStoreId, store.id)
  const options = await catalog(undefined, viewer.id, true)
  assert.equal(filterCards(options, {}).length, 1)
  assert.equal(filterCards(options, { maxPrice: 60 })[0].publicId, key)
  assert.equal(
    (await selectDirect(input, options, features(), undefined, viewer.id)).ranked[0].creator.publicId,
    key,
  )
  const self = (await catalog(undefined, owner.id))[0]
  assert.equal(self.own, true)
  assert(!cartEligible(self))
  const ownToken = random()
  await client.betaSession.create({
    data: { memberId: owner.id, tokenHash: digest(ownToken), expiresAt: new Date(Date.now() + day) },
  })
  const order = async (publicId: string) =>
    submit(
      new NextRequest(origin + '/api/campaigns', {
        method: 'POST',
        headers: {
          origin,
          host: new URL(origin).host,
          'content-type': 'application/json',
          cookie: betaCookie() + '=' + ownToken,
          'idempotency-key': randomUUID(),
        },
        body: JSON.stringify({
          description: input.description,
          contactEmail: 'sample@example.invalid',
          brandName: 'QA',
          targetBudgetUsd: 1000,
          items: [{ publicId, version: self.version }],
        }),
      }),
    )
  assert.equal((await (await order(self.publicId)).json()).error.code, 'SELF_ORDER')
  assert.equal((await (await order(key)).json()).error.code, 'SELF_SERVICE_ONLY')
  assert.equal(await client.campaignOrder.count(), 0)
  assert.equal(await client.smallOrder.count(), 0)
  await client.creator.update({ where: { id: direct.id }, data: { isActive: false } })
  for (const change of [
    { listed: false },
    { through: new Date(dateOf(Date.now() - day)) },
    { listed: false, reviewStatus: 'pending' },
    { listed: false, reviewStatus: 'returned' },
  ]) {
    await client.creatorStore.update({
      where: { id: store.id },
      data: { listed: true, through: new Date(rightsUntil), reviewStatus: 'approved', ...change },
    })
    assert.equal((await read()).length, 0)
    assert.equal((await selectDirect(input, cards, features(), undefined, viewer.id)).ranked.length, 0)
  }
  await client.creatorStore.update({
    where: { id: store.id },
    data: { listed: true, reviewStatus: 'approved' },
  })
  await client.member.update({ where: { id: owner.id }, data: { disabledAt: new Date() } })
  assert.equal((await read()).length, 0)
})
