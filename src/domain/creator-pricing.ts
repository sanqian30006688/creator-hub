import type { Currency, Format } from './deals'

// Each tier starts at the specified follower count. Prices are creator pay in whole CNY.
export const creatorTiers = [
  { from: 500, POST: [50, 100], THREAD: [100, 200], VIDEO: [200, 400] },
  { from: 1000, POST: [100, 250], THREAD: [200, 450], VIDEO: [400, 800] },
  { from: 5000, POST: [250, 500], THREAD: [400, 800], VIDEO: [600, 1500] },
  { from: 10000, POST: [500, 1200], THREAD: [800, 2000], VIDEO: [1500, 3500] },
  { from: 50000, POST: [1200, 2500], THREAD: [2000, 4000], VIDEO: [3000, 6000] },
  { from: 100000, POST: [2500, null], THREAD: [4000, null], VIDEO: [6000, null] },
] as const

// Fixed reference for suggestions only (2026-12-15). Never convert a submitted amount.
export const referenceCnyPerUsd = 6.7066
export function creatorTier(followers: number | null) {
  if (followers === null || !Number.isSafeInteger(followers)) return null
  return creatorTiers.findLast((tier) => followers >= tier.from) ?? null
}

export function tierLabel(tier: (typeof creatorTiers)[number]) {
  const next = creatorTiers.find((t) => t.from > tier.from)
  return (
    tier.from.toLocaleString('zh-CN') +
    (next ? '–' + (next.from - 1).toLocaleString('zh-CN') : ' 及以上')
  )
}

export function creatorRate(tier: (typeof creatorTiers)[number], format: Format, currency: Currency) {
  const [low, high] = tier[format]
  const units = (yuan: number) => (currency === 'CNY' ? yuan : Math.round(yuan / referenceCnyPerUsd))
  return {
    min: units(low),
    max: high === null ? null : units(high),
    suggested: units(high === null ? low : (low + high) / 2),
  }
}

// Each row keeps separate drafts so switching a unit never silently relabels the amount.
export type RateDraft = { currency: Currency; format: Format; values: Record<string, string> }
export const draftAmount = (row: RateDraft) => row.values[row.currency + row.format] ?? ''
export function setDraftAmount(row: RateDraft, value: string): RateDraft {
  return { ...row, values: { ...row.values, [row.currency + row.format]: value } }
}
