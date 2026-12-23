import { day } from './metrics'
export type PageCursor = { since: string | null; highest: string | null; next: string | null }
export type Page<T> = { data: T[]; next: string | null }
export type Incoming = { id: string; createdAt: number }
export type DirectReply = Incoming & { authorId: string; parentId: string; text: string }

// Only commit the watermark after the last page. Persist progress with each page's rows.
export function takePage<T extends Incoming>(cursor: PageCursor, page: Page<T>) {
  const rows = new Map<string, T>()
  let high = cursor.highest ?? cursor.since
  for (const post of page.data) {
    if (!/^\d+$/.test(post.id)) throw Error('Invalid source ID')
    if (cursor.since && BigInt(post.id) <= BigInt(cursor.since)) continue
    rows.set(post.id, post)
    if (!high || BigInt(post.id) > BigInt(high)) high = post.id
  }
  return {
    rows: [...rows.values()],
    cursor: { since: page.next ? cursor.since : high, highest: high, next: page.next },
  }
}
export function directReplies(root: string, author: string, page: DirectReply[]) {
  const rows = new Map<string, DirectReply>()
  for (const r of page.slice(0, 25)) {
    if (r.parentId === root && r.authorId !== author && !rows.has(r.id) && r.text.trim())
      rows.set(r.id, r)
  }
  return [...rows.values()]
}
export function eligibleForRefresh(createdAt: number, metricsAt: number | null, now: number) {
  const mature = createdAt + 2 * day
  return mature <= now && (!metricsAt || metricsAt < mature)
}
export function validateEvidence(
  records: { id: string; text: string }[],
  output: { id: string; evidence: string }[],
) {
  const inputs = new Map(records.map((r) => [r.id, r.text]))
  if (output.length !== records.length) throw Error('Missing result')
  for (const row of output) {
    if (!row.evidence || !inputs.get(row.id)?.includes(row.evidence))
      throw Error('Unknown or ungrounded result')
    inputs.delete(row.id)
  }
}
