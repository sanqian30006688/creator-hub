import { type Niche, type Language, type Price, type Metrics } from './metrics'
import type { Currency, Format } from './deals'
export type StoreCard = {
  id: string
  availableOn: string
  through: string
  rates: { currency: Currency; format: Format; gross: number; usd: number }[]
}
export type Card = Metrics & {
  own?: boolean
  store?: StoreCard
  alternateStoreId?: string
  publicId: string
  version: number
  displayName: string
  lang: Language
  niches: Niche[]
  price: Price | null
  asOf: string
  style: string
  profile: string
  products: string[]
  examples: string[]
  works: string[]
}
export const cartEligible = (c: Card) => !c.own && !c.store
export const storeKey = (id: string) => 'store_' + id
export const exposureKey = (id: string) => (id.startsWith('store_') ? 'store:' + id.slice(6) : id)
// Filter the two offer types before collapsing verified duplicates, so a cheaper
// self-service option still qualifies when a managed quote exceeds the budget.
export function distinctCreators(rows: Card[]) {
  const linked = new Set(rows.flatMap((c) => (c.alternateStoreId ? [c.alternateStoreId] : [])))
  return rows.filter((c) => !c.store || !linked.has(c.store.id))
}
export type Ranked = { creator: Card; reason: string; format: 'POST' | 'THREAD' | 'VIDEO' }
export type Match = {
  matchId: string
  product: { summary: string; sellingPoints: string[] }
  mode: 'demo' | 'rules' | 'claude'
  ranked: Ranked[]
  emptyReason?: 'NO_CREATORS' | 'NO_PRICES'
  suggestedIds: string[]
  remainingUsd: number | null
  warnings: string[]
}
export function total(rows: Card[]) {
  const sum = rows.reduce(
    (a, c) => ({
      min: a.min + (c.price?.minUsd ?? 0),
      max: a.max + (c.price?.maxUsd ?? 0),
      unknown: a.unknown + Number(!c.price),
      views: a.views + (c.trueMedianViews ?? 0),
      coverage: a.coverage + Number(c.trueMedianViews !== null),
    }),
    { min: 0, max: 0, unknown: 0, views: 0, coverage: 0 },
  )
  return { ...sum, views: sum.coverage ? sum.views : null }
}
export function suggest(budget: number, cart: Card[], ranked: Card[]) {
  const used = total(cart),
    ids = new Set(cart.map((c) => c.publicId))
  if (used.unknown) return { suggestedIds: [] as string[], remainingUsd: null }
  let balance = budget - used.max
  const add: string[] = []
  for (const c of ranked) {
    if (
      !cartEligible(c) ||
      ids.size >= 20 ||
      ids.has(c.publicId) ||
      !c.price ||
      c.price.maxUsd > balance
    )
      continue
    balance -= c.price.maxUsd
    ids.add(c.publicId)
    add.push(c.publicId)
  }
  return { suggestedIds: add, remainingUsd: balance }
}
export type Filters = {
  niche?: string[]
  lang?: string
  minViews?: number
  minScore?: number
  minPrice?: number
  maxPrice?: number
  sort?: string
}
export function filterCards(rows: Card[], f: Filters) {
  const value = (c: Card) =>
    f.sort === 'views'
      ? c.trueMedianViews
      : f.sort === 'value'
        ? c.price && c.trueMedianViews
          ? (-1000 * c.price.maxUsd) / c.trueMedianViews
          : null
        : c.realEngagementScore
  return distinctCreators(
    rows.filter(
      (c) =>
        (!f.niche?.length || c.niches.some((k) => f.niche!.includes(k))) &&
        (!f.lang || c.lang === f.lang) &&
        (!c.store ||
          c.store.rates.some(
            (r) =>
              (f.minPrice === undefined || r.usd >= f.minPrice) &&
              (f.maxPrice === undefined || r.usd <= f.maxPrice),
          )) &&
        (f.minViews === undefined || (c.trueMedianViews !== null && c.trueMedianViews >= f.minViews)) &&
        (f.minScore === undefined ||
          (c.realEngagementScore !== null && c.realEngagementScore >= f.minScore)) &&
        (f.minPrice === undefined || (c.price && c.price.maxUsd >= f.minPrice)) &&
        (f.maxPrice === undefined || (c.price && c.price.minUsd <= f.maxPrice)),
    ),
  ).sort(
    (a, b) => (value(b) ?? -Infinity) - (value(a) ?? -Infinity) || a.publicId.localeCompare(b.publicId),
  )
}
