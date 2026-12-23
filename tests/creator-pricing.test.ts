import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { PriceInput } from '../src/components/deals/offers'
import {
  creatorTier,
  creatorRate,
  draftAmount,
  setDraftAmount,
  type RateDraft,
} from '../src/domain/creator-pricing'
import { quote } from '../src/domain/deals'

test('Creator guidance uses six non-overlapping bands with separate net prices by format', () => {
  for (const count of [null, 0, 499, NaN, Infinity, 1500.9]) assert.equal(creatorTier(count), null)
  for (const [from, through, ...ranges] of [
    [500, 999, [50, 100], [100, 200], [200, 400]],
    [1000, 4999, [100, 250], [200, 450], [400, 800]],
    [5000, 9999, [250, 500], [400, 800], [600, 1500]],
    [10000, 49999, [500, 1200], [800, 2000], [1500, 3500]],
    [50000, 99999, [1200, 2500], [2000, 4000], [3000, 6000]],
    [100000, 3000000, [2500, null], [4000, null], [6000, null]],
  ] as const) {
    const tier = creatorTier(from)!
    assert.equal(tier.from, from)
    assert.equal(creatorTier(through), tier)
    const formats = ['POST', 'THREAD', 'VIDEO'] as const
    formats.forEach((f, i) => {
      const [min, max] = ranges[i]
      assert.deepEqual(creatorRate(tier, f, 'CNY'), {
        min,
        max,
        suggested: max === null ? min : (min + max) / 2,
      })
      for (const currency of ['CNY', 'USD'] as const) {
        const rate = creatorRate(tier, f, currency)
        assert(rate.min <= rate.suggested)
        assert(rate.max === null ? rate.suggested === rate.min : rate.suggested <= rate.max)
        const net = rate.suggested * 100
        assert.equal(quote(currency, net)?.net, net)
      }
    })
  }
  assert.deepEqual(creatorRate(creatorTier(5000)!, 'POST', 'USD'), { min: 37, max: 75, suggested: 56 })
  assert.deepEqual(quote('CNY', 7500), { net: 7500, fee: 1900, gross: 9400 })
})
test('Draft amounts never cross currency or format, and returning restores the previous entry', () => {
  const original = setDraftAmount({ currency: 'CNY', format: 'POST', values: {} }, '300.23')
  for (const next of [{ currency: 'USD' }, { format: 'THREAD' }, { format: 'VIDEO' }] as const) {
    const switched = { ...original, ...next }
    assert.equal(draftAmount(switched), '')
    const custom = setDraftAmount(switched, '71')
    assert.equal(draftAmount(custom), '71')
    assert.equal(draftAmount({ ...custom, currency: 'CNY', format: 'POST' }), '300.23')
  }
})
test('Offers start blank and the recommendation leaves existing and custom prices untouched', () => {
  const row: RateDraft = { currency: 'CNY', format: 'POST', values: {} }
  const html = (row: RateDraft, n: number | null) =>
    renderToStaticMarkup(createElement(PriceInput, { row, tier: creatorTier(n), set: () => {} }))
  assert.match(html(row, 500), /value="".*推荐到手价.*¥50 – ¥100.*采用 ¥75/)
  assert.doesNotMatch(html(row, 500), /品牌参考合计|请输入正数/)
  assert.match(
    html(setDraftAmount(row, '300.00'), 500),
    /value="300.00".*采用 ¥75.*品牌参考合计.*¥360.00/,
  )
  assert.match(html(setDraftAmount(row, '75'), 500), /已采用 ¥75.*品牌参考合计.*¥94.00/)
  assert.match(html({ ...row, format: 'VIDEO' }, 100000), /¥6,000 起.*采用 ¥6,000/)
  assert.match(html({ ...row, currency: 'USD' }, 5000), /\$37 – \$75.*采用 \$56/)
  assert.doesNotMatch(html(row, null), /推荐到手价|采用|value="300"/)
  assert.match(html(row, null), /合作形式/)
})
