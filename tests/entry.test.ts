import test from 'node:test'
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'
import { allowedHost, appEntry } from '../src/server/entry'
import { setFlow } from '../src/server/identity'
import { setReader } from '../src/server/access'
import { reply } from '../src/server/http'
import { proxy } from '../src/proxy'

const host = 'beta.example.com'
const secure = { host, 'x-forwarded-proto': 'https' }
const env = (mode = 'direct', enabled = true, origin = 'https://' + host) => {
  Object.assign(process.env, {
    APP_ORIGIN: origin,
    APP_MODE: mode,
    ENABLE_HTTPS_BETA: String(enabled),
  })
}

test('local mode keeps localhost aliases and ignores public forwarding headers', () => {
  env('direct', false, 'http://127.0.0.1:3217')
  for (const name of ['localhost:3217', '127.0.0.1:3217'])
    assert(allowedHost(new Headers({ host: name })))
  assert(!allowedHost(new Headers(secure)))
  assert(!allowedHost(new Headers({ host: 'localhost:3216', 'x-forwarded-host': 'localhost:3217' })))
})

test('HTTPS requires opt-in, direct mode and a canonical domain', () => {
  env('direct', false)
  assert.equal(appEntry(), null)
  for (const mode of ['demo', 'x_review', 'unknown']) {
    env(mode)
    assert.equal(appEntry(), null)
  }
  for (const origin of [
    'http://' + host,
    'https://127.0.0.1',
    'https://localhost',
    'https://*.example.com',
    'https://' + host + ':443',
    'https://' + host + '/',
    'https://' + host + '?q',
    'https://user@' + host,
  ]) {
    env('direct', true, origin)
    assert.equal(appEntry(), null)
  }
})

test('only configured tunnel host and HTTPS protocol pass the proxy', () => {
  env()
  const request = (headers: Record<string, string>) =>
    new NextRequest('http://localhost:3217/api/login/session', { headers })
  assert.equal(proxy(request(secure)).status, 200)
  assert.deepEqual(appEntry()?.origins, ['https://' + host])
  for (const headers of [
    { host },
    { ...secure, host: 'localhost:3217' },
    { ...secure, host: 'another.example.com' },
    { ...secure, 'x-forwarded-host': 'wrong.example.com' },
    { host, 'x-forwarded-proto': 'http' },
    { host, 'x-forwarded-proto': 'https,http' },
  ])
    assert.equal(proxy(request(headers)).status, 403)
})

test('login and receipt cookies are secure even on the local HTTP hop', () => {
  env()
  const req = new NextRequest('http://127.0.0.1:3217', { headers: secure })
  const res = setFlow(req, reply({}), 'fake', false, true)
  setReader(res, req, 'fake')
  assert.equal(res.cookies.getAll().length, 2)
  for (const cookie of res.cookies.getAll()) assert(cookie.secure && cookie.httpOnly)
})
