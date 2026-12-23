import { xClient, type XPost } from '@/adapters/x'
import { complete, redacted } from '@/adapters/claude'
import { day } from '@/domain/metrics'
import { eligibleForRefresh, takePage, validateEvidence, type PageCursor } from '@/domain/sync'
import { Prisma, type Creator } from '@/generated/prisma/client'
import { db } from './db'
import { guard, Problem, random } from './http'
import { scope } from './config'
import { withdraw } from './creators'
import { recompute } from './analysis'

type Tx = Prisma.TransactionClient
export function postData(t: XPost, uid: string, now: Date) {
  guard(t.author_id === uid, '账号与帖子不符')
  const m = t.public_metrics
  return {
    publishedAt: new Date(t.created_at),
    text: redacted(t.text).slice(0, 1800),
    conversationId: t.conversation_id,
    isOriginal: !t.referenced_tweets?.length,
    metricsAt: now,
    paidPartnership: t.paid_partnership ?? null,
    impressionCount: m?.impression_count ?? null,
    likeCount: m?.like_count ?? null,
    replyCount: m?.reply_count ?? null,
    retweetCount: m?.retweet_count ?? m?.repost_count ?? null,
    quoteCount: m?.quote_count ?? null,
    bookmarkCount: m?.bookmark_count ?? null,
  }
}
export async function reviewTarget(id: string, version: number, analyze: boolean) {
  const c = await db().creator.findUnique({ where: { id, source: 'X_API', version } })
  guard(
    c && c.username && scope(c, 'read') && (!analyze || (scope(c, 'model') && scope(c, 'analyze'))),
    '需核对资料版本和用途授权',
    'SOURCE_NOT_ALLOWED',
    403,
  )
  return c
}
export async function prepareReview(
  id: string,
  version: number,
  analyze: boolean,
  x = xClient(),
  model = complete,
) {
  const check = () => reviewTarget(id, version, analyze)
  const c = await check(),
    now = new Date()
  const user = await x.account(c.username!, c.xUserId)
  if (user.protected) {
    await withdraw(id, version, 'protected')
    throw new Problem(403, 'X_PROTECTED', '来源受保护，已清理资料')
  }
  const pin = user.pinned_tweet_id ?? null
  if (analyze) {
    guard(c.xUserId === user.id && c.lastSyncedAt, '请先同步公开资料', 'SYNC_FIRST')
    return classify(c, pin, now, x, model, check)
  }
  const previous = c.audit as { cursor?: PageCursor; initialTruncated?: boolean } | null
  let cursor: PageCursor = previous?.cursor ?? { since: c.lastTweetId, highest: null, next: null }
  let initialTruncated = !!previous?.initialTruncated
  const posts = new Map<string, XPost>()
  for (let i = 0; i < (c.lastSyncedAt ? 3 : 1); i++) {
    await check()
    const page = await x.timeline(user.id, cursor, c.lastSyncedAt)
    if (!c.lastSyncedAt) {
      initialTruncated = !!page.next
      page.next = null
    }
    const step = takePage(cursor, page)
    cursor = step.cursor
    for (const p of step.rows) posts.set(p.id, p)
    if (!cursor.next) break
  }
  const prior = await db().tweet.findMany({
    where: { creatorId: id, publishedAt: { gte: new Date(+now - 90 * day) } },
    orderBy: { publishedAt: 'desc' },
    select: { id: true, publishedAt: true, metricsAt: true },
  })
  const ids = prior
    .filter(
      (t) =>
        !posts.has(t.id) && eligibleForRefresh(+t.publishedAt, t.metricsAt?.getTime() ?? null, +now),
    )
    .slice(0, 30)
    .map((t) => t.id)
  await check()
  for (const t of await x.refresh(ids)) posts.set(t.id, t)
  return async (tx: Tx) => {
    await tx.tweet.deleteMany({
      where: { creatorId: id, publishedAt: { lt: new Date(+now - 90 * day) } },
    })
    for (const t of posts.values()) {
      const data = postData(t, user.id, now)
      if (+data.publishedAt < +now - 90 * day) continue
      await tx.tweet.upsert({
        where: { id: t.id, creatorId: id },
        create: { id: t.id, creatorId: id, ...data },
        update: { ...data, isBaitTweet: null, isSponsoredAd: null, classifiedAt: null },
      })
    }
    return {
      xUserId: user.id,
      username: user.username,
      name: user.username,
      pinKnown: true,
      pinnedPostId: pin,
      lastSyncedAt: cursor.next ? c.lastSyncedAt : now,
      lastTweetId: cursor.since,
      lastAnalyzedAt: null,
      trueMedianViews: null,
      realEngagementScore: null,
      audit: { cursor, initialTruncated },
    }
  }
}
async function classify(
  c: Creator,
  pin: string | null,
  now: Date,
  x: ReturnType<typeof xClient>,
  model: typeof complete,
  check: () => Promise<Creator>,
) {
  const meta = c.audit as { cursor?: PageCursor; initialTruncated?: boolean } | null
  guard(!meta?.cursor?.next, '请完成分页同步', 'SYNC_FIRST')
  const rows = (
    await db().tweet.findMany({
      where: {
        creatorId: c.id,
        isOriginal: true,
        isVisible: true,
        publishedAt: { gte: new Date(+now - 90 * day), lte: new Date(+now - 2 * day) },
      },
      orderBy: { publishedAt: 'desc' },
    })
  )
    .filter(
      (t) => t.id !== pin && t.text?.trim() && t.metricsAt && +t.metricsAt >= +t.publishedAt + 2 * day,
    )
    .slice(0, 30)
  guard(rows.length, '暂无满 48 小时的非置顶原创帖', 'NO_SAMPLE')
  const inputs = rows.map((t, i) => ({ id: 'p' + i, text: t.text!.slice(0, 660) }))
  await check()
  const result = await model('content', inputs)
  guard(result.posts.length === rows.length, '帖子数量不匹配')
  const labeled = rows.map((t, i) => {
    const tag = result.posts.find((p) => p.id === inputs[i].id)
    guard(
      tag && [tag.baitQuote, tag.promoQuote].every((q) => !q || inputs[i].text.includes(q)),
      '帖子证据无效',
      'INVALID_EVIDENCE',
    )
    return { t, bait: !!tag.baitQuote, promo: !!t.paidPartnership || !!tag.promoQuote }
  })
  const roots = labeled
    .filter(
      ({ t, bait, promo }) =>
        !bait &&
        !promo &&
        t.impressionCount !== null &&
        +t.publishedAt > +now - 7 * day &&
        t.replyCount !== 0n,
    )
    .sort((a, b) => Number(b.t.impressionCount! - a.t.impressionCount!))
    .slice(0, 2)
  const replies = []
  for (const { t } of roots) {
    await check()
    replies.push(...(await x.replies(t.id, c.xUserId!)))
  }
  const texts = replies.map((r, i) => ({ id: 'r' + i, text: redacted(r.text).slice(0, 320) }))
  await check()
  const labels = texts.length ? (await model('replies', texts)).replies : []
  validateEvidence(texts, labels)
  const sampleId = random()
  const data = replies.map((r, i) => ({
    id: r.id,
    tweetId: r.parentId,
    publishedAt: new Date(r.createdAt),
    sampleId,
    quality: labels.find((l) => l.id === texts[i].id)!.quality,
  }))
  return async (tx: Tx) => {
    await tx.tweetReply.deleteMany({ where: { tweet: { creatorId: c.id } } })
    await tx.tweet.updateMany({
      where: { creatorId: c.id },
      data: { isBaitTweet: null, isSponsoredAd: null, classifiedAt: null },
    })
    for (const { t, bait, promo } of labeled)
      await tx.tweet.update({
        where: { id: t.id },
        data: { isBaitTweet: bait, isSponsoredAd: promo, classifiedAt: now },
      })
    if (data.length) await tx.tweetReply.createMany({ data })
    const lastSampledAt = roots.length ? now : null
    const computed = await recompute(
      tx,
      { ...c, pinnedPostId: pin, lastSampledAt, niches: result.niches },
      now,
    )
    return {
      ...computed,
      pinnedPostId: pin,
      lastSampledAt,
      niches: result.niches,
      contentStyle: result.contentStyle,
      estimatedMinUsd: null,
      estimatedMaxUsd: null,
      audit: { ...meta, ...computed.audit } as Prisma.InputJsonObject,
    }
  }
}
