import 'dotenv/config'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { Tester, database } from './beta-fixture'
import { day, dateOf, type Currency, type Offer, type Stage, type Action } from '../src/domain/deals'
import type { Kind } from '../src/domain/notices'
import type { Desk, Deal, Store } from '../src/contracts/deals'
import { maintainDeals } from '../src/server/deal-orders'
import { digest } from '../src/server/http'

const ops = new Tester('operator', 'operations')
const brands = Array.from({ length: 3 }, (_, i) => new Tester('brand', 'Brand ' + (i + 1)))
const creators = Array.from({ length: 10 }, (_, i) => new Tester('creator', 'creator_' + (i + 1)))
// Independent fixtures and expected amounts in minor units. No production quote or payout helper.
const offers: Offer[] = [
  { currency: 'CNY', format: 'POST', net: 30000 },
  { currency: 'USD', format: 'VIDEO', net: 5000 },
  { currency: 'CNY', format: 'THREAD', net: 3100 },
  { currency: 'USD', format: 'POST', net: 700 },
]
const pricing = [0, 1, 0, 1, 2, 3, 0, 1, 0, 1, 0, 0, 1, 2, 3, 0, 1, 0, 1, 0]
const outcomesByStage: Partial<Record<Stage, Kind>> = {
  completed: 'settled',
  resolved: 'resolved',
  expired: 'expired',
  declined: 'declined',
  cancelled: 'cancelled',
}
const fees = [6000, 1000, 1900, 300]
const brief = '演示产品从安装到首次使用的步骤，明确标注合作。'
const draft = '测试稿件，请核对产品演示与合作标注。'
after(async () => {
  await database.$disconnect()
})

class Booking {
  version = 1
  readonly buyer: Tester
  readonly creator: Tester
  readonly offer: Offer
  readonly fee: number
  constructor(
    readonly seq: number,
    readonly id: string,
  ) {
    this.buyer = brands[(seq - 1) % 3]
    this.creator = creators[(seq - 1) % 10]
    this.offer = offers[pricing[seq - 1]]
    this.fee = fees[pricing[seq - 1]]
  }
  async step(who: Tester, action: Action, note?: string, rate?: number, expected = 200) {
    await who.request(
      who.route,
      {
        id: this.id,
        version: this.version,
        action,
        note,
        rate,
        ...(action === 'accept' ? { terms: 'platform-v2' } : {}),
      },
      expected,
    )
    if (expected === 200) this.version++
  }
  async order() {
    return database.smallOrder.findUniqueOrThrow({ where: { id: this.id } })
  }
  async approve() {
    const { buyer, creator } = this
    if (this.version === 1) await this.step(creator, 'accept')
    await this.step(creator, 'submit', draft)
    if (this.seq === 2) {
      await this.step(buyer, 'revise', '请补充一处功能说明。')
      await this.step(creator, 'submit', draft + '已补充功能说明。')
    }
    await this.step(buyer, 'approve')
  }
  async deliver() {
    await this.approve()
    await this.step(
      this.creator,
      'publish',
      'https://x.com/' + this.creator.label + '/status/' + (10000 + this.seq),
    )
    if (this.seq === 8) return
    if (this.seq === 2) await this.step(this.buyer, 'first', '尚未满一天。', undefined, 409)
    await this.age('publishedAt', day)
    await this.step(this.buyer, 'first', '核对定稿，确认连续可见。')
    if (this.seq === 7) return
    await this.age('publishedAt', 7 * day)
    await this.step(this.creator, 'report', '留存七日，汇总演示数据。')
    await this.step(this.buyer, 'finish', '报告确认，模拟结清。')
  }
  // Time travel is confined to this runner's random, disposable database.
  async age(field: 'publishedAt' | 'openedAt', ms: number) {
    await database.smallOrder.update({
      where: { id: this.id },
      data: { [field]: new Date(Date.now() - ms - 1000) },
    })
  }
  async dispute(rate: 0 | 30 | 80) {
    const byCreator = this.seq === 3 || this.seq === 17
    const author = byCreator ? this.creator : this.buyer
    const respondent = byCreator ? this.buyer : this.creator
    await this.step(author, 'open', '测试争议，申请核实交付范围。')
    const frozen = (await this.creator.desk()).totals.find((t) => t.currency === this.offer.currency)
    assert.equal(frozen?.frozen, this.offer.net)
    if (this.seq === 8) {
      await this.step(ops, 'propose', '尚未收到答辩。', rate, 409)
      await this.age('openedAt', 2 * day)
      await database.smallNotice.updateMany({
        where: { orderId: this.id, kind: 'noReply' },
        data: { availableAt: new Date() },
      })
      await maintainDeals()
      assert.equal((await this.order()).stage, 'disputed')
      const overdue = await this.order()
      assert.equal(overdue.paid, 0)
      assert(
        (await ops.inbox()).some(
          (n) => n.orderNo === overdue.orderNo && n.kind === 'noReply' && !n.read,
        ),
      )
    } else await this.step(respondent, 'reply', '已提交本次模拟的履约证据。')
    if (this.seq === 3) {
      await this.step(ops, 'propose', '先按定稿进度提出方案。', 30)
      await this.step(creators[8], 'appeal', '无关账号不能复核。', undefined, 404)
      await this.step(author, 'appeal', '补充已保留超过一天的记录。')
      await this.step(ops, 'resolve', '未重新提出方案。', undefined, 409)
    }
    await this.step(ops, 'propose', '依据参与方材料提出模拟比例。', rate)
    if (this.seq === 3) {
      await this.step(author, 'appeal', '再次申请同一复核。', undefined, 409)
      await this.step(respondent, 'appeal', '另一方重复复核。', undefined, 409)
    }
    await this.step(ops, 'resolve', '已记录双方意见，确认模拟裁定。')
    if (this.seq === 3) {
      await this.step(author, 'open', '终局后再次申诉。', undefined, 409)
      await this.step(ops, 'resolve', '尝试重复结算。', undefined, 409)
    }
  }
}

