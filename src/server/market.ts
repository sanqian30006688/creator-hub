import type { Prisma } from '@/generated/prisma/client'
import { storedOffers } from '@/contracts/deals'
import { storeKey, type Card } from '@/domain/catalog'
import { referenceCnyPerUsd } from '@/domain/creator-pricing'
import { dateOf, formats, quote, storeAlias } from '@/domain/deals'
import { audit, niches, type Niche } from '@/domain/metrics'
import { db } from './db'

export function listedStores(today: Date) {
  return {
    listed: true,
    reviewStatus: 'approved',
    through: { gte: today },
    member: { disabledAt: null },
  } satisfies Prisma.CreatorStoreWhereInput
}

const labels = new Map((Object.keys(niches) as Niche[]).map((n) => [String(niches[n]), n]))
labels.set('智能体', 'AI_AGENTS')
export const storeNiche = (topic: string) => labels.get(topic) ?? 'OTHER'

export async function storeCards(viewerId: string, ids?: string[]) {
  const keys = ids?.filter((id) => id.startsWith('store_')).map((id) => id.slice(6))
  if (keys && !keys.length) return []
  const records = await db().creatorStore.findMany({
    where: { ...listedStores(new Date(dateOf())), ...(keys && { id: { in: keys } }) },
    select: {
      id: true,
      version: true,
      topics: true,
      intro: true,
      availableOn: true,
      through: true,
      updatedAt: true,
      memberId: true,
      offers: true,
    },
  })
  return records.flatMap((s) => {
    const parsed = storedOffers.safeParse(s.offers)
    if (!parsed.success) return []
    const rates = parsed.data
      .map(({ currency, format, net }) => {
        const gross = quote(currency, net)!.gross
        // Round up only for USD budget comparison. The quoted total stays in its original currency.
        const usd = (currency === 'USD' ? gross : Math.ceil(gross / referenceCnyPerUsd)) / 100
        return { currency, format, gross, usd }
      })
      .sort((a, b) => a.usd - b.usd)
    const card: Card = {
      ...audit([], [], Date.now(), null),
      publicId: storeKey(s.id),
      version: s.version,
      displayName: storeAlias(s.id),
      own: s.memberId === viewerId,
      store: { id: s.id, availableOn: dateOf(s.availableOn), through: dateOf(s.through), rates },
      lang: 'other',
      niches: [storeNiche(s.topics)],
      price: { source: 'PUBLIC', minUsd: rates[0].usd, maxUsd: rates[rates.length - 1].usd },
      asOf: dateOf(s.updatedAt),
      style: [...new Set(rates.map((r) => formats[r.format]))].join(' / '),
      profile: s.intro,
      products: [],
      examples: [],
      works: [],
    }
    return [{ owner: s.memberId, card }]
  })
}
