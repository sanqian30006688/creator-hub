import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { TOTP } from 'otpauth'
import { db } from '../src/server/db'
import { dateOf, day } from '../src/domain/deals'
import type { Inbox } from '../src/domain/notices'
import type { Desk, ReviewPage } from '../src/contracts/deals'

type Admin = (path: string, body?: object, status?: number) => Promise<unknown>
export async function dealJourney(admin: Admin) {
  const origin = process.env.APP_ORIGIN!
  assert.match(new URL(process.env.DATABASE_URL!).pathname, /^\/hub_demo_test_[a-f0-9]{12}$/)
  async function member(label: string) {
    const cookies = new Map<string, string>()
    let csrf = ''
    async function request(path: string, body?: object, status = 200, token = csrf) {
      const res = await fetch(origin + '/api/' + path, {
        method: body ? 'POST' : 'GET',
        redirect: 'error',
        body: body ? JSON.stringify(body) : undefined,
        headers: {
          origin,
          'content-type': 'application/json',
          cookie: [...cookies.values()].join('; '),
          'x-csrf': token,
        },
      })
      const value = await res.json()
      assert.equal(
        res.status,
        status,
        label +
          ' ' +
          path +
          ' ' +
          String(value.error?.message ?? '') +
          ' ' +
          String(value.error?.fields ?? ''),
      )
      for (const s of res.headers.getSetCookie()) {
        const pair = s.split(';')[0]
        cookies.set(pair.split('=')[0], pair)
      }
      return value.data
    }
    const post = (data: object, status = 200) => request('deals', data, status)
    const get = async (role = 'brand'): Promise<Desk> => request('deals?role=' + role)
    await request('deals/inbox', undefined, 401)
    await request('deals?role=brand', undefined, 401)
    const invite = (await admin('admin/console', { kind: 'invite', days: 1, label })) as {
      token: string
    }
    const challenge = await request('login/local', { token: invite.token })
    await request('login/confirm', { code: new TOTP({ secret: challenge.seed }).generate() })
    await post({ action: 'pause', version: 1 }, 403)
    await request('deals/inbox', { id: 'abc' }, 403)
    csrf = (await get()).csrf
    await request('admin/deals/inbox', undefined, 401)
    const notices = async (view = 'all'): Promise<Inbox> => request('deals/inbox?view=' + view)
    const mark = (value: object, status = 200) => request('deals/inbox', value, status)
    await request('admin/deals', undefined, 401)
    await request('deals?role=operator', undefined, 422)
    return { get, post, request, notices, mark }
  }
  const seller = await member('creator'),
    buyer = await member('buyer'),
    other = await member('other')
  const cny = { currency: 'CNY', format: 'POST', net: 30000 }
  const usd = { currency: 'USD', format: 'VIDEO', net: 5000 }
  const listing = {
    action: 'list',
    terms: 'platform-v2',
    version: 0,
    consent: true,
    topics: 'AI 编程',
    handle: 'sample_test',
    sampleUrl: 'https://x.com/Sample_test/status/123?s=20',
    intro: '分享开源工具和开发实测',
    availableOn: dateOf(),
    through: dateOf(Date.now() + 9 * day),
    offers: [cny, usd],
  }
  await other.post({ ...listing, consent: false }, 422)
  await other.post({ ...listing, terms: undefined }, 422)
  await other.post({ ...listing, sampleUrl: 'https://x.com/not_me/status/123' }, 422)
  await other.post({ ...listing, reviewStatus: 'approved' }, 422)
  await seller.post(listing)
  const route = 'admin/deals/reviews'
  await seller.request(route, undefined, 401)
  const pending = (await seller.get('creator')).store!
  assert.equal(pending.sampleUrl, 'https://x.com/sample_test/status/123')
  assert.equal((await buyer.get()).listings.length, 0)
  const approve = { action: 'approveStore', id: pending.id, version: pending.version, checked: true }
  await seller.request(route, approve, 401)
  await seller.post(approve, 422)
  assert.equal(((await admin(route)) as ReviewPage).items[0].handle, listing.handle)
  await admin(route, { ...approve, checked: false }, 422)
  await admin(route, {
    action: 'returnStore',
    id: pending.id,
    version: pending.version,
    note: '请补充受众说明',
  })
  await admin(route, approve, 409)
  const returned = (await seller.get('creator')).store!
  assert.equal(returned.reviewNote, '请补充受众说明')
  assert.equal(returned.reviewStatus, 'returned')
  assert.equal((await buyer.get()).listings.length, 0)
  await seller.post({
    ...listing,
    topics: '旅行户外',
    intro: '分享徒步路线和户外用品实测',
    version: returned.version,
  })
  const resubmitted = (await seller.get('creator')).store!
  await admin(route, { ...approve, version: resubmitted.version })
  const search = async (topic: string, keyword: string) =>
    (await buyer.request('deals?role=brand&' + new URLSearchParams({ topic, keyword }))) as Desk
  assert.equal((await search('旅行户外', '徒步')).listings.length, 1)
  assert.equal((await search('游戏电竞', '徒步')).listings.length, 0)
  assert.equal((await search('旅行户外', '咖啡')).listings.length, 0)
  await buyer.request('deals?role=brand&topic=invalid', undefined, 422)
  const market = await buyer.get(),
    store = market.listings[0]
  assert.doesNotMatch(
    JSON.stringify(market),
    /sample_test|memberId|identityHash|requestKey|proof|verifiedPrice/,
  )
  assert.equal((await seller.get()).listings[0].own, true)
  assert.equal(store.own, false)
  const cardId = 'store_' + store.id
  const result = await seller.request('creators/' + cardId)
  assert.equal(result.own, true)
  assert.equal(result.profile, '分享徒步路线和户外用品实测')
  assert.equal((await buyer.request('creators/' + cardId)).own, false)
  const list = await buyer.request('creators?niche=TRAVEL')
  assert(list.items.some((c: { publicId: string }) => c.publicId === cardId))
  assert.doesNotMatch(JSON.stringify(result), /sample_test|memberId|sampleUrl|reviewNote|identityHash/)
  const focused = await buyer.request('deals?role=brand&store=' + store.id)
  assert.equal(focused.listings[0].id, store.id)
  const matched = await buyer.request('ai/match', {
    description: '邀请徒步旅行领域的达人介绍我们的户外睡袋',
    niches: ['TRAVEL'],
    budgetUsd: 200,
  })
  assert(matched.ranked.some((r: { creator: { publicId: string } }) => r.creator.publicId === cardId))
  assert(!matched.suggestedIds.includes(cardId))
  await seller.request(
    'ai/match',
    { description: '邀请徒步旅行领域的达人介绍我们的户外睡袋', cartIds: [cardId], budgetUsd: 200 },
    409,
  )

  const place = {
    action: 'place',
    terms: 'platform-v2',
    version: store.version,
    requestKey: randomUUID(),
    simulation: true,
    storeId: store.id,
    brand: 'Tiny App',
    brief: '测试编程工具，请在发布时附上合作披露。',
    offer: cny,
    expectedGross: 36000,
    scheduled: dateOf(),
  }
  await buyer.post({ ...place, terms: undefined }, 422)
  await seller.post(place, 409)
  await buyer.post({ ...place, offer: { ...cny, net: 20_000 } }, 409)
  await buyer.post({ ...place, fee: 0 }, 422)
  await buyer.post({ ...place, terms: 'platform-v1' }, 422)
  await buyer.post({ ...place, expectedGross: 30000 }, 409)
  await buyer.post({ ...place, offer: { ...cny, gross: 36000 } }, 422)
  const [a, b] = await Promise.all([buyer.post(place, 201), buyer.post(place, 201)])
  assert.equal(a.id, b.id)
  const id = a.id
  await seller.post({ action: 'accept', id, version: 1 }, 422)
  const invitations = await seller.notices('unread')
  assert.equal(invitations.unread, 1)
  const [invite] = invitations.items
  assert.equal(invite.kind, 'invite')
  assert.equal(invite.role, 'creator')
  assert.doesNotMatch(
    JSON.stringify(invitations),
    /sample_test|identityHash|Tiny App|brief|buyerId|handle|note/,
  )
  assert.equal((await buyer.notices()).unread, 0)
  assert.equal((await other.notices()).items.length, 0)
  assert.deepEqual((await seller.notices('count')).items, [])
  await buyer.mark({ id: invite.id }, 404)
  await seller.mark({ id: invite.id, role: 'operator' }, 422)
  await admin('admin/deals/inbox', { id: invite.id }, 404)
  assert.equal((await seller.mark({ id: invite.id })).updated, 1)
  assert.equal((await seller.mark({ id: invite.id })).updated, 0)
  assert.equal((await seller.notices('unread')).items.length, 0)
  const bill = 'orders/invoice?orderNo=' + invite.orderNo
  await seller.request(bill, undefined, 404)
  await other.request(bill, undefined, 404)
  const start = await buyer.request(bill)
  assert.equal(start.gross, 36000)
  assert.equal(start.currency, 'CNY')
  assert.equal(start.papers.length, 0)
  const form = {
    buyer: 'Test Buyer',
    buyerAddress: 'Test Square 123, Example City',
    acknowledged: true,
    revision: start.revision,
  }
  await buyer.request(bill, form, 403)
  await buyer.request(bill, { ...form, seller: 'Fake', gross: 1 }, 422, start.csrf)
  const [original, duplicate] = await Promise.all([
    buyer.request(bill, form, 200, start.csrf),
    buyer.request(bill, form, 200, start.csrf),
  ])
  assert.equal(original.papers[0].number, 'SAMPLE-' + invite.orderNo)
  assert.deepEqual(original, duplicate)
  assert.equal(original.papers.length, 1)
  assert.equal(original.papers[0].amount, 36000)
  assert.equal(original.billing.taxBps, null)
  assert.equal(original.billing.buyerRegion, 'unknown')
  await buyer.request(bill, { ...form, buyer: 'Different' }, 409, start.csrf)
  assert.doesNotMatch(
    JSON.stringify((await seller.get('creator')).orders),
    /Test Square|Test Buyer|SAMPLE-/,
  )
  const target = 'deals?role=creator&order=' + invite.orderNo
  assert.equal((await seller.request(target)).orders[0].id, id)
  assert.equal((await buyer.request(target)).orders.length, 0)
  assert.equal((await other.request('deals?role=brand&order=' + invite.orderNo)).orders.length, 0)
  assert.equal((await buyer.request('deals?role=brand&order=' + invite.orderNo)).listings.length, 0)
  await seller.request('deals?role=creator&order=wrong', undefined, 422)
  await buyer.post({ ...place, brief: '同键不同的下单内容应当失败' }, 409)
  assert.equal((await buyer.get()).orders.length, 1)
  await other.post({ action: 'accept', terms: 'platform-v2', id, version: 1 }, 404)
  await buyer.post({ action: 'accept', terms: 'platform-v2', id, version: 1 }, 409)
  const overlapping = await other.post({ ...place, requestKey: randomUUID() }, 201)
  assert.equal((await seller.mark({ through: invitations.through })).updated, 0)
  assert.equal((await seller.notices('unread')).unread, 1)
  await seller.post({ ...listing, version: store.version, offers: [{ ...cny, net: 40000 }, usd] })
  assert.equal((await buyer.get()).listings.length, 0)
  await seller.post({ action: 'accept', terms: 'platform-v2', id, version: 1 }, 409)
  await admin(route, { ...approve, version: store.version + 1 })
  await buyer.post({ ...place, requestKey: randomUUID(), scheduled: dateOf(Date.now() + day) }, 409)
  await seller.post({ action: 'accept', terms: 'platform-v2', id, version: 1 })
  assert.equal((await other.get()).orders.find((x) => x.id === overlapping.id)?.refunded, 36000)
  await seller.post({ action: 'accept', terms: 'platform-v2', id, version: 1 }, 409)
  const [frozen] = (await buyer.get()).orders
  assert.equal((await other.notices('unread')).items[0].kind, 'declined')
  assert.equal((await buyer.notices()).items[0].kind, 'accepted')
  assert.equal(frozen.gross, 36000)
  assert.equal(frozen.fee, 6000)
  assert.equal((await seller.get('creator')).totals[0].due, 30000)
  await seller.post({ action: 'submit', id, version: 2, note: '第一稿，介绍产品的使用方法。' })
  const draftBox = await buyer.notices()
  assert.equal(draftBox.items[0].kind, 'review')
  assert.equal(draftBox.unread, 2)
  assert.equal((await buyer.mark({ through: draftBox.through })).updated, 2)
  const future = await db().smallNotice.findFirstOrThrow({ where: { orderId: id, kind: 'reviewDue' } })
  assert.equal(future.readAt, null)
  await buyer.mark({ id: future.id }, 404)
  await buyer.post({ action: 'revise', id, version: 3, note: '请再加入一个例子。' })
  assert.equal(await db().smallNotice.count({ where: { id: future.id } }), 0)
  assert.equal((await seller.notices('unread')).items[0].kind, 'changes')
  await seller.post({ action: 'submit', id, version: 4, note: '第二稿，已加入代码示例。' })
  await buyer.post({ action: 'approve', id, version: 5 })
  await seller.post({ action: 'publish', id, version: 6, note: 'https://x.com/someone/status/23' }, 409)
  await seller.post({ action: 'publish', id, version: 6, note: 'https://x.com/sample_test/status/23' })
  assert.deepEqual(
    (await buyer.notices('unread')).items.map((n) => n.kind),
    ['published'],
  )
  await db().smallNotice.updateMany({
    where: { orderId: id, kind: 'firstDue' },
    data: { availableAt: new Date() },
  })
  assert.equal((await buyer.notices('unread')).items[0].kind, 'firstDue')
  assert.equal((await buyer.get()).orders[0].paid, 0)
  await buyer.post({ action: 'first', id, version: 7, note: 'early' }, 409)
  await db().smallOrder.update({ where: { id }, data: { publishedAt: new Date(Date.now() - day) } })
  await buyer.post({ action: 'first', id, version: 7, note: 'visible 24 hours' })
  assert.equal((await buyer.get()).orders[0].paid, 24000)
  await seller.post({ action: 'report', id, version: 8, note: 'early' }, 409)
  await db().smallOrder.update({ where: { id }, data: { publishedAt: new Date(Date.now() - 7 * day) } })
  await seller.post({ action: 'report', id, version: 8, note: '7 天曝光 1234，收藏 10 次。' })
  await buyer.post({ action: 'finish', id, version: 9, note: 'report accepted' })
  assert.equal((await seller.get('creator')).totals[0].paid, 30000)
  await seller.post({ action: 'open', id, version: 10, note: 'appeal after delivery' })
  assert.equal((await seller.get('creator')).totals[0].frozen, 30000)
  await seller.post({ action: 'reply', id, version: 11, note: 'respond to self' }, 409)
  const opsBox = async () => (await admin('admin/deals/inbox?view=unread')) as Inbox
  const ops = (await opsBox()).items
  assert.equal(ops.length, 1)
  assert.equal(ops[0].kind, 'investigate')
  assert.equal(ops[0].role, 'operator')
  assert.equal((await buyer.notices('unread')).items[0].kind, 'disputed')
  await seller.mark({ id: ops[0].id }, 404)
  await admin('admin/deals/inbox', { id: ops[0].id })
  assert.equal((await opsBox()).unread, 0)
  assert.equal(((await admin('admin/deals?order=' + invite.orderNo)) as Desk).orders[0].id, id)
  const propose = { action: 'propose', id, version: 11, note: 'settle for partial delivery', rate: 30 }
  await seller.post(propose, 422)
  await admin('admin/deals', propose, 409)
  await buyer.post({ action: 'reply', id, version: 11, note: 'brand response' })
  assert.equal((await opsBox()).items[0].kind, 'assess')
  assert.equal(await db().smallNotice.count({ where: { orderId: id, kind: 'noReply' } }), 0)
  await admin('admin/deals', { ...propose, version: 12 })
  await seller.post({ action: 'appeal', id, version: 13, note: 'additional evidence' })
  await admin('admin/deals', { ...propose, version: 14, rate: 80 })
  await admin('admin/deals', { action: 'resolve', id, version: 15, note: 'accepted by both' })
  assert.equal((await opsBox()).unread, 0)
  assert.equal((await buyer.notices('unread')).items[0].kind, 'resolved')
  assert.equal((await seller.notices('unread')).items[0].kind, 'resolved')
  const final = (await buyer.get()).orders[0]
  assert.equal(final.stage, 'resolved')
  assert.equal(final.paid, 24000)
  assert.equal(final.refunded, 7200)
  assert.equal(final.events.at(-1)?.paidDelta, -6000)
  assert.equal(final.events.length, final.version)
  const usdOrder = {
    ...place,
    version: store.version + 2,
    scheduled: dateOf(Date.now() + day),
    requestKey: randomUUID(),
    offer: usd,
    expectedGross: 6000,
  }
  const dollar = await buyer.post(usdOrder, 201)
  await buyer.post({ action: 'cancel', id: dollar.id, version: 1 })
  const second = await buyer.post({ ...usdOrder, requestKey: randomUUID() }, 201)
  await seller.post({ action: 'decline', id: second.id, version: 1, note: 'no time for video' })
  assert.equal((await buyer.get()).orders[0].refunded, 6000)
  const another = { ...usdOrder, requestKey: randomUUID() }
  const third = await buyer.post(another, 201)
  await seller.post({ action: 'accept', terms: 'platform-v2', id: third.id, version: 1 })
  assert.deepEqual(
    (await seller.get('creator')).totals.map((t) => [t.currency, t.paid, t.due]),
    [
      ['CNY', 24000, 0],
      ['USD', 0, 5000],
    ],
  )
  await seller.post({ action: 'pause', version: store.version + 2 })
  assert.equal((await buyer.get()).listings.length, 0)
  assert.equal((await other.get()).orders.length, 1)
  assert.equal(((await admin('admin/deals')) as Desk).orders.length, 5)
}
