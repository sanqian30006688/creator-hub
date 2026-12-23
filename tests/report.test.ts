import { test } from 'node:test'
import assert from 'node:assert/strict'
import { summarize, type ClientOrder, type Delivery } from '../src/domain/report'

const report = {
  measuredOn: '2026-12-12',
  impressions: 10000,
  likes: 100,
  replies: 20,
  reposts: 10,
  bookmarks: 20,
}
const item: Delivery = {
  publicId: 'C01',
  format: 'POST',
  deliveryStatus: 'VERIFIED',
  scheduledFor: null,
  link: null,
  report,
}
const order: ClientOrder = {
  brandName: 'Example',
  orderNo: 'XS-demo',
  createdOn: '2026-12-12',
  launchDate: null,
  targetBudgetUsd: 1000,
  quotedTotalUsd: 820,
  paidAmountUsd: 820,
  status: 'COMPLETED',
  paused: false,
  items: [item],
}
test('Totals use measured posts and complete interaction cohorts, CPM needs all active deliveries', () => {
  const second = { ...item, publicId: 'C02' }
  const partial = summarize({ ...order, items: [item, { ...second, report: null }] })
  assert.equal(partial.coverage, 1)
  assert.equal(partial.impressions, 10000)
  assert.equal(partial.cpm, null)
  const full = summarize({
    ...order,
    items: [
      item,
      { ...second, report: { ...report, impressions: 1000, bookmarks: null } },
      { ...item, deliveryStatus: 'DROPPED' },
    ],
  })
  assert.equal(full.total, 2)
  assert.equal(full.impressions, 11000)
  assert.equal(full.cpm, 820000 / 11000)
  assert.equal(full.interactionCoverage, 1)
  assert.equal(full.actions, 150)
  assert.equal(full.engagement, 0.015)
})
test('Zero, missing, held and refunded samples do not create a misleading CPM', () => {
  const zero = summarize({
    ...order,
    items: [
      { ...item, report: { ...report, impressions: 0, likes: 0, replies: 0, reposts: 0, bookmarks: 0 } },
    ],
  })
  assert.equal(zero.impressions, 0)
  assert.equal(zero.actions, 0)
  assert.equal(zero.engagement, null)
  assert.equal(zero.cpm, null)
  const missing = summarize({ ...order, items: [{ ...item, deliveryStatus: 'PUBLISHED' }] })
  assert.equal(missing.impressions, null)
  assert.equal(missing.actions, null)
  assert.equal(summarize({ ...order, status: 'CANCELLED' }).cpm, null)
  assert.equal(summarize({ ...order, paused: true }).cpm, null)
})
