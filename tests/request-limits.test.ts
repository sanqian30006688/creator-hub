import { test } from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { proxy } from '../src/proxy'
import { requestSource, windowLimiter } from '../src/server/request-limits'

const origin = 'https://beta.example.com'
Object.assign(process.env, {
  APP_MODE: 'direct',
  APP_ORIGIN: origin,
  ENABLE_HTTPS_BETA: 'true',
  SESSION_SECRET: 'test-only'.repeat(6),
})
function headers(ip: string) {
  return new Headers({ host: 'beta.example.com', 'x-forwarded-proto': 'https', 'cf-connecting-ip': ip })
}

test('Cloudflare tunnel buckets use a keyed network identifier, never forwarding chains', () => {
  const a = headers('192.0.2.1')
  const key = requestSource(a)
  assert.match(key!, /^[a-f0-9]{32}$/)
  a.set('x-forwarded-for', '198.51.100.233')
  assert.equal(requestSource(a), key)
  assert.equal(requestSource(headers('::ffff:192.0.2.1')), key)
  assert.equal(
    requestSource(headers('2001:db8:1234::1')),
    requestSource(headers('2001:db8:1234::ff:abcd')),
  )
  assert.notEqual(requestSource(headers('2001:db8:1234::1')), requestSource(headers('2001:db8:1235::1')))
  assert.equal(requestSource(headers('not a network')), 'unattributed')
  assert.equal(requestSource(new Headers()), 'unattributed')
  process.env.ENABLE_HTTPS_BETA = 'false'
  try {
    assert.equal(requestSource(a), null)
  } finally {
    process.env.ENABLE_HTTPS_BETA = 'true'
  }
})
test('Bounded limiter never evicts a live limit to admit new keys and frees expired counters', () => {
  const allow = windowLimiter(2)
  assert(allow('a', 1, 0))
  assert(allow('b', 1, 200))
  assert(!allow('a', 1, 300))
  assert(!allow('c', 1, 500))
  assert(!allow('b', 1, 59999))
  assert(allow('c', 1, 60000))
  assert(!allow('b', 1, 60001))
  assert(allow('a', 1, 60200))
})
test('A busy login source receives no-store and Retry-After without exhausting other visitors', () => {
  const session = (ip: string) =>
    proxy(new NextRequest(origin + '/api/login/session', { headers: headers(ip) }))
  for (let i = 0; i < 24; i++) assert.equal(session('192.0.2.12').status, 200)
  const denied = session('192.0.2.12')
  assert.equal(denied.status, 429)
  assert.equal(denied.headers.get('Retry-After'), '60')
  assert.equal(denied.headers.get('Cache-Control'), 'no-store')
  assert.equal(session('192.0.2.13').status, 200)
  assert.equal(
    proxy(new NextRequest(origin + '/api/deals', { headers: headers('192.0.2.12') })).status,
    200,
  )
})
test('Reject oversized requests before route execution', () => {
  const h = headers('192.0.2.16')
  assert.equal(
    proxy(new NextRequest(origin + '/api/deals?q=' + 'a'.repeat(5001), { headers: h })).status,
    414,
  )
  h.set('content-length', '64000')
  assert.equal(proxy(new NextRequest(origin + '/api/deals', { method: 'POST', headers: h })).status, 413)
})
