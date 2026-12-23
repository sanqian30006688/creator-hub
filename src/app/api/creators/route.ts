import type { NextRequest } from 'next/server'
import { visitor, disclose } from '@/server/protection'
import { catalog } from '@/server/catalog'
import { endpoint, reply } from '@/server/http'
import { filters } from '@/contracts/http'
import { filterCards } from '@/domain/catalog'
export function GET(req: NextRequest) {
  return endpoint(req, async () => {
    const user = await visitor(req, 'creators')
    const p = req.nextUrl.searchParams
    const q = filters.parse({ ...Object.fromEntries(p), niche: p.getAll('niche') })
    if (user) q.pageSize = Math.min(q.pageSize, 12)
    const rows = await catalog(q.ids, user?.id, true)
    const result = q.ids
      ? q.ids.flatMap((id) => rows.find((c) => c.publicId === id) ?? [])
      : filterCards(rows, q)
    const start = (q.page - 1) * q.pageSize
    const items = q.ids ? result : result.slice(start, start + q.pageSize)
    await disclose(
      user?.id,
      items.filter((i) => !i.own).map((i) => i.publicId),
    )
    return reply({ items, total: result.length }, 200, {
      page: q.page,
      pageSize: q.pageSize,
      total: result.length,
      unavailableIds: q.ids?.filter((id) => !rows.some((c) => c.publicId === id)),
    })
  })
}
