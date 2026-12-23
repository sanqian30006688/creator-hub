import { z } from 'zod'
import { metered, type Meter } from '@/server/budget'
import { Problem } from '@/server/http'
import { directReplies, type PageCursor } from '@/domain/sync'
const id = z.string().regex(/^\d{1,22}$/)
const count = z.number().int().nonnegative().nullish()
const user = z
  .object({
    id,
    username: z.string(),
    protected: z.boolean(),
    pinned_tweet_id: id.optional(),
    pinned_post_id: id.optional(),
  })
  .transform((u) => ({ ...u, pinned_tweet_id: u.pinned_tweet_id ?? u.pinned_post_id }))
const refs = z.array(z.object({ id, type: z.string() })).optional()
const tweet = z
  .object({
    id,
    text: z.string(),
    author_id: id,
    created_at: z.iso.datetime(),
    conversation_id: id.optional(),
    referenced_tweets: refs,
    referenced_posts: refs,
    public_metrics: z
      .object({
        impression_count: count,
        like_count: count,
        reply_count: count,
        retweet_count: count,
        repost_count: count,
        bookmark_count: count,
        quote_count: count,
      })
      .optional(),
    paid_partnership: z.boolean().optional(),
  })
  .transform((p) => ({ ...p, referenced_tweets: p.referenced_tweets ?? p.referenced_posts }))
export function xClient(meter: Meter = metered, transport: typeof fetch = fetch) {
  const modern = process.env.X_FIELD_STYLE === 'post'
  const fields: Record<string, string> = {
    [modern ? 'post.fields' : 'tweet.fields']:
      'created_at,author_id,conversation_id,public_metrics,paid_partnership,' +
      (modern ? 'referenced_posts' : 'referenced_tweets'),
  }
  async function get<T>(
    path: string,
    params: Record<string, string>,
    schema: z.ZodType<T>,
    limit: number,
    unit = 5000,
  ) {
    const url = new URL('https://api.x.com/2/' + path)
    url.search = new URLSearchParams(params).toString()
    return meter('X', limit * unit, async () => {
      const res = await transport(url, {
        headers: { Authorization: 'Bearer ' + process.env.X_API_BEARER_TOKEN },
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        cache: 'no-store',
      })
      if (!res.ok)
        throw new Problem(
          503,
          res.status === 429 ? 'X_RATE_LIMIT' : 'X_HTTP_' + res.status,
          'X 读取失败',
        )
      const body = z
        .object({
          data: z.array(schema).max(limit).optional(),
          errors: z.array(z.unknown()).optional(),
          meta: z
            .object({ next_token: z.string().optional(), result_count: z.number().optional() })
            .optional(),
        })
        .parse(await res.json())
      if (body.errors?.length || (!body.data && body.meta?.result_count !== 0))
        throw new Problem(503, 'X_INCOMPLETE', 'X 返回不完整')
      return {
        value: { data: body.data || [], next: body.meta?.next_token ?? null },
        cost: unit * (body.data?.length || 0),
      }
    })
  }
  return {
    async account(username: string, uid: string | null) {
      const field = { 'user.fields': modern ? 'protected,pinned_post_id' : 'protected,pinned_tweet_id' }
      const page = uid
        ? await get('users', { ...field, ids: id.parse(uid) }, user, 1, 10000)
        : await get('users/by', { ...field, usernames: username }, user, 1, 10000)
      const u = page.data[0]
      if (!u || (uid ? u.id !== uid : u.username.toLowerCase() !== username.toLowerCase()))
        throw Error('账号无法确认')
      return u
    },
    async timeline(uid: string, cursor: PageCursor, start: Date | null) {
      const page = await get(
        'users/' + id.parse(uid) + '/tweets',
        {
          ...fields,
          exclude: 'retweets,replies',
          max_results: '30',
          ...(cursor.since
            ? { since_id: cursor.since }
            : start
              ? { start_time: start.toISOString() }
              : {}),
          ...(cursor.next && { pagination_token: cursor.next }),
        },
        tweet,
        30,
      )
      return { ...page, data: page.data.map((p) => ({ ...p, createdAt: Date.parse(p.created_at) })) }
    },
    async refresh(ids: string[]) {
      if (!ids.length) return []
      const page = await get(
        'tweets',
        { ...fields, ids: z.array(id).max(30).parse(ids).join(',') },
        tweet,
        ids.length,
      )
      if (
        new Set(page.data.map((t) => t.id)).size !== ids.length ||
        page.data.some((t) => !ids.includes(t.id))
      )
        throw Error('复查不完整')
      return page.data
    },
    async replies(root: string, author: string) {
      const page = await get(
        'tweets/search/recent',
        {
          ...fields,
          query: 'conversation_id:' + id.parse(root) + ' is:reply -is:retweet',
          max_results: '25',
        },
        tweet,
        25,
      )
      return directReplies(
        root,
        author,
        page.data.map((t) => ({
          id: t.id,
          text: t.text,
          authorId: t.author_id,
          createdAt: Date.parse(t.created_at),
          parentId: t.referenced_tweets?.find((r) => r.type === 'replied_to')?.id || '',
        })),
      )
    },
  }
}
export type XPost = z.infer<typeof tweet>
