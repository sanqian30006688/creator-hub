import { storeCards } from './market'
import { type Creator } from '@/generated/prisma/client'
import { mode, source, scope } from './config'
import { db } from './db'
import { personas } from '@/adapters/fixtures'
import { day, quote, estimate, type Metrics, type Language } from '@/domain/metrics'
import { distinctCreators, type Card } from '@/domain/catalog'
export function project(c: Creator, now = Date.now()): Card | null {
  if (
    !c.isActive ||
    mode() === 'x_review' ||
    !scope(c, 'display', now) ||
    (c.source === 'DIRECT' && !scope(c, 'commercial', now))
  )
    return null
  const m = c.audit as unknown as Partial<Metrics>
  const fresh = c.lastSampledAt && now - c.lastSampledAt.getTime() <= 14 * day
  const metrics: Metrics = {
    trueMedianViews: c.trueMedianViews === null ? null : Number(c.trueMedianViews),
    adDensityRatio: c.adDensityRatio,
    baitTweetRatio: c.baitTweetRatio,
    realEngagementScore: fresh ? c.realEngagementScore : null,
    bookmarkRate: c.bookmarkRate,
    engagementRate: c.engagementRate,
    viewSampleSize: m?.viewSampleSize ?? 0,
    replySampleSize: fresh ? (m?.replySampleSize ?? 0) : 0,
    observedCount: m?.observedCount ?? 0,
    bookmarkCount: m?.bookmarkCount ?? 0,
    engagementCount: m?.engagementCount ?? 0,
    high: fresh ? (m?.high ?? 0) : 0,
    low: fresh ? (m?.low ?? 0) : 0,
    trend: m?.trend ?? [],
  }
  const price = quote(
    c.publicPriceUsd,
    c.priceValidUntil?.getTime() ?? null,
    now,
    estimate(metrics, c.niches),
  )
  const p =
    c.source === 'DEMO'
      ? personas[c.publicId]
      : { style: c.contentStyle, profile: '创作者直接授权 · 指标未采集', products: [], works: [] }
  return {
    ...metrics,
    price,
    publicId: c.publicId,
    version: c.version,
    displayName: c.source === 'DEMO' ? '创作者 ' + c.publicId : c.publicId,
    niches: c.niches,
    lang: c.primaryLanguage as Language,
    asOf: (c.lastAnalyzedAt || c.createdAt).toISOString().slice(0, 10),
    style: p?.style || '待复核',
    profile: p?.profile || '暂无公开画像',
    products: p?.products || [],
    works: p?.works || [],
    examples: [
      metrics.high ? '读者询问了具体操作步骤和使用限制。' : '',
      metrics.low ? '部分回复只有简短的赞美，缺少具体反馈。' : '',
    ].filter(Boolean),
  }
}
// Only authenticated members can discover a self-service listing. Never publish it
// into the separate managed catalog or change the scope of the creator's consent.
export async function catalog(ids?: string[], viewerId?: string, includeOptions = false) {
  if (mode() === 'x_review') return []
  const managed = await db().creator.findMany({
    where: {
      source: source(),
      isActive: true,
      NOT: { publicId: { startsWith: 'store_' } },
      ...(ids && { publicId: { in: ids } }),
    },
  })
  const visible = managed.flatMap((row) => {
    const card = project(row)
    return card ? [{ id: row.id, card }] : []
  })
  if (!viewerId) return visible.map((v) => v.card)
  const [links, stores] = await Promise.all([
    visible.length
      ? db().stripeRecipient.findMany({
          where: { creatorId: { in: visible.map((v) => v.id) }, memberId: { not: null } },
          select: { creatorId: true, memberId: true },
        })
      : [],
    storeCards(viewerId, ids),
  ])
  // A verified binding is the only reliable association. Names are not identities.
  const owners = new Map(links.map((l) => [l.creatorId, l.memberId]))
  const standalone = new Map(stores.map((s) => [s.owner, s.card]))
  const cards = visible.map(({ id, card }) => {
    const owner = owners.get(id)
    if (owner) {
      card.own = owner === viewerId
      const same = standalone.get(owner)
      if (same && !ids) {
        card.alternateStoreId = same.store!.id
      }
    }
    return card
  })
  const options = [...cards, ...standalone.values()]
  return includeOptions ? options : distinctCreators(options)
}
