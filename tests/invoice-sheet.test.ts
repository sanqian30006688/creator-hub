import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { sampleBilling, type Customer } from '../src/domain/buyer-invoice'
import { InvoiceSheet } from '../src/components/invoice-sheet'
import { brand } from '../src/domain/brand'

const customer: Customer = {
  buyer: '示例品牌 & Co.',
  buyerAddress: '12 Test <Street>',
  buyerRegion: 'outside_US',
}
const date = '2026-12-15'
const billing = sampleBilling(customer, date)
const data = {
  orderNo: 'XS-S0218B310CC14',
  currency: 'CNY' as const,
  paidOn: date,
  method: 'Simulated checkout',
  billing,
}
const doc = { number: 'SAMPLE-123', amount: 30000, date, original: null }
const render = (props: Parameters<typeof InvoiceSheet>[0]) =>
  renderToStaticMarkup(createElement(InvoiceSheet, props))

test('Chinese and English paper shows one gross amount, registration and distinct proposed collector', () => {
  const html = render({ data, doc })
  for (const label of [
    '商业账单',
    'Commercial Invoice',
    '服务项目',
    'Creator marketing services',
    '达人推广服务',
    brand.invoice.seller,
    brand.invoice.registration,
    brand.merchant + ' · Stripe',
    'Tax / 税额 (0%)',
    'CNY 0.00',
    '实付总额',
    'CNY 300.00',
    'SAMPLE · 样张',
    '示例品牌 &amp; Co.',
    brand.invoice.address || '地址待补',
  ])
    assert.ok(html.includes(label), label)
  assert.doesNotMatch(html, /<Street>|EIN|CNY 60\.00/)
  const credit = render({ data, doc: { ...doc, amount: 6000, original: doc.number, number: 'CN-1' } })
  for (const label of ['Credit Note', '贷项通知单', '退款总额', 'SAMPLE-123', 'CNY 60.00', 'CNY 0.00'])
    assert.ok(credit.includes(label), label)
  assert.doesNotMatch(credit, /CNY 300\.00/)
})
test('Only explicit non-US sample selection previews 0%, preserving previously issued snapshots', () => {
  for (const buyerRegion of ['US', 'unknown', undefined] as const) {
    const pending = sampleBilling({ ...customer, buyerRegion }, date)
    assert.equal(pending.taxBps, null)
    const current = { ...data, billing: pending }
    assert.match(render({ data: current, doc }), /Pending \/ 待核定/)
    assert.match(render({ data: current, doc, preview: customer }), /税额 \(0%\)/)
  }
  const stored = {
    ...billing,
    seller: 'Previous seller',
    sellerRegistration: undefined,
    proposedCollector: undefined,
    taxBps: 825,
  }
  const legacy = render({ data: { ...data, billing: stored }, doc: { ...doc, tax: 2286 } })
  assert.match(legacy, /Previous seller/)
  assert.match(legacy, /CNY 22.86/)
  assert.match(legacy, /CNY 277.14/)
  for (const value of [brand.invoice.seller, brand.invoice.registration, brand.merchant])
    assert.ok(!legacy.includes(value), value)
})
