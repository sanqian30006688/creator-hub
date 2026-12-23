import { z } from 'zod'
import { money } from '@/contracts/http'
import {
  pricingDefaults,
  snapshot,
  type CostItem,
  type PricingInput,
  type PricingSnapshot,
} from '@/domain/pricing'
import { guard } from './http'

const cents = z.number().int().min(0).max(100_000_000)
const percentage = z.number().int().min(0).max(9900)
export const pricingInput = z.strictObject({
  targetBps: percentage,
  minimumFeeCents: cents,
  targetProfitCents: cents,
  processingBps: percentage,
  processingFixedCents: cents,
  minutes: z.number().int().min(0).max(60_000),
  hourlyCents: cents,
  modelCents: cents,
  overheadCents: cents,
  extraCents: cents,
  estimates: z
    .array(z.strictObject({ itemId: z.string().min(1).max(100), usd: money.nullable() }))
    .max(20),
})

// Pricing snapshots live on the existing private, immutable quote/payment events.
// Events produced before quote-v1 have no saved cost assumptions.
export function fromEvent(details: unknown) {
  const value = (details as { pricing?: PricingSnapshot } | null)?.pricing
  return value?.policy === 'quote-v1' || value?.policy === 'quote-v2' ? value : null
}
export function recordedPricing(
  amount: number,
  active: CostItem[],
  input?: PricingInput,
  previous?: PricingSnapshot | null,
  taxCents = 0,
) {
  if (input) {
    const ids = new Set(input.estimates.map((e) => e.itemId))
    guard(
      input.estimates.length === active.length &&
        ids.size === active.length &&
        active.every((i) => ids.has(i.id)),
      '报价明细和当前订单不一致，请刷新',
      'INVALID_INPUT',
      422,
    )
  }
  const assumptions = input ?? {
    ...(previous?.assumptions ?? pricingDefaults),
    estimates: previous?.lines.map(({ itemId, usd }) => ({ itemId, usd })) ?? [],
  }
  return snapshot(amount, active, assumptions, taxCents)
}