async function prepare() {
  await ops.login()
  await ops.control('inviteOnly', true)
  for (const user of [...brands, ...creators]) await user.login(ops)
  await Promise.all([ops.page('/admin/deals'), brands[0].page('/deals'), creators[0].page('/creator')])
  const today = dateOf()
  const stores: Store[] = []
  for (const user of creators) {
    await user.request('deals', {
      action: 'list',
      terms: 'platform-v2',
      handle: user.label,
      sampleUrl: 'https://x.com/' + user.label + '/status/101',
      consent: true,
      version: 0,
      topics: 'AI 编程',
      intro: '实测工具，分享效率提升经验。',
      availableOn: today,
      through: dateOf(Date.now() + 14 * day),
      offers,
    })
    const pending = (await user.desk()).store!
    assert(!pending.listed && pending.reviewStatus === 'pending')
    await ops.request('admin/deals/reviews', {
      action: 'approveStore',
      id: pending.id,
      version: pending.version,
      checked: true,
    })
    const { store } = await user.desk()
    assert(store?.listed && store.reviewStatus === 'approved')
    stores.push(store)
  }
  for (const user of brands) {
    const market = await user.desk()
    assert.equal(market.listings.length, 10)
    assert.doesNotMatch(
      JSON.stringify(market.listings),
      /creator_|handle|memberId|identityHash|requestKey|seedCipher/,
    )
  }
  const list: Booking[] = []
  for (let i = 0; i < pricing.length; i++) {
    const user = brands[i % 3],
      store = stores[i % 10]
    const order = {
      action: 'place',
      terms: 'platform-v2',
      storeId: store.id,
      version: store.version,
      brand: user.label,
      brief,
      offer: offers[pricing[i]],
      expectedGross: offers[pricing[i]].net + fees[pricing[i]],
      simulation: true,
      requestKey: randomUUID(),
      scheduled: i <= 10 ? dateOf() : dateOf(Date.now() + 2 * day),
    }
    const send = () => user.request<{ id: string }>('deals', order, 201)
    const [a, b] = i === 0 ? await Promise.all([send(), send()]) : [await send()]
    if (b) assert.equal(a.id, b.id)
    list.push(new Booking(i + 1, a.id))
  }
  assert.equal(await database.smallOrder.count(), 20)
  for (const creator of creators) {
    const items = await creator.inbox()
    assert.equal(items.filter((n) => !n.read && n.kind === 'invite').length, 2)
  }
  return list
}

