// Money is in USD cents except the order and individual procurement prices,
// which follow the existing whole-dollar contract. Rates are basis points.
export const pricingDefaults = {
  targetBps: 2000,
  minimumFeeCents: 15000,
  targetProfitCents: 5000,
  processingBps: 290,
  processingFixedCents: 30,
  minutes: 120,
  hourlyCents: 3000,
  modelCents: 5,
  overheadCents: 1000,
  extraCents: 0,
}
export type Assumptions = typeof pricingDefaults
export type Estimate = { itemId: string; usd: number | null }
export type PricingInput = Assumptions & { estimates: Estimate[] }
export type CostItem = { id: string; deliveryStatus: string; agreedPriceUsd: number | null }
export type CostLine = Estimate & { confirmed: boolean }
export const processingOptions = [
  { bps: 290, label: '美国本地卡' },
  { bps: 440, label: '国际卡' },
  { bps: 540, label: '国际卡并换汇' },
]
export function purchaseLines(items: CostItem[], estimates: Estimate[]): CostLine[] {
  const prices = new Map(estimates.map((e) => [e.itemId, e.usd]))
  return items
    .filter((i) => i.deliveryStatus !== 'DROPPED')
    .map((i) => ({
      itemId: i.id,
      usd: i.agreedPriceUsd ?? prices.get(i.id) ?? null,
      confirmed: i.agreedPriceUsd !== null,
    }))
}

// This public breakdown deliberately excludes individual fees and internal costs.
export function managedSplit(
  gross: number,
  tax: number | null,
  items: Pick<CostItem, 'agreedPriceUsd' | 'deliveryStatus'>[],
) {
  const active = items.filter((i) => i.deliveryStatus !== 'DROPPED')
  if (
    !Number.isSafeInteger(gross) ||
    tax === null ||
    !Number.isSafeInteger(tax) ||
    tax < 0 ||
    !active.length ||
    active.some(
      (i) => !i.agreedPriceUsd || i.agreedPriceUsd < 0 || !Number.isSafeInteger(i.agreedPriceUsd),
    )
  )
    return null
  const compensation = active.reduce((n, i) => n + i.agreedPriceUsd! * 100, 0)
  const service = gross - compensation - tax
  return service < 0 ? null : { compensation, service, tax, gross }
}

export function calculatePricing(
  quoteUsd: number | null,
  lines: CostLine[],
  p: Assumptions,
  taxCents = 0,
) {
  const missing = lines.filter((l) => l.usd === null).length
  const confirmed = lines.filter((l) => l.confirmed).length
  const laborCents = Math.round((p.minutes * p.hourlyCents) / 60)
  const baseCents = laborCents + p.modelCents + p.overheadCents + p.extraCents + p.processingFixedCents
  const processing = (usd: number) => Math.round((usd * p.processingBps) / 100)
  const operating = (usd: number) => baseCents + processing(usd)
  const costs =
    quoteUsd === null
      ? null
      : {
          grossUsd: quoteUsd,
          processingCents: processing(quoteUsd) + p.processingFixedCents,
          operatingCents: operating(quoteUsd),
        }
  const common = { missing, confirmed, laborCents, costs, taxCents }
  // A missing price is never a zero-cost delivery.
  if (missing || !lines.length) return { ...common, plan: null, totals: null }
  const procurementCents = lines.reduce((n, line) => n + line.usd! * 100, 0)
  // Payment charges round to cents. Test the adjacent integer to avoid
  // recommending an extra dollar when rounding puts it exactly at break-even.
  const minimum = (targetCents: number) => {
    const base = procurementCents + taxCents + baseCents + targetCents
    const candidate = Math.ceil((base * 100) / (10000 - p.processingBps))
    return candidate > 1 && (candidate - 1) * 100 >= base + processing(candidate - 1)
      ? candidate - 1
      : candidate
  }
  const breakEvenUsd = minimum(0)
  const suggestedUsd = Math.max(
    minimum(p.targetProfitCents),
    Math.ceil((procurementCents + taxCents + p.minimumFeeCents) / 100),
    Math.ceil((procurementCents * (10000 + p.targetBps) + taxCents * 10000) / 1_000_000),
  )
  const plan = { procurementCents, breakEvenUsd, suggestedUsd }
  if (!costs) return { ...common, plan, totals: null }
  const gross = costs.grossUsd * 100
  const feeCents = gross - procurementCents - taxCents
  const totalCents = procurementCents + taxCents + costs.operatingCents
  const profitCents = gross - totalCents
  return {
    ...common,
    plan,
    totals: {
      feeCents,
      totalCents,
      profitCents,
      shareBps: Math.round((feeCents * 10000) / gross),
      marginBps: Math.round((profitCents * 10000) / gross),
    },
  }
}
export type PricingResult = ReturnType<typeof calculatePricing>
export type PricingSnapshot = {
  policy: 'quote-v1' | 'quote-v2'
  assumptions: Assumptions
  lines: CostLine[]
  result: PricingResult
}
export function snapshot(
  quoteUsd: number,
  items: CostItem[],
  input: PricingInput,
  taxCents = 0,
): PricingSnapshot {
  const { estimates, ...assumptions } = input
  const lines = purchaseLines(items, estimates)
  return {
    policy: 'quote-v2',
    assumptions,
    lines,
    result: calculatePricing(quoteUsd, lines, assumptions, taxCents),
  }
}
export const usdCents = (cents: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100)
export const percentBps = (bps: number) => Number((bps / 100).toFixed(2)) + '%'
