import { createHmac, randomBytes } from 'node:crypto'
import { isIP } from 'node:net'
import ipaddr from 'ipaddr.js'

// HTTPS beta is a loopback-only origin behind Cloudflare Tunnel. Never trust a client-supplied XFF chain.
const ephemeral = randomBytes(32)
export function requestSource(headers: Headers) {
  if (process.env.APP_MODE !== 'direct' || process.env.ENABLE_HTTPS_BETA !== 'true') return null
  const raw = headers.get('cf-connecting-ip')?.trim() ?? ''
  if (!raw || raw.length > 45 || raw.includes('%') || !isIP(raw)) return 'unattributed'
  const ip = ipaddr.process(raw)
  const bytes = ip.toByteArray()
  // Aggregate rotating IPv6 privacy addresses within the same /64.
  const network = ip.kind() === 'ipv6' ? bytes.slice(0, 8) : bytes
  return createHmac('sha256', process.env.SESSION_SECRET || ephemeral)
    .update('ingress-v1:')
    .update(Buffer.from(network))
    .digest('hex')
    .slice(0, 32)
}

type Bucket = { used: number; until: number }
export function windowLimiter(capacity = 8192) {
  const counters = new Map<string, Bucket>()
  // All entries have a 60s TTL, so insertion order is also expiry order.
  return (key: string, limit: number, now = Date.now()) => {
    for (const [k, v] of counters) {
      if (v.until > now) break
      counters.delete(k)
    }
    const b = counters.get(key)
    if (!b) {
      if (counters.size >= capacity) return false
      counters.set(key, { used: 1, until: now + 60000 })
      return true
    }
    if (b.used >= limit) return false
    b.used++
    return true
  }
}

const allow = windowLimiter()
export function allowSource(source: string, path: string, method: string) {
  if (!allow(source, 180)) return false
  const read = method === 'GET' || method === 'HEAD'
  if (path === '/api/admin/session' && !read) return allow(source + ':operator', 6)
  if (path === '/api/login/session') return allow(source + ':session', 24)
  if (path.startsWith('/api/login/')) return allow(source + ':auth', 16)
  if (path === '/api/ai/match') return allow(source + ':match', 8)
  if (path === '/api/campaigns' && !read) return allow(source + ':campaign', 8)
  if (path === '/api/deals' && !read) return allow(source + ':deals', 35)
  if (path.startsWith('/api/')) return read ? allow(source + ':read', 90) : allow(source + ':write', 40)
  return allow(source + ':page', 75)
}