async function exercise(list: Booking[]) {
  const [first, second] = [list[0], list[10]]
  const requests = [first, second].map((o) =>
    o.creator.request<{ ok: true } | undefined>(
      'deals',
      { action: 'accept', terms: 'platform-v2', id: o.id, version: 1 },
      [200, 409],
    ),
  )
  const result = await Promise.all(requests)
  assert.equal(result.filter(Boolean).length, 1)
  const [winner, loser] = result[0] ? [first, second] : [second, first]
  assert.equal((await winner.order()).stage, 'accepted')
  assert.equal((await loser.order()).refunded, 36000)
  winner.version = 2
  await winner.deliver()
  for (const o of list.slice(1, 10)) {
    await o.deliver()
    if (o.seq === 3 || o.seq === 8) await o.dispute(80)
    if (o.seq === 7) await o.dispute(0)
  }
  for (const o of list.slice(11)) {
    switch (o.seq) {
      case 12:
      case 16:
      case 18:
        await o.step(o.buyer, 'cancel')
        break
      case 13:
      case 19:
        await o.step(o.creator, 'decline', '当前排期不合适。')
        break
      case 14:
      case 20:
        await database.smallOrder.update({
          where: { id: o.id },
          data: { scheduled: new Date(dateOf(Date.now() - day)) },
        })
        break
      case 15:
        await o.approve()
        await o.dispute(30)
        break
      case 17:
        await o.step(o.creator, 'accept')
        await o.step(o.creator, 'submit', draft)
        await database.smallNotice.updateMany({
          where: { orderId: o.id, kind: 'reviewDue' },
          data: { availableAt: new Date() },
        })
        assert((await o.buyer.inbox()).some((n) => n.kind === 'reviewDue' && n.current))
        assert.equal((await o.order()).stage, 'draft')
        await o.dispute(0)
        break
    }
  }
  await Promise.all([maintainDeals(), maintainDeals()])
  return winner.seq
}

type Result = [stage: Stage, paid: number, refunded: number]
function expected(seq: number, winner: number): Result {
  if (seq === 1 || seq === 11) return winner === seq ? ['completed', 30000, 0] : ['declined', 0, 36000]
  const outcomes: Record<number, Result> = {
    2: ['completed', 5000, 0],
    3: ['resolved', 24000, 7200],
    4: ['completed', 5000, 0],
    5: ['completed', 3100, 0],
    6: ['completed', 700, 0],
    7: ['resolved', 0, 36000],
    8: ['resolved', 4000, 1200],
    9: ['completed', 30000, 0],
    10: ['completed', 5000, 0],
    12: ['cancelled', 0, 36000],
    13: ['declined', 0, 6000],
    14: ['expired', 0, 5000],
    15: ['resolved', 210, 700],
    16: ['cancelled', 0, 36000],
    17: ['resolved', 0, 6000],
    18: ['cancelled', 0, 36000],
    19: ['declined', 0, 6000],
    20: ['expired', 0, 36000],
  }
  return outcomes[seq]
}
function sum(rows: Deal[], currency: Currency) {
  const total = { gross: 0, paid: 0, refunded: 0, earned: 0 }
  for (const row of rows.filter((r) => r.currency === currency)) {
    total.gross += row.gross
    total.paid += row.paid
    total.refunded += row.refunded
    total.earned += row.gross - row.paid - row.refunded
  }
  return total
}
async function reconcile(list: Booking[], winner: number) {
  const all = await ops.orders()
  const byId = new Map(all.map((o) => [o.id, o]))
  assert.equal(all.length, 20)
  assert.equal(byId.size, 20)
  const stages: Record<string, number> = {}
  let reversals = 0
  for (const scenario of list) {
    const o = byId.get(scenario.id)!
    assert(o)
    const { seq, fee, offer } = scenario
    assert.deepEqual([o.stage, o.paid, o.refunded], expected(seq, winner), 'case ' + seq)
    assert.deepEqual([o.fee, o.gross, o.currency], [fee, offer.net + fee, offer.currency])
    assert.equal(o.events.length, o.version)
    assert.equal(o.events.filter((e) => e.action === 'place').length, 1)
    assert.equal(
      o.events.reduce((s, e) => s + e.paidDelta, 0),
      o.paid,
    )
    assert.equal(
      o.events.reduce((s, e) => s + e.refund, 0),
      o.refunded,
    )
    assert(o.gross >= o.paid + o.refunded)
    if (o.stage === 'resolved') assert.equal(o.events.filter((e) => e.action === 'resolve').length, 1)
    if (seq === 3) assert.equal(o.events.at(-1)?.paidDelta, -6000)
    if (seq === 7) assert.equal(o.events.at(-1)?.paidDelta, -24000)
    reversals += o.events.filter((e) => e.paidDelta < 0).length
    stages[o.stage] = (stages[o.stage] ?? 0) + 1
  }
  assert.equal(reversals, 2)
  assert.deepEqual(stages, { completed: 7, resolved: 5, cancelled: 3, declined: 3, expired: 2 })
  const CNY = sum(all, 'CNY'),
    USD = sum(all, 'USD')
  assert.deepEqual(CNY, { gross: 334000, paid: 87100, refunded: 228200, earned: 18700 })
  assert.deepEqual(USD, { gross: 44000, paid: 19910, refunded: 19900, earned: 4190 })
  for (const person of [...brands, ...creators, ops]) {
    const isCreator = person.role === 'creator'
    const assigned = list.filter((o) => person === ops || person === (isCreator ? o.creator : o.buyer))
    const desk = await person.desk()
    const visible = person === ops ? all : desk.orders
    assert.deepEqual(visible.map((o) => o.id).sort(), assigned.map((o) => o.id).sort(), person.label)
    for (const row of visible) assert.deepEqual(row, byId.get(row.id))
    if (isCreator) {
      assert.equal(desk.totals.length, 2)
      for (const t of desk.totals)
        assert.deepEqual([t.due, t.frozen, t.paid], [0, 0, sum(visible, t.currency).paid])
    }
    const inbox = await person.inbox()
    assert.equal(new Set(inbox.map((n) => n.id)).size, inbox.length)
    for (const n of inbox) {
      assert.equal(n.role, person.role)
      assert(visible.some((o) => o.orderNo === n.orderNo))
      if (n.task) assert(n.read && !n.current)
    }
    for (const row of visible) {
      const kind = outcomesByStage[row.stage]
      assert(kind)
      const recipient =
        row.stage === 'resolved' || row.stage === 'expired'
          ? person !== ops
          : row.stage === 'declined'
            ? person.role === 'brand'
            : isCreator
      if (recipient)
        assert.equal(inbox.filter((n) => n.orderNo === row.orderNo && n.kind === kind).length, 1)
    }
  }
  assert.equal(await database.smallNotice.count({ where: { task: true, readAt: null } }), 0)
  assert.equal(await database.serviceCall.count(), 0)
  assert.equal(await database.stripeCheckout.count(), 0)
  assert.equal(await database.stripeMove.count(), 0)
  return { stages, CNY, USD, reversals }
}

