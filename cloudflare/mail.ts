import { endpoint, mailCaps, renderMail, type Envelope } from '../src/domain/mail'

interface Env {
  PUBLIC_KEY: string
  NOTIFY: { send: (message: ReturnType<typeof renderMail>) => Promise<{ messageId?: string }> }
  LEDGER: {
    idFromName: (name: string) => unknown
    get: (id: unknown) => { fetch: (request: Request) => Promise<Response> }
  }
}
const decode = (text: string) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0))
const reply = (state: string, status = 200) =>
  Response.json({ state }, { status, headers: { 'Cache-Control': 'no-store' } })
const relay = {
  async fetch(req: Request, env: Env) {
    const signature = req.headers.get('x-signature')
    if (
      req.method !== 'POST' ||
      req.url !== endpoint ||
      signature?.length !== 88 ||
      !(
        Number(req.headers.get('content-length')) > 0 &&
        Number(req.headers.get('content-length')) <= 2048
      )
    )
      return reply('denied', 403)
    let raw: string
    try {
      raw = await req.text()
      const key = await crypto.subtle.importKey('spki', decode(env.PUBLIC_KEY), 'Ed25519', false, [
        'verify',
      ])
      if (
        !(await crypto.subtle.verify('Ed25519', key, decode(signature), new TextEncoder().encode(raw)))
      )
        return reply('denied', 403)
      const payload = JSON.parse(raw)
      if (
        !Number.isSafeInteger(payload.time) ||
        Math.abs(Date.now() - payload.time) > 30000 ||
        !/^[a-f0-9]{64}$/.test(payload.id)
      )
        return reply('denied', 403)
      if (payload.ping !== true) renderMail(payload)
    } catch {
      return reply('denied', 403)
    }
    return env.LEDGER.get(env.LEDGER.idFromName('mail-ledger')).fetch(
      new Request(endpoint, { method: 'POST', body: raw }),
    )
  },
}

export default relay

interface Storage {
  sql: {
    exec: (query: string, ...values: (string | number)[]) => { toArray: () => Record<string, number>[] }
  }
  transactionSync: <T>(fn: () => T) => T
  sync: () => Promise<void>
}
// Single SQLite-backed object. Only hashes of job IDs and timestamps cross the storage boundary.
export class Ledger {
  private storage: Storage
  private env: Env
  constructor(ctx: { storage: Storage }, env: Env) {
    this.storage = ctx.storage
    this.env = env
    this.storage.sql.exec(
      'CREATE TABLE IF NOT EXISTS attempts (id TEXT PRIMARY KEY, ts INTEGER NOT NULL)',
    )
    this.storage.sql.exec('CREATE INDEX IF NOT EXISTS attempts_ts ON attempts(ts)')
  }
  async fetch(request: Request) {
    const job: Envelope | { ping: true } = await request.json()
    if ('ping' in job) return reply(typeof this.env.NOTIFY?.send === 'function' ? 'ready' : 'failed')
    const message = renderMail(job)
    const now = Date.now()
    const state = this.storage.transactionSync(() => {
      const sql = this.storage.sql
      sql.exec('DELETE FROM attempts WHERE ts <= ?', now - 31 * 86400000)
      if (sql.exec('SELECT 1 FROM attempts WHERE id=?', job.id).toArray().length) return 'duplicate'
      const [row] = sql
        .exec(
          'SELECT count(*) AS total, count(CASE WHEN ts>? THEN 1 END) AS today FROM attempts',
          now - 86400000,
        )
        .toArray()
      if (row.today >= mailCaps.day || row.total >= mailCaps.month) return 'limited'
      sql.exec('INSERT INTO attempts (id,ts) VALUES (?,?)', job.id, now)
      return 'reserved'
    })
    if (state !== 'reserved') return reply(state)
    await this.storage.sync()
    try {
      const result = await this.env.NOTIFY.send(message)
      return reply(result.messageId ? 'accepted' : 'unknown')
    } catch (error) {
      const code = (error as { code?: string })?.code
      return reply(
        code === 'E_RECIPIENT_SUPPRESSED'
          ? 'suppressed'
          : code === 'E_RECIPIENT_BOUNCED'
            ? 'bounced'
            : code?.startsWith('E_')
              ? 'failed'
              : 'unknown',
      )
    }
  }
}
