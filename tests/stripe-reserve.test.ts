import assert from 'node:assert/strict'
import { test } from 'node:test'
import { project, type Action, type RecordRow } from '../src/domain/finance'
import { orderReserve, reserveTotals } from '../src/domain/stripe-reserve'

const charge = {
  grossUsd: 125000,
  settledMinor: 100000,
  grossGbp: 100000,
  settlementCurrency: 'gbp',
  blocked: false,
}
const itemId = 'A',
  proof = 'checked'
const transfer = {
  channel: 'stripe' as const,
  reference: 'charge',
  currency: 'USD',
  native: '1250.00',
  fee: 3800,
  bearer: 'platform' as const,
  proof,
}
function order() {
  const history: RecordRow[] = []
  const post = (action: Action) => {
    const id = String(history.length)
    history.push({ id, at: '2026-12-16', action })
    return id
  }
  post({
    kind: 'fund',
    transfer,
    lines: [{ itemId, price: 100000, gross: 125000, taxCents: 5000 }],
    agreement: 'approved',
  })
  const book = () => project(history)!
  const read = () => orderReserve(book(), charge, false)!
  const send = (cents: number, direction: 'payout' | 'refund' = 'payout') =>
    post({ ...transfer, fee: 0, kind: 'send', itemId, cents, direction })
  const confirm = (entry: string, success = true) => post({ kind: 'check', entry, success, proof })
  const accept = (stage: number) => post({ kind: 'accept', itemId, stage, proof })
  return { book, read, post, send, confirm, accept }
}
test('Funds remain reserved through draft, payment submission and a failed transfer; final acceptance alone releases no fee', () => {
  const { read, accept, confirm, send, book } = order()
  assert.equal(read().estimate, 100000)
  accept(1)
  assert.equal(read().due, 0)
  accept(2)
  assert.equal(read().due, 80000)
  const id = send(80000)
  assert.deepEqual(
    [read().due, read().creators, read().inFlight, read().reserveUsd],
    [0, 100000, 80000, 125000],
  )
  confirm(id, false)
  assert.equal(read().due, 80000)
  confirm(send(80000))
  assert.deepEqual([read().reserveUsd, read().estimate, read().heldService], [45000, 36000, 20000])
  accept(3)
  assert.equal(read().settledService, 0)
  confirm(send(20000))
  assert.deepEqual(
    [read().reserveUsd, read().tax, read().estimate, read().settledService],
    [5000, 5000, 4000, 20000],
  )
  for (const r of [
    orderReserve(book(), charge, true),
    orderReserve(book(), { ...charge, blocked: true }, false),
  ]) {
    assert(r?.review)
    assert.equal(r.settledService, 0)
    assert.equal(r.heldService, 20000)
  }
})
test('Dispute award, refunded tax and pending refund are counted once, including a failed refund', () => {
  const { read, post, confirm, send } = order()
  post({ kind: 'open', party: 'brand', itemId, category: 'other', proof })
  assert(read().review)
  post({ kind: 'propose', itemId, rate: 80, reason: proof })
  post({ kind: 'decide', itemId, proof })
  assert.deepEqual(
    [read().creators, read().refunds, read().tax, read().heldService],
    [80000, 25000, 4000, 16000],
  )
  const pending = send(25000, 'refund')
  assert.deepEqual([read().reserveUsd, read().inFlight, read().refunds], [125000, 25000, 25000])
  confirm(pending, false)
  assert.equal(read().refunds, 25000)
  confirm(send(25000, 'refund'))
  confirm(send(80000))
  assert.deepEqual(
    [read().heldService, read().settledService, read().tax, read().estimate],
    [0, 16000, 4000, 3200],
  )
})
test('Retain currency separation and flag missing or inconsistent accounting', () => {
  const { book, read } = order()
  const totals = reserveTotals([
    read(),
    orderReserve(book(), { ...charge, settledMinor: 125000, settlementCurrency: 'usd' }, false),
    orderReserve(null, charge, false),
    orderReserve(book(), { ...charge, grossUsd: 1 }, false),
  ])
  assert.equal(totals.unknown, 2)
  assert.equal(totals.reserveUsd, 250000)
  assert.deepEqual(totals.byCurrency, { gbp: 100000, usd: 125000 })
  assert.equal(reserveTotals([]).reserveUsd, 0)
})
