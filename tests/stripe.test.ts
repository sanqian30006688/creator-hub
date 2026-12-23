import { test } from 'node:test'
import assert from 'node:assert/strict'
import { prorate, reversal } from '../src/domain/stripe'
import { retryable, sandboxEnabled } from '../src/server/stripe/client'
test('Connect stays off by default, direct and review cannot use sandbox credentials', () => {
  const old = process.env
  try {
    process.env = { ...old, APP_MODE: 'demo', ENABLE_STRIPE_SANDBOX: 'false' }
    assert.equal(sandboxEnabled(), false)
    process.env.ENABLE_STRIPE_SANDBOX = 'true'
    assert.equal(sandboxEnabled(), true)
    for (const mode of ['direct', 'x_review']) {
      process.env.APP_MODE = mode
      assert.equal(sandboxEnabled(), false)
    }
    assert.throws(() => retryable(new Date(Date.now() - 24 * 3600000)))
  } finally {
    process.env = old
  }
})
test('USD allocation uses integer GBP minor units across instalments', () => {
  assert.equal(prorate(77870, 100000, 32000), 24918)
  assert.equal(prorate(77870, 100000, 40000) - 24918, 6230)
  assert.equal(prorate(100000, 77870, 2745), 3525)
  assert.equal(prorate(99999999, 99999999, 99999998), 99999998)
  for (const bad of [-1, 0.01, 100001, NaN]) assert.throws(() => prorate(77870, 100000, bad))
})
test('reversals drain only remaining balance, recovering the final penny once', () => {
  const tr = {
    kind: 'payout',
    state: 'success',
    reference: 'tr_2',
    destination: 'acct_test',
    usd: 8000,
    amount: 6230,
  }
  const one = { ...tr, reference: 'tr_1', usd: 32000, amount: 24918 }
  const old = {
    ...tr,
    kind: 'recovery',
    reference: 'trr_1',
    destination: 'tr_2',
    usd: 4000,
    amount: 3115,
  }
  assert.deepEqual(reversal([old, tr, one], 8000), { destination: 'tr_2', usd: 4000, amount: 3115 })
  assert.deepEqual(reversal([old, old, tr, one], 4000), { destination: 'tr_1', usd: 4000, amount: 3115 })
  assert.equal(reversal([{ ...tr, state: 'failed' }], 100), null)
})
