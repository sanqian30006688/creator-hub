import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { Calculator } from '../src/components/deals/offers'
import assert from 'node:assert/strict'
import { actions, amount, day, outcome, quote, type DealStatus } from '../src/domain/deals'
import { offers, storedOffers, profile, userAction } from '../src/contracts/deals'
test('brand adds 20% of the creator payout, with a minimum in each currency', () => {
  assert.deepEqual(quote('CNY', 30000), { gross: 36000, fee: 6000, net: 30000 })
  assert.deepEqual(quote('USD', 5000), { gross: 6000, fee: 1000, net: 5000 })
  assert.equal(quote('CNY', 9502)?.fee, 1900)
  assert.equal(quote('CNY', 9503)?.fee, 1901)
  assert.equal(quote('USD', 1000)?.fee, 300)
  assert.deepEqual(quote('CNY', 1), { gross: 1901, fee: 1900, net: 1 })
  assert.equal(quote('USD', 83_333_332)?.gross, 99_999_998)
  for (const bad of [0, -1, NaN, 0.1, 83_333_333, 99_999_999, Infinity])
    assert.equal(quote('USD', bad), null)
  for (const currency of ['CNY', 'USD'] as const) {
    for (let n = 1; n < 40000; n++) {
      const view = quote(currency, n)!
      assert.equal(view.net, n)
      assert.equal(view.fee + view.net, view.gross)
    }
  }
  assert.equal(amount('300.01'), 30001)
  for (const bad of ['0.001', '+1', '4e2', '1,500.00', '00', '-400', 'NaN']) assert.equal(amount(bad), 0)
})
test('each verdict balances gross, first instalment and refunds in the order currency', () => {
  for (const rate of [0, 30, 80, 100]) {
    for (const net of [1, 9999, 30000, 83_333_332]) {
      const { fee, gross } = quote('CNY', net)!
      const { paid, earned, refunded } = outcome(gross, fee, rate)
      assert.equal(paid + earned + refunded, gross)
      assert(earned >= 0 && paid === Math.round((net * rate) / 100))
    }
  }
  assert.deepEqual(outcome(30000, 6000, 80), { paid: 19200, earned: 4800, refunded: 6000 })
})
test('24 hours, seven days and dispute deadlines are enforced at exact boundaries', () => {
  const now = Date.now(),
    iso = new Date(now).toISOString()
  const o: DealStatus = {
    stage: 'published',
    publishedAt: iso,
    updatedAt: iso,
    scheduled: iso.slice(0, 10),
    caseBy: null,
    reply: null,
    rate: null,
    openedAt: null,
    challenged: false,
  }
  assert(!actions(o, 'brand', now + day - 1).includes('first'))
  assert(actions(o, 'brand', now + day).includes('first'))
  assert(!actions(o, 'creator', now + day).includes('first'))
  o.stage = 'retained'
  assert(!actions(o, 'creator', now + 7 * day - 1).includes('report'))
  assert(actions(o, 'creator', now + 7 * day).includes('report'))
  o.stage = 'disputed'
  o.openedAt = iso
  o.caseBy = 'creator'
  assert.deepEqual(actions(o, 'brand'), ['reply'])
  assert.deepEqual(actions(o, 'creator'), [])
  assert.deepEqual(actions(o, 'operator', now + 2 * day - 1), [])
  assert.deepEqual(actions(o, 'operator', now + 2 * day), ['propose'])
})
test('requests cannot supply a private payout, invalid listing or unsafe delivery URL', () => {
  const row = { currency: 'CNY', net: 30000, format: 'POST' }
  const old = { currency: 'CNY', format: 'POST', gross: 30000 }
  assert(!offers.safeParse([old]).success)
  assert.deepEqual(storedOffers.parse([old]), [{ ...row, net: 24000 }])
  assert.deepEqual(storedOffers.parse([{ ...old, gross: 2000 }]), [{ ...row, net: 100 }])
  assert(offers.safeParse([row]).success)
  assert(!offers.safeParse([{ ...row, basis: 'gross' }]).success)
  assert(!offers.safeParse([row, row]).success)
  assert(!offers.safeParse([{ ...row, fee: 0 }]).success)
  assert(!offers.safeParse([{ ...row, gross: 1000 }]).success)
  assert(!profile.safeParse({ action: 'list', consent: false }).success)
  for (const note of [
    'javascript:alert(1)',
    'https://x.com.evil.test/test/status/123',
    'https://x.com/test/status/123?x=1',
  ])
    assert(!userAction.safeParse({ action: 'publish', id: 'abc', version: 4, note }).success)
})

test('calculator only accepts creator compensation and shows the total before checkout', () => {
  const html = renderToStaticMarkup(createElement(Calculator))
  assert.match(html, /期望到手金额/)
  assert.match(html, /达人到手.*¥300[.]00.*品牌服务费.*¥60[.]00.*品牌参考合计.*¥360[.]00/)
  assert.doesNotMatch(html, /定价方式|value="gross"/)
})
