import { test } from 'node:test'
import assert from 'node:assert/strict'
import { agenda, metrics, progress, type OpsItem, type OpsOrder } from '../src/domain/operations'

const item: OpsItem = {
  id: 'a',
  publicId: 'C01',
  deliveryStatus: 'SELECTED',
  permitted: true,
  scheduledFor: null,
  latest: null,
}
const order: OpsOrder = {
  id: 'o',
  orderNo: 'XS-1',
  brandName: 'demo',
  createdAt: '2026-12-06T00:00:00.000Z',
  status: 'QUOTING',
  targetBudgetUsd: 1000,
  quotedTotalUsd: 750,
  firstQuoteMinutes: 30,
  paused: false,
  launchDate: '2026-12-15',
  paidAmountUsd: null,
  items: [item],
  settlement: null,
}
const follow: OpsItem = {
  ...item,
  id: 'b',
  deliveryStatus: 'CONTACTED',
  latest: { kind: 'INTERESTED', channel: 'EMAIL', date: '2026-12-07', followUpDate: '2026-12-12' },
}
const scheduled: OpsItem = { ...item, id: 'c', deliveryStatus: 'CONFIRMED', scheduledFor: '2026-12-13' }

test('Agenda prioritizes the latest reminder and switches to publishing only after payment', () => {
  const jobs = (...items: OpsItem[]) => agenda([{ ...order, items }]).map((t) => [t.kind, t.due])
  assert.deepEqual(jobs(item, follow, scheduled), [
    ['FOLLOW_UP', '2026-12-12'],
    ['CONTACT', '2026-12-15'],
  ])
  assert.deepEqual(jobs({ ...follow, latest: null }), [['FOLLOW_UP', null]])
  assert.deepEqual(jobs({ ...follow, latest: { ...follow.latest!, kind: 'DECLINED' } }), [
    ['DECLINED', null],
  ])
  assert.deepEqual(jobs(scheduled, { ...follow, deliveryStatus: 'DROPPED' }), [
    ['PAYMENT', '2026-12-13'],
  ])
  assert.deepEqual(jobs({ ...item, permitted: false }, follow), [['CONSENT', null]])
  const paid: OpsOrder = {
    ...order,
    status: 'LIVE',
    items: [scheduled, { ...follow, deliveryStatus: 'PUBLISHED' }],
  }
  assert.deepEqual(
    agenda([paid]).map((t) => [t.kind, t.due]),
    [
      ['PUBLISH', '2026-12-13'],
      ['VERIFY', null],
    ],
  )
  assert.equal(agenda([{ ...paid, paused: true }])[0].kind, 'PAUSED')
  assert.equal(agenda([{ ...paid, items: [{ ...item, deliveryStatus: 'VERIFIED' }] }])[0].kind, 'FINISH')
  assert.deepEqual(
    agenda([
      { ...paid, status: 'COMPLETED' },
      { ...paid, status: 'CANCELLED' },
    ]),
    [],
  )
  assert.deepEqual(
    progress([
      item,
      follow,
      scheduled,
      { ...item, deliveryStatus: 'DROPPED' },
      { ...follow, deliveryStatus: 'VERIFIED' },
    ]),
    { total: 4, contacted: 3, confirmed: 2, published: 1, verified: 1 },
  )
})
test('UTC creation cohorts preserve unknown costs and distinguish budget, refunds and payment', () => {
  const today = '2026-12-12'
  const paid: OpsOrder = {
    ...order,
    status: 'PAID',
    paidAmountUsd: 750,
    items: [scheduled],
    settlement: { feeCents: 15000, profitCents: 5790 },
  }
  const legacy: OpsOrder = { ...paid, paused: true, settlement: null, firstQuoteMinutes: null }
  const refund: OpsOrder = { ...paid, status: 'CANCELLED', firstQuoteMinutes: 55 }
  const old: OpsOrder = { ...paid, createdAt: '2026-12-05T23:59:59.999Z' }
  const rows = [order, paid, legacy, refund, old]
  const m = metrics(rows, today, 7)
  assert.equal(m.total, 4)
  assert.equal(m.budgetUsd, 3000)
  assert.equal(m.paidUsd, 1500)
  assert.equal(m.refundedUsd, 750)
  assert.equal(m.paused, 1)
  assert.equal(m.samples, 1)
  assert.equal(m.feeCents, 15000)
  assert.equal(m.shareBps, 2000)
  assert.equal(m.profitCents, 5790)
  assert.equal(m.progress.confirmed, 2)
  assert.equal(m.medianMinutes, 30)
  assert.equal(metrics([paid, refund], today, 7).medianMinutes, 43)
  assert.equal(metrics(rows, today, 30).paidUsd, 2250)
  assert.equal(metrics([legacy], today, 0).profitCents, null)
  assert.equal(metrics([], today, 0).medianMinutes, null)
})
test('Service share is weighted by gross, and negative margins remain visible', () => {
  const small: OpsOrder = {
    ...order,
    status: 'COMPLETED',
    paidAmountUsd: 100,
    settlement: { feeCents: 5000, profitCents: 1000 },
  }
  const large = { ...small, paidAmountUsd: 900, settlement: { feeCents: 9000, profitCents: -2000 } }
  const m = metrics([small, large], '2026-12-12', 0)
  assert.equal(m.shareBps, 1400)
  assert.equal(m.profitCents, -1000)
  assert.equal(m.completed, 2)
})
