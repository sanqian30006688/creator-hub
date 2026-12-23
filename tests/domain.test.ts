import { test } from 'node:test'
import assert from 'node:assert/strict'
import { day, estimate, median, audit, quote, range, score, type Reply } from '../src/domain/metrics'
import { fixture } from '../src/adapters/fixtures'
import { assetsForTest } from './helpers'
import { suggest, filterCards, total } from '../src/domain/catalog'
import { orderRequest, matchRequest } from '../src/contracts/http'
import { available, itemActions } from '../src/domain/orders'
import { niches } from '../src/domain/metrics'
import { topics, storeTopic } from '../src/contracts/deals'
import { filters } from '../src/contracts/http'
import { Niche } from '../src/generated/prisma/enums'
import { ContentAudit, Ranking } from '../src/contracts/ai'
test('Imported numeric and alphanumeric hashes use the same fallback sample size', () => {
  for (const id of ['D0000001', 'D1234568', 'DABC1234', 'D92E1234'])
    assert.equal(fixture(id, Date.now()).samples.length, 11)
})
const now = Date.parse('2026-12-12T12:00:00Z')
test('T02 median, density and price example', () => {
  const { metrics: m, estimated } = fixture('C01', now)
  assert.equal(m.trueMedianViews, 10000)
  assert.equal(m.bookmarkRate, 0.01)
  assert.equal(m.adDensityRatio, 2 / 13)
  assert.equal(m.realEngagementScore, 80)
  assert.deepEqual(estimated, { minUsd: 387, maxUsd: 569, source: 'ESTIMATED' })
  assert.equal(median([4, 5, 1, 3, 2]), 3)
  assert.equal(median([4, 5, 6, 1, 3, 2]), 4)
  assert.equal(median([1, 2, 3, 4]), null)
})
test('T02 count thresholds, missing data, sample overlap and expiry', () => {
  const f = (id: string) => fixture(id, now)
  assert.equal(f('C04').metrics.trueMedianViews, null)
  assert.equal(f('C05').estimated, null)
  assert.equal(f('C05').metrics.realEngagementScore, null)
  assert.equal(f('C06').metrics.bookmarkRate, null)
  assert.equal(f('C06').estimated, null)
  const small = { ...f('C06').metrics, trueMedianViews: 500, realEngagementScore: null }
  assert.deepEqual(estimate(small, ['TECH']), { minUsd: 8, maxUsd: 11, source: 'ESTIMATED' })
  assert.deepEqual(estimate(small, ['AI_CODING']), { minUsd: 15, maxUsd: 22, source: 'ESTIMATED' })
  assert.equal(estimate({ ...small, trueMedianViews: 1 }, ['TECH']), null)
  assert.equal(quote(128, null, now, f('C06').estimated)?.minUsd, 128)
  const c = f('C07').metrics
  assert.equal(c.observedCount, 11)
  assert.equal(c.adDensityRatio, 1 / 11)
  assert.equal(c.baitTweetRatio, 1 / 11)
  assert.equal(c.viewSampleSize, 10)
  assert.equal(f('C08').metrics.realEngagementScore, null)
  assert.deepEqual(quote(800, now, now, null), null)
  assert.equal(quote(800, now + 1, now, null)?.maxUsd, 800)
  const a = f('C01')
  a.samples[0].metricsAt = now - 2 * day
  a.samples[1].saves = null
  const recalculated = audit(a.samples, a.replies, now, a.sampledAt)
  assert.equal(recalculated.viewSampleSize, 9)
  assert.equal(recalculated.bookmarkCount, 8)
  assert.equal(recalculated.realEngagementScore, null)
  assert.equal(score(Array.from({ length: 10 }, () => ({ quality: 'M', postId: '1' }) as Reply)), 50)
})
test('T02 price deltas use inclusive boundaries and only known values', () => {
  const m = fixture('C01', now).metrics
  const max = (s: number | null, b: number | null = 0.005) =>
    estimate({ ...m, realEngagementScore: s, bookmarkRate: b }, ['AI_CODING', 'AI_MEDIA'])!.maxUsd
  assert.deepEqual(
    [44, 45, 75, 76].map((s) => max(s)),
    [306, 438, 438, 525],
  )
  assert.deepEqual(
    [0.0019, 0.002, 0.01, null].map((b) => max(null, b)),
    [394, 438, 481, 438],
  )
})
test('T05 budget plan, price intersection, de-duplication', () => {
  const cards = assetsForTest()
  const result = suggest(1000, [], cards)
  assert.deepEqual(result, { suggestedIds: ['C01', 'C02'], remainingUsd: 131 })
  assert.deepEqual(suggest(1000, [cards[1]], cards), { suggestedIds: ['C01'], remainingUsd: 131 })
  assert.deepEqual(total(cards.slice(0, 2)), {
    min: 687,
    max: 869,
    unknown: 0,
    coverage: 2,
    views: 18000,
  })
  assert.equal(suggest(1000, [{ ...cards[0], price: null }], cards).remainingUsd, null)
  assert.equal(filterCards(cards, { minPrice: 400, maxPrice: 440 }).length, 1)
  assert.deepEqual(
    filterCards(cards, { niche: ['AI_AGENTS', 'AI_CODING'], minViews: 11000 }).map((r) => r.publicId),
    ['C03'],
  )
})
test('Cart distinguishes missing exposure from a measured zero and shows fixed prices once', () => {
  const [card] = assetsForTest()
  const missing = { ...card, trueMedianViews: null }
  assert.equal(total([missing]).views, null)
  const measured = total([missing, { ...card, trueMedianViews: 0 }])
  assert.equal(measured.coverage, 1)
  assert.equal(measured.views, 0)
  assert.equal(total([card, missing]).views, card.trueMedianViews)
  assert.equal(range({ minUsd: 750, maxUsd: 750 }), '$750')
  assert.equal(range({ minUsd: 687, maxUsd: 869 }), '$687 – $869')
  assert.equal(range(null), '待询价')
})
test('discovery shares the full taxonomy with storage, profile, filtering and content audit', () => {
  assert.deepEqual(Object.keys(niches).sort(), Object.keys(Niche).sort())
  assert.equal(new Set(topics).size, Object.keys(niches).length)
  for (const label of ['智能体', 'AI 编程', '旅行户外', '美食餐饮', '运动健身', '其他领域'])
    assert.equal(storeTopic.parse(label), label)
  for (const tag of Object.keys(niches)) {
    assert.equal(filters.safeParse({ niche: [tag] }).success, true)
    assert.equal(ContentAudit.shape.niches.safeParse([tag]).success, true)
  }
  assert.equal(storeTopic.safeParse('https://x.com').success, false)
  const rows = assetsForTest().slice(0, 2)
  assert.equal(rows.length, 2)
  assert.equal(
    filterCards(
      [
        { ...rows[0], niches: ['TRAVEL'] },
        { ...rows[1], niches: ['FOOD'] },
      ],
      { niche: ['FOOD'] },
    )[0].publicId,
    rows[1].publicId,
  )
})
test('T11 schemas reject unexpected fields and formats', () => {
  assert.equal(
    ContentAudit.safeParse({
      posts: [],
      niches: ['UNKNOWN_TAG'],
      contentStyle: null,
      bestForProducts: [],
      audienceSummary: null,
    }).success,
    false,
  )
  assert.equal(Ranking.safeParse({ ranked: [], cost: 123 }).success, false)
})
test('T12 input consistency, direct URL limits and totals', () => {
  for (const url of [
    'http://example.org',
    'https://127.0.0.1',
    'https://u:p@example.org',
    'https://localhost/',
    'https://[::1]',
  ])
    assert.equal(matchRequest.safeParse({ budgetUsd: 10, productUrl: url }).success, false)
  assert.equal(
    matchRequest.safeParse({ budgetUsd: 1000, productUrl: 'https://example.com' }).success,
    true,
  )
  assert.equal(matchRequest.safeParse({ budgetUsd: 1000 }).success, false)
  assert.equal(orderRequest.safeParse({ items: [], publicPriceUsd: 1 }).success, false)
})
test('T13/T14 transitions exclude premature publication, held and completed orders', () => {
  assert.deepEqual(itemActions('QUOTING', 'CONFIRMED'), ['schedule', 'drop'])
  assert.deepEqual(itemActions('PAID', 'CONFIRMED'), ['schedule', 'publish'])
  assert.deepEqual(available('PAID', true), ['resume', 'refund'])
  assert.deepEqual(available('COMPLETED', false), [])
})
import { takePage, eligibleForRefresh, directReplies, validateEvidence } from '../src/domain/sync'
test('T08 resumable cursors, large IDs, duplicate pages and maturation', () => {
  const before = '1000000000000000001',
    latest = '1000000000000000003'
  const one = takePage(
    { since: before, highest: null, next: null },
    { data: [latest, latest].map((id) => ({ id, createdAt: now })), next: 'more' },
  )
  assert.equal(one.rows.length, 1)
  assert.equal(one.cursor.since, before)
  const restored = JSON.parse(JSON.stringify(one.cursor))
  const two = takePage(restored, { data: [{ id: '1000000000000000002', createdAt: now }], next: null })
  assert.equal(two.cursor.since, latest)
  assert.equal(takePage(two.cursor, { data: [], next: null }).cursor.since, latest)
  assert.equal(eligibleForRefresh(now - day, null, now), false)
  assert.equal(eligibleForRefresh(now - 2 * day, now - day, now), true)
  assert.equal(eligibleForRefresh(now - 2 * day, now, now), false)
})
test('T09 filter authors and nested replies, preserve equal text with different IDs', () => {
  const records = ['a', 'a', 'b', 'c', 'd'].map((id, i) => ({
    id,
    createdAt: now,
    text: 'same',
    parentId: i === 4 ? 'child' : 'root',
    authorId: i === 3 ? 'own' : 'reader',
  }))
  assert.deepEqual(
    directReplies('root', 'own', records).map((r) => r.id),
    ['a', 'b'],
  )
})
test('T11 reject unmatched IDs and fabricated excerpts', () => {
  const inputs = [{ id: 'p1', text: 'hello world' }]
  validateEvidence(inputs, [{ id: 'p1', evidence: 'hello' }])
  assert.throws(() => validateEvidence(inputs, [{ id: 'p1', evidence: 'invented' }]))
  assert.throws(() => validateEvidence(inputs, [{ id: 'p2', evidence: 'hello' }]))
})
