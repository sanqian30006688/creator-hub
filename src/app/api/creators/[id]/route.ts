import type { NextRequest } from 'next/server'
import { visitor, disclose } from '@/server/protection'
import { catalog } from '@/server/catalog'
import { endpoint, guard, reply } from '@/server/http'
export function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return endpoint(req, async () => {
    const user = await visitor(req, 'creators')
    const { id } = await params
    guard(/^[a-zA-Z0-9_-]{1,50}$/.test(id), '无效的达人代号', 'INVALID_INPUT', 400)
    const [c] = await catalog([id], user?.id)
    guard(c, '该创作者已下架', 'NOT_FOUND', 404)
    if (!c.own) await disclose(user?.id, [c.publicId])
    return reply({ ...c, evidenceSummary: c.examples, representativeWorks: c.works })
  })
}
