import type { Prisma, Creator } from '@/generated/prisma/client'
import { audit, estimate, pricePolicy, type Reply, type Sample } from '@/domain/metrics'
import { fixture } from '@/adapters/fixtures'
import { eligibleForRefresh } from '@/domain/sync'
type Tx = Prisma.TransactionClient

// Synthetic feed entries have stable IDs; repeating a sync does not insert duplicates.
export async function syncDemo(tx: Tx, c: Creator, now: Date) {
  const { samples, replies, sampledAt } = fixture(c.publicId, +now)
  const result = await tx.tweet.createMany({
    skipDuplicates: true,
    data: samples.map((p) => ({
      id: p.id,
      creatorId: c.id,
      publishedAt: new Date(p.date),
      metricsAt: now,
      classifiedAt: now,
      text: 'private_excerpt_' + p.id,
      isOriginal: p.original,
      isBaitTweet: p.bait,
      isSponsoredAd: p.promo,
      impressionCount: p.views,
      bookmarkCount: p.saves,
      likeCount: p.likes,
      replyCount: p.replies,
      retweetCount: p.shares,
    })),
  })
  await tx.tweetReply.createMany({
    skipDuplicates: true,
    data: replies.map((r, k) => ({
      id: c.publicId + '-r' + k,
      tweetId: r.postId,
      sampleId: c.publicId + '-sample',
      quality: r.quality,
      publishedAt: new Date(sampledAt),
    })),
  })
  const stored = await tx.tweet.findMany({
    where: { creatorId: c.id },
    select: { id: true, metricsAt: true, publishedAt: true },
  })
  const ids = stored
    .filter((t) => eligibleForRefresh(+t.publishedAt, t.metricsAt?.getTime() ?? null, +now))
    .map((t) => t.id)
  if (ids.length) await tx.tweet.updateMany({ where: { id: { in: ids } }, data: { metricsAt: now } })
  return {
    lastSyncedAt: now,
    pinKnown: true,
    pinnedPostId: samples.find((p) => p.pinned)?.id ?? null,
    ...(result.count ? { lastSampledAt: new Date(sampledAt) } : {}),
  }
}
export async function recompute(tx: Tx, c: Creator, now: Date) {
  const rows = await tx.tweet.findMany({
    where: { creatorId: c.id },
    orderBy: { publishedAt: 'desc' },
    include: { replies: true },
  })
  if (!rows.length || !c.pinKnown) throw Error('请先同步样本')
  const number = (v: bigint | null) => (v === null ? null : Number(v))
  const samples: Sample[] = rows.map((t) => ({
    id: t.id,
    date: +t.publishedAt,
    metricsAt: t.metricsAt?.getTime() ?? null,
    original: t.isOriginal === true,
    visible: t.isVisible,
    pinned: t.id === c.pinnedPostId,
    bait: t.isBaitTweet,
    promo: t.paidPartnership || t.isSponsoredAd,
    views: number(t.impressionCount),
    likes: number(t.likeCount),
    shares: number(t.retweetCount),
    saves: number(t.bookmarkCount),
    replies: number(t.replyCount),
  }))
  const replies: Reply[] = rows.flatMap((t) =>
    t.replies.flatMap((r) =>
      r.quality === 'H' || r.quality === 'M' || r.quality === 'L'
        ? [{ postId: t.id, quality: r.quality }]
        : [],
    ),
  )
  const m = audit(samples, replies, +now, c.lastSampledAt?.getTime() ?? null)
  const price = estimate(m, c.niches)
  return {
    audit: { ...m, policyVersion: pricePolicy },
    trueMedianViews: m.trueMedianViews,
    realEngagementScore: m.realEngagementScore,
    bookmarkRate: m.bookmarkRate,
    engagementRate: m.engagementRate,
    adDensityRatio: m.adDensityRatio,
    baitTweetRatio: m.baitTweetRatio,
    estimatedMinUsd: price?.minUsd ?? null,
    estimatedMaxUsd: price?.maxUsd ?? null,
    lastAnalyzedAt: now,
  }
}
