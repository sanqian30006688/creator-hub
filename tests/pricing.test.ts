import test from 'node:test'
import assert from 'node:assert/strict'
import {
  calculatePricing,
  managedSplit,
  pricingDefaults as base,
  purchaseLines,
  type CostLine,
} from '../src/domain/pricing'
import { pricingInput, recordedPricing, fromEvent } from '../src/server/pricing'

const lines: CostLine[] = ['one', 'two'].map((itemId) => ({ itemId, usd: 300, confirmed: false }))
const items = lines.map((l) => ({ id: l.itemId, deliveryStatus: 'SELECTED', agreedPriceUsd: null }))
test('Two-creator proposal reconciles gross, fee share, operating costs and net', () => {
  const r = calculatePricing(750, lines, base)
  assert.deepEqual(r.plan, { procurementCents: 60000, breakEvenUsd: 691, suggestedUsd: 750 })
  assert.deepEqual(r.costs, { grossUsd: 750, processingCents: 2205, operatingCents: 9210 })
  assert.deepEqual(r.totals, {
    feeCents: 15000,
    totalCents: 69210,
    profitCents: 5790,
    shareBps: 2000,
    marginBps: 772,
  })
  for (const [processingBps, profit, breakEven] of [
    [290, 5790, 691],
    [440, 4665, 702],
    [540, 3915, 709],
  ]) {
    const current = calculatePricing(750, lines, { ...base, processingBps })
    assert.equal(current.totals?.profitCents, profit)
    assert.equal(current.plan?.breakEvenUsd, breakEven)
  }
  assert.equal(calculatePricing(750, lines, { ...base, minutes: 240 }).totals?.profitCents, -210)
  assert.equal(
    calculatePricing(750, lines, { ...base, minutes: 240, processingBps: 540 }).totals?.profitCents,
    -2085,
  )
})
test('Suggestion covers the editable profit target after both percentage and fixed fees', () => {
  const high = { ...base, processingBps: 540, minutes: 240 }
  const r = calculatePricing(825, lines, high)
  assert.equal(r.plan?.suggestedUsd, 825)
  assert.equal(r.plan?.breakEvenUsd, 773)
  assert.equal(r.totals?.profitCents, 5010)
  assert.ok(calculatePricing(824, lines, high).totals!.profitCents < high.targetProfitCents)
  assert.equal(calculatePricing(null, lines, { ...high, targetProfitCents: 0 }).plan?.suggestedUsd, 773)
})
test('No quote yet gives a target, missing costs give no fake margin, confirmed lines win', () => {
  const open = calculatePricing(null, lines, base)
  assert.equal(open.plan?.suggestedUsd, 750)
  assert.equal(open.totals, null)
  const unknown = recordedPricing(750, items)
  assert.equal(unknown.result.totals, null)
  assert.equal(unknown.result.missing, 2)
  const active = purchaseLines(
    [
      { ...items[0], agreedPriceUsd: 270 },
      { ...items[1], deliveryStatus: 'DROPPED' },
    ],
    lines,
  )
  assert.deepEqual(active, [{ itemId: 'one', usd: 270, confirmed: true }])
  assert.equal(calculatePricing(750, active, base).plan?.suggestedUsd, 420)
  assert.equal(calculatePricing(750, lines, { ...base, targetBps: 2500 }).plan?.suggestedUsd, 750)
  assert.equal(
    calculatePricing(750, lines, { ...base, extraCents: 20000, targetProfitCents: 0 }).plan
      ?.suggestedUsd,
    897,
  )
  assert.equal(fromEvent({ amount: 820 }), null)
})
test('Managed pricing adds service to compensation and separates reviewed tax', () => {
  const costs = { ...base, targetProfitCents: 0, minimumFeeCents: 0 }
  assert.equal(calculatePricing(null, lines, costs).plan?.suggestedUsd, 720)
  const r = calculatePricing(750, lines, costs, 3000)
  assert.equal(r.plan?.suggestedUsd, 750)
  assert.equal(r.totals?.feeCents, 12000)
  assert.equal(r.totals?.profitCents, 2790)
  const rows = items.map((i) => ({ ...i, agreedPriceUsd: 300 }))
  assert.deepEqual(managedSplit(75000, 3000, rows), {
    gross: 75000,
    compensation: 60000,
    service: 12000,
    tax: 3000,
  })
  assert.equal(managedSplit(75000, 15001, rows), null)
  assert.equal(managedSplit(75000, null, rows), null)
  assert.equal(managedSplit(75000, 0, items), null)
  const saved = recordedPricing(750, rows)
  assert.equal(saved.policy, 'quote-v2')
  assert.equal(fromEvent({ pricing: { ...saved, policy: 'quote-v1' } })?.policy, 'quote-v1')
})
test('Rates, costs and item IDs are constrained on the server', () => {
  const estimates = lines.map(({ itemId, usd }) => ({ itemId, usd }))
  const input = { ...base, estimates }
  for (const invalid of [
    { processingBps: 10000 },
    { processingBps: 290.5 },
    { targetBps: -1 },
    { hourlyCents: -10 },
    { extraCents: 1.2 },
    { profitCents: 1 },
    { minutes: 60001 },
  ]) {
    assert.equal(pricingInput.safeParse({ ...input, ...invalid }).success, false)
  }
  for (const ids of [['one', 'one'], ['one'], ['two', 'elsewhere']]) {
    assert.throws(
      () =>
        recordedPricing(750, items, { ...input, estimates: ids.map((itemId) => ({ itemId, usd: 1 })) }),
      { code: 'INVALID_INPUT' },
    )
  }
  const captured = recordedPricing(750, items, input)
  const paid = recordedPricing(
    750,
    items.map((i) => ({ ...i, agreedPriceUsd: 330 })),
    undefined,
    captured,
  )
  assert.equal(captured.result.totals?.profitCents, 5790)
  assert.equal(paid.result.totals?.profitCents, -210)
})
test('Minimum whole-dollar price covers rounded card costs, one dollar less cannot', () => {
  for (const processingBps of [0, 1, 29, 85, 201, 290, 425, 440, 540, 999, 2350, 9800, 9900]) {
    for (const extraCents of [0, 1, 17, 30, 49, 50, 51, 69, 99, 124]) {
      const p = { ...base, processingBps, extraCents }
      const minimum = calculatePricing(null, lines, p).plan!.breakEvenUsd
      assert.ok(calculatePricing(minimum, lines, p).totals!.profitCents >= 0)
      assert.ok(calculatePricing(minimum - 1, lines, p).totals!.profitCents < 0)
    }
  }
})
