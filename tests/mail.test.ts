import assert from 'node:assert/strict'
import { test } from 'node:test'
import { generateKeyPairSync } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import relay, { Ledger } from '../cloudflare/mail'
import { brand } from '../src/domain/brand'
import { mailCaps, renderMail, type Envelope } from '../src/domain/mail'
import { messages, type Kind } from '../src/domain/notices'
import { transmit } from '../src/server/mail-delivery'

const data = (): Envelope => ({
  to: 'test@example.invalid',
  template: { kind: 'verify', code: '001234' },
  id: 'a'.repeat(64),
  time: Date.now(),
})
test('notification templates cover every inbox event, simulation and fixed destinations', () => {
  const job = data()
  for (const event of Object.keys(messages) as Kind[]) {
    const m = renderMail({
      ...job,
      template: { kind: 'order', event, role: 'brand', orderNo: 'XS-S00112233AABB' },
    })
    assert.ok(m.text.includes(brand.origin + '/deals'))
    assert.match(m.text, /模拟结算/)
    assert.equal(m.from, brand.mailFrom)
  }
  assert.match(renderMail(job).text, /001234/)
  assert.throws(() => renderMail({ ...job, to: 'one@example.test,another@example.test' }))
  assert.throws(() => renderMail({ ...job, template: { kind: 'verify', code: 'invalid' } }))
})
test('only a signed fresh envelope can reserve a slot, with stable replay protection and no raw addresses in the ledger', async () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const sent: unknown[] = []
  const sqlite = new DatabaseSync(':memory:')
  const storage = {
    sql: {
      exec: (q: string, ...args: (number | string)[]) => {
        const rows = sqlite.prepare(q).all(...args)
        return { toArray: () => rows as Record<string, number>[] }
      },
    },
    transactionSync: <T>(fn: () => T) => fn(),
    sync: async () => {},
  }
  const env = {
    PUBLIC_KEY: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'),
    NOTIFY: {
      send: async (m: unknown) => {
        sent.push(m)
        return { messageId: 'test' }
      },
    },
    LEDGER: { idFromName: (s: string) => s, get: (): Ledger => ledger },
  }
  const ledger = new Ledger({ storage }, env)
  const transport: typeof fetch = async (url, init) => {
    const req = new Request(url, init)
    req.headers.set('content-length', String(Buffer.byteLength(String(init?.body))))
    return relay.fetch(req, env)
  }
  const job = data()
  assert.equal(await transmit({ ...job, time: Date.now() - 90000 }, privateKey, transport), 'failed')
  assert.equal(await transmit(job, generateKeyPairSync('ed25519').privateKey, transport), 'failed')
  assert.equal(
    await transmit({ id: job.id, time: Date.now(), ping: true }, privateKey, transport),
    'ready',
  )
  assert.equal(sent.length, 0)
  assert.equal(await transmit(job, privateKey, transport), 'accepted')
  assert.equal(await transmit(job, privateKey, transport), 'unknown')
  assert.equal(sent.length, 1)
  assert.doesNotMatch(JSON.stringify(sqlite.prepare('select * from attempts').all()), /example|001234/)
  const fill = sqlite.prepare('INSERT INTO attempts VALUES (?,?)')
  for (let i = 1; i < mailCaps.day; i++) fill.run(String(i), Date.now())
  const next = () => transmit({ ...job, id: 'b'.repeat(64) }, privateKey, transport)
  assert.equal(await next(), 'limited')
  sqlite.exec('delete from attempts')
  for (let i = 0; i < mailCaps.month; i++) fill.run(String(i), Date.now() - 86400000 * 2)
  assert.equal(await next(), 'limited')
  assert.equal(sent.length, 1)
  sqlite.close()
})

test('email HTML has safe fixed links, text alternatives and no tracking or sensitive subjects', () => {
  const job = data()
  const m = renderMail(job)
  assert.match(m.html, /001234/)
  assert.match(m.html, /10 分钟/)
  assert.doesNotMatch(m.subject, /001234/)
  for (const template of [
    { kind: 'storeApproved' },
    { kind: 'storeReturned' },
    { kind: 'order', event: 'disputed', role: 'creator', orderNo: 'XS-S0123456789AB' },
  ] as const) {
    const result = renderMail({ ...job, template })
    assert.match(result.html, /管理或关闭通知/)
    assert.match(result.text, /模拟结算/)
    assert.ok(result.html.includes(brand.origin + '/creator'))
    assert.doesNotMatch(result.html, /<script|<img|test@example/i)
    for (const [, href] of result.html.matchAll(/href="([^"]*)"/g))
      assert.ok(href.startsWith(brand.origin + '/'), href)
  }
  assert.throws(() =>
    renderMail({
      ...job,
      template: { kind: 'order', event: 'invite', role: 'brand', orderNo: 'XS-S00112233AABB"><script>' },
    }),
  )
})
