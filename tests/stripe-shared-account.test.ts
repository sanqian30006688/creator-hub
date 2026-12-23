import { test } from 'node:test'
import assert from 'node:assert/strict'
import { disputeOutcome, keepsFloor, otherBusinessFloor } from '../src/domain/stripe'

const since = 1_000_000
const t = (
  o: Partial<{ amount: number; currency: string; source: string | null; type: string; created: number }>,
) => ({
  amount: 1000,
  currency: 'gbp',
  source: 'ch_other',
  type: 'charge',
  created: since + 10,
  ...o,
})

test('The floor counts recent income that is not a known charge of this site', () => {
  const floor = otherBusinessFloor(
    [
      t({}),
      t({ type: 'payment', source: 'py_alipay', amount: 500 }),
      t({ source: 'ch_ours', amount: 99999 }),
      t({ created: since - 1, amount: 7000 }),
      t({ type: 'payout', amount: -3000 }),
      t({ type: 'refund', amount: -200 }),
      t({ currency: 'usd', amount: 300, source: null }),
    ],
    new Set(['ch_ours']),
    since,
  )
  assert.deepEqual(floor, { gbp: 1500, usd: 300 })
})

test('A transfer may not take the balance below the floor', () => {
  assert.equal(keepsFloor(10_000, 8_000, 2_000), true)
  assert.equal(keepsFloor(10_000, 8_001, 2_000), false)
  assert.equal(keepsFloor(10_000, 0, 0), false)
  assert.equal(keepsFloor(10_000, 1, -1), false)
  assert.equal(keepsFloor(Number.NaN, 1, 0), false)
})

test('Only fully closed disputes without a loss release a frozen order', () => {
  assert.equal(disputeOutcome([]), 'none')
  assert.equal(disputeOutcome([{ status: 'under_review' }]), 'open')
  assert.equal(disputeOutcome([{ status: 'warning_needs_response' }]), 'open')
  assert.equal(disputeOutcome([{ status: 'won' }, { status: 'appeal_under_review' }]), 'open')
  assert.equal(disputeOutcome([{ status: 'won' }, { status: 'warning_closed' }]), 'released')
  assert.equal(disputeOutcome([{ status: 'won' }, { status: 'lost' }]), 'lost')
  assert.equal(disputeOutcome([{ status: 'lost' }, { status: 'needs_response' }]), 'open')
})
