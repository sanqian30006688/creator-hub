import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  documents,
  project,
  nativeShare,
  splitGross,
  type Action,
  type Channel,
  type RecordRow,
} from '../src/domain/finance'
import { authorize, finance, funding } from '../src/server/finance'
import { summarize } from '../src/domain/report'
const agreement = 'agreed terms'
const proof = 'reference only'
const itemId = 'B'
const items = ['A', 'B'].map((id) => ({
  id,
  agreedPriceUsd: 300,
  deliveryStatus: 'VERIFIED',
  reports: [{ measuredOn: new Date() }],
}))
const order = { orderNo: 'XYZ', holdReason: null, paidAt: new Date(Date.now() - 10 * 86400000), items }
const billing = {
  seller: 'Seller LLC',
  sellerEmail: 'billing@example.invalid',
  sellerAddress: 'street',
  buyer: 'Test',
  buyerAddress: 'street',
  service: 'marketing',
  serviceDate: '2026-01-15',
  taxBps: 825,
}
function fixture(channel: Channel = 'stripe') {
  process.env.APP_MODE = 'demo'
  const transfer = {
    channel,
    currency:
      channel === 'alipay'
        ? ('CNY' as const)
        : channel === 'usdt'
          ? ('USDT' as const)
          : ('USD' as const),
    network: channel === 'usdt' ? ('TRC20' as const) : undefined,
    reference: 'demo_original',
    native: channel === 'alipay' ? '5904' : channel === 'usdt' ? '820.123456' : '820',
    fee: 2408,
    bearer: 'platform' as const,
    proof,
  }
  const rows: RecordRow[] = []
  const add = (action: Action) => {
    const id = String(rows.length)
    rows.push({ action, at: new Date().toISOString(), id })
    return id
  }
  add(funding(82000, items, { transfer, agreement }))
  const current = () => project(rows)!
  const act = (cmd: Parameters<typeof authorize>[2]) => add(authorize(current(), order, cmd))
  const decide = (rate: 0 | 30 | 80 | 100, id = itemId) => {
    act({ kind: 'open', category: 'other', party: 'creator', proof, itemId: id })
    act({ kind: 'respond', itemId: id, proof })
    act({ kind: 'propose', itemId: id, rate, reason: proof })
    act({ kind: 'decide', itemId: id, proof })
  }
  const confirm = (entry: string) => act({ kind: 'check', entry, success: true, proof })
  return { act, current, decide, confirm, transfer }
}
test('Gross splits conserve every cent, including ties, very large amounts and partial awards', () => {
  assert.deepEqual(
    splitGross(101, items.map((i) => ({ ...i, agreedPriceUsd: 1000000 })).reverse()).map((i) => i.gross),
    [51, 50],
  )
  assert.deepEqual(
    splitGross(82000, [items[0], { id: 'B', agreedPriceUsd: 100 }]).map((i) => i.gross),
    [61500, 20500],
  )
  for (const [rate, pay, refund, fee] of [
    [0, 0, 41000, 11000],
    [30, 9000, 28700, 14300],
    [80, 24000, 8200, 19800],
    [100, 30000, 0, 22000],
  ] as const) {
    const f = fixture()
    f.decide(rate)
    const b = f.current()
    assert.deepEqual([b.lines[1].due, b.lines[1].refund, b.fee], [pay, refund, fee])
  }
})
test('Only Stripe, Wise and USDT receipts qualify, regardless of the creator payout channel', () => {
  for (const method of ['stripe', 'wise', 'usdt', 'alipay'] as const) {
    const f = fixture(method)
    const issue = () => f.act({ kind: 'invoice', billing })
    if (method === 'alipay') assert.throws(issue, /支付宝/)
    else {
      issue()
      assert.throws(issue)
      assert.equal(documents(f.current()).length, 1)
    }
    f.decide(0)
    const refund = {
      ...f.transfer,
      kind: 'send' as const,
      direction: 'refund' as const,
      itemId,
      cents: 41000,
      fee: 0,
      reference: 'demo_reverse',
      native: nativeShare(f.transfer.native, f.transfer.currency, 41000, 82000),
    }
    assert.throws(() => f.act({ ...refund, native: '2' }))
    if (method === 'usdt') assert.throws(() => f.act({ ...refund, network: 'ERC20' }))
    f.confirm(f.act(refund))
    assert.equal(f.current().refunded, 41000)
    assert.equal(documents(f.current()).length, method === 'alipay' ? 0 : 2)
  }
})
test('Multiple USDT refunds preserve all six decimals and reverse invoice tax without rounding drift', () => {
  const f = fixture('usdt')
  f.act({ kind: 'invoice', billing })
  for (const id of ['A', 'B']) f.decide(0, id)
  const refunds = [
    ['A', 1, '0.010002'],
    ['A', 40999, '410.051726'],
    ['B', 41000, '410.061728'],
  ] as const
  for (const [id, cents, native] of refunds)
    f.confirm(
      f.act({
        ...f.transfer,
        kind: 'send',
        direction: 'refund',
        itemId: id,
        cents,
        native,
        fee: 0,
        reference: 'demo_ref' + id + cents,
      }),
    )
  const [original, ...credits] = documents(f.current())
  assert.ok(credits.every((c) => c.original === original.number))
  assert.equal(
    credits.reduce((s, c) => s + c.tax!, 0),
    original.tax,
  )
  assert.equal(
    credits.reduce((s, c) => s + c.amount, 0),
    82000,
  )
  assert.equal(f.current().settled, true)
})
test('New payouts never deduct fees even with a historical Alipay consent', () => {
  for (const bearer of ['creator', 'platform'] as const) {
    const f = fixture('wise')
    f.decide(100)
    const p = {
      ...f.transfer,
      kind: 'send' as const,
      direction: 'payout' as const,
      reference: 'demo_alipay',
      itemId,
      cents: 30000,
      channel: 'alipay' as const,
      native: '2160',
      currency: 'CNY' as const,
      bearer,
      fee: 300,
    }
    if (bearer === 'creator') {
      assert.throws(() => f.act(p))
      assert.throws(() => f.act({ ...p, feeConsent: proof }))
      assert.throws(() => f.act({ ...p, channel: 'wise', feeConsent: proof }))
      continue
    }
    const entry = f.act(p)
    assert.equal(f.current().lines[1].due, 0)
    assert.equal(f.current().lines[1].settled, false)
    f.confirm(entry)
    const b = f.current()
    assert.equal(b.lines[1].paid, 30000)
    assert.equal(b.platformFees, 2708)
    assert.equal(b.summary[3].creatorFee, 0)
    assert.equal(b.summary[3].net, -30300)
    f.act({ kind: 'invoice', billing })
    assert.equal(documents(f.current())[0].amount, 82000)
  }
})
test('Tax and payment costs leave creator compensation unchanged even on a partial award', () => {
  const f = fixture()
  const info = { transfer: f.transfer, agreement }
  assert.throws(() => funding(82000, items, info, true, 22001))
  assert.throws(() => funding(59999, items, { ...info, transfer: { ...f.transfer, native: '599.99' } }))
  assert.throws(() =>
    funding(82000, items, {
      ...info,
      allocations: items.map((i, index) => ({ itemId: i.id, gross: index ? 29999 : 52001 })),
    }),
  )
  const fund = funding(82000, items, info, true, 401)
  const b = project([{ ...f.current().history[0], action: fund }])!
  assert.deepEqual([b.fee, b.retainedTax, b.platformFees], [21599, 401, 2408])
  f.decide(80)
  const partial = project([
    { ...f.current().history[0], action: fund },
    ...f.current().history.slice(1),
  ])!
  assert.equal(partial.lines[1].due, 24000)
  assert.equal(partial.fee + partial.retainedTax + 54000 + 8200, 82000)
})
test('Draft cannot release funds, 24h unlocks 80%, 7d + report unlocks balance, a later decision can require recovery', () => {
  const f = fixture()
  f.act({ kind: 'accept', itemId, stage: 1, proof })
  assert.equal(f.current().lines[1].due, 0)
  const publish = (days: number) =>
    f.act({
      kind: 'accept',
      itemId,
      stage: 2,
      publishedAt: new Date(Date.now() - days * 86400000).toISOString(),
      proof,
    })
  assert.throws(() => publish(0))
  publish(8)
  assert.equal(f.current().lines[1].due, 24000)
  const transfer = {
    ...f.transfer,
    kind: 'send' as const,
    itemId,
    fee: 0,
    native: '240',
    cents: 24000,
    reference: 'demo_transfer',
    direction: 'payout' as const,
  }
  f.confirm(f.act(transfer))
  f.act({ kind: 'accept', itemId, stage: 3, proof })
  assert.equal(f.current().lines[1].due, 6000)
  f.decide(30)
  assert.equal(f.current().overdue, 15000)
  const recovery = {
    ...transfer,
    reference: 'demo_recovery',
    native: '150',
    cents: 15000,
    direction: 'recovery' as const,
  }
  const entry = f.act(recovery)
  assert.throws(() => f.act(recovery))
  f.confirm(entry)
  assert.equal(f.current().overdue, 0)
  assert.equal(f.current().lines[1].paid, 9000)
})
test('CPM uses confirmed net spend and hides during payment issues', () => {
  const billing = { refunded: 41000, pending: 0, disputes: 0, invoiceEligible: true, stopped: false }
  const sample = {
    orderNo: '1',
    brandName: 'test',
    createdOn: '2026-01-01',
    launchDate: null,
    quotedTotalUsd: 820,
    targetBudgetUsd: 1000,
    paused: false,
    status: 'COMPLETED' as const,
    paidAmountUsd: 820,
    billing,
    items: [
      {
        publicId: 'C1',
        format: null,
        link: null,
        scheduledFor: null,
        deliveryStatus: 'VERIFIED' as const,
        report: {
          impressions: 1000,
          measuredOn: '2026-01-01',
          likes: null,
          reposts: null,
          replies: null,
          bookmarks: null,
        },
      },
    ],
  }
  assert.equal(summarize(sample).cpm, 410)
  assert.equal(summarize({ ...sample, billing: { ...billing, stopped: true } }).cpm, null)
})
test('Direct mode rejects mock receipts and invalid hashes, X review rejects the entire command', async () => {
  const f = fixture('usdt')
  process.env.APP_MODE = 'direct'
  process.env.ENABLE_LIVE_ORDERS = 'true'
  const fund = (reference: string) =>
    funding(82000, items, { agreement, transfer: { ...f.transfer, reference } })
  assert.throws(() => fund('demo_12345'))
  assert.throws(() => fund('0x' + 'a'.repeat(64)))
  assert.doesNotThrow(() => fund('a'.repeat(64)))
  process.env.APP_MODE = 'x_review'
  await assert.rejects(finance('not-called', {}), /核验环境/)
})