async function safeguards(list: Booking[]) {
  const [order] = list
  const { orderNo, version } = await order.order()
  const stranger = creators[9]
  const other = await stranger.request<Desk>('deals?role=creator&order=' + orderNo)
  assert.equal(other.orders.length, 0)
  await stranger.request('admin/deals', undefined, 401)
  const note = { action: 'open', id: order.id, version, note: '测试权限隔离。' }
  await stranger.request('deals', note, 404)
  await stranger.request('deals', note, 403, { 'x-csrf': '' })
  await stranger.request('deals', note, 403, { origin: 'https://example.invalid' })
  await ops.request('admin/deals', { action: 'resolve', id: order.id, version, note: '无令牌。' }, 403, {
    'x-csrf': '',
  })
  assert.equal((await order.order()).version, version)
  // Put only this synthetic member at its window limit, without sending a burst.
  const member = await database.member.findFirstOrThrow({ where: { label: stranger.label } })
  const bucket = Math.floor(Date.now() / 60000)
  for (const window of [bucket, bucket + 1]) {
    const id = digest(['deals:' + member.id + ':GET', window])
    await database.rateCounter.upsert({
      where: { id },
      update: { count: 40 },
      create: { id, count: 40, expiresAt: new Date((window + 1) * 60000) },
    })
  }
  await stranger.request('deals?role=creator', undefined, 429)
  await brands[0].desk()
  await ops.revoke(stranger)
  await stranger.request('deals/inbox', undefined, 401)
  assert.equal((await brands[0].desk()).listings.length, 9)
  await ops.control('freeze', true)
  await brands[0].request('deals?role=brand', undefined, 403)
  await creators[0].request('deals/inbox', undefined, 403)
  assert.equal(await database.betaSession.count(), 0)
  assert.equal((await ops.orders()).length, 20)
  await ops.control('freeze', false)
  await creators[0].request('deals/inbox', undefined, 401)
  assert.equal(await database.smallOrder.count(), 20)
}

test('closed beta · three brands, ten creators, one operator and twenty independent orders', async (t) => {
  assert.equal(await database.smallOrder.count(), 0)
  const bookings = await prepare()
  t.diagnostic('13 MFA member sessions and one operator enrolled, 10 offers published, 20 unique orders')
  const winner = await exercise(bookings)
  const result = await reconcile(bookings, winner)
  t.diagnostic(JSON.stringify(result))
  await safeguards(bookings)
  t.diagnostic('Visibility, role isolation, CSRF, rate, revoke and emergency stop checks passed')
})
