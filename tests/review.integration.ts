import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isolated, rightsUntil, fakeMeter, fakeModel } from './isolated'
import { register, intake } from '../src/server/creators'
import { catalog, project } from '../src/server/catalog'
import { batchCreators } from '../src/server/batch'
import { clientOrders } from '../src/server/reports'
import { overview } from '../src/server/operations'
import { estimateJob } from '../src/server/jobs'
import { xClient } from '../src/adapters/x'
import { prepareReview } from '../src/server/x-review'
import { day } from '../src/domain/metrics'
const client = await isolated('x_review')
test('Internal X review checks scope, projection, samples, evidence and account removal', async () => {
  const row = await register(
    intake.parse({
      source: 'X_API',
      reference: 'grant-456',
      rightsUntil,
      approved: true,
      username: '@test_author',
      allowModel: true,
    }),
  )
  await assert.rejects(overview(), { code: 'SOURCE_NOT_ALLOWED' })
  await assert.rejects(clientOrders(null), { code: 'SOURCE_NOT_ALLOWED' })
  await assert.rejects(batchCreators({}), { code: 'SOURCE_NOT_ALLOWED' })
  const target = row.id
  const find = () => client.creator.findUniqueOrThrow({ where: { id: target } })
  await assert.rejects(estimateJob({ target, kind: 'sync', version: 1 }), { code: 'SOURCE_NOT_ALLOWED' })
  const posts = Array.from({ length: 8 }, (_, i) => ({
    id: String(100 + i),
    author_id: '50',
    text: 'Example @someone code review ' + i,
    created_at: new Date(Date.now() - 3 * day - i * 1000).toISOString(),
    paid_partnership: i === 0,
    public_metrics: { impression_count: 100 + i, reply_count: 5, repost_count: 1 },
  }))
  let hidden = false
  let pages = 0
  const x = xClient(fakeMeter, async (url, opts) => {
    const u = new URL(String(url))
    assert.equal(u.origin, 'https://api.x.com')
    assert.equal(opts?.redirect, 'error')
    assert.ok(!u.searchParams.has('expansions'))
    if (u.pathname.endsWith('/tweets')) {
      pages++
      if (pages === 1) return Response.json({ data: posts, meta: { next_token: 'initial' } })
      assert.equal(u.searchParams.get('since_id'), '107')
      if (pages === 2)
        return Response.json({ data: [{ ...posts[0], id: '109' }], meta: { next_token: 'more' } })
      assert.equal(u.searchParams.get('pagination_token'), 'more')
      return Response.json({
        data: [
          { ...posts[0], id: '108' },
          { ...posts[0], id: '109' },
        ],
      })
    }
    if (u.pathname.includes('search/recent')) {
      const root = u.searchParams.get('query')!.split(' ')[0].split(':')[1]
      return Response.json({
        data: Array.from({ length: 7 }, (_, i) => ({
          id: root + i,
          text: 'How do I use this?',
          author_id: i === 0 ? '50' : '400',
          created_at: posts[0].created_at,
          referenced_posts: [{ type: 'replied_to', id: i === 1 ? '999' : root }],
        })),
      })
    }
    return Response.json({
      data: [{ id: '50', username: 'test_author', protected: hidden, pinned_post_id: '101' }],
    })
  })
  const update = async (version: number, analyze: boolean) => {
    const prepared = await prepareReview(
      target,
      version,
      analyze,
      x,
      fakeModel((raw) => {
        assert.doesNotMatch(raw, /@someone|test_author|author_id/)
        const body = JSON.parse(raw) as { id: string; text: string }[]
        if (body[0].id.startsWith('r'))
          return { replies: body.map((r) => ({ id: r.id, evidence: 'How', quality: 'H' })) }
        return {
          posts: body.map((p) => ({ id: p.id, promoQuote: null, baitQuote: null })),
          niches: ['AI_CODING'],
          contentStyle: '教程',
          audienceSummary: null,
          bestForProducts: [],
        }
      }),
    )
    await client.$transaction(async (tx) =>
      tx.creator.update({
        where: { id: target, version },
        data: { ...(await prepared(tx)), version: { increment: 1 } },
      }),
    )
  }
  await update(1, false)
  assert.equal((await find()).lastTweetId, '107')
  await update(2, false)
  assert.equal((await find()).lastTweetId, '109')
  assert.equal(await client.tweet.count(), 10)
  await update(3, true)
  const creator = await find()
  assert.equal(creator.trueMedianViews, 105n)
  assert.equal(creator.realEngagementScore, 100)
  assert.equal(await client.tweetReply.count(), 10)
  assert.equal((await client.tweetReply.findFirstOrThrow()).text, null)
  assert.equal(project({ ...creator, isActive: true }), null)
  assert.deepEqual(await catalog(), [])
  hidden = true
  await assert.rejects(update(4, false), { code: 'X_PROTECTED' })
  assert.equal(await client.tweetReply.count(), 0)
  assert.equal(await client.tweet.count(), 0)
  assert.equal(await client.creator.count(), 0)
})
