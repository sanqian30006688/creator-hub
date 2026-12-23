import assert from 'node:assert/strict'
import { TOTP } from 'otpauth'
import { checkDemo, db } from '../src/server/db'
import type { Desk } from '../src/contracts/deals'
import type { Inbox } from '../src/domain/notices'

checkDemo()
assert.match(new URL(process.env.DATABASE_URL!).pathname, /^\/hub_demo_test_[a-f0-9]{12}$/)
const origin = process.env.APP_ORIGIN!
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/)
assert.equal(process.env.ENABLE_STRIPE_SANDBOX, 'false')
export const database = db()

type Challenge = { seed: string }
type Session = { csrf: string; backups: string[] }
type Console = {
  settings: { version: number; freeze: boolean }
  invites: { id: string; label: string }[]
}
export class Tester {
  private cookies = new Map<string, string>()
  private csrf = ''
  constructor(
    readonly role: 'brand' | 'creator' | 'operator',
    readonly label: string,
  ) {}
  private get cookie() {
    return [...this.cookies.values()].join('; ')
  }
  get route() {
    return this.role === 'operator' ? 'admin/deals' : 'deals'
  }
  async request<T = unknown>(
    path: string,
    body?: object,
    status: number | number[] = 200,
    headers: Record<string, string> = {},
  ): Promise<T> {
    const res = await fetch(origin + '/api/' + path, {
      method: body ? 'POST' : 'GET',
      redirect: 'error',
      headers: {
        origin,
        cookie: this.cookie,
        'x-csrf': this.csrf,
        'content-type': 'application/json',
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    })
    const value = await res.json()
    assert(
      [status].flat().includes(res.status),
      this.label +
        ' ' +
        path +
        ' expected ' +
        status +
        ' got ' +
        res.status +
        ' ' +
        (value.error?.code ?? '') +
        ' ' +
        (value.error?.message ?? ''),
    )
    assert.match(res.headers.get('cache-control') ?? '', /no-store/)
    if (res.status === 429) assert(Number(res.headers.get('retry-after')) > 0)
    for (const header of res.headers.getSetCookie()) {
      const pair = header.split(';')[0]
      const name = pair.split('=')[0]
      if (pair.endsWith('=')) this.cookies.delete(name)
      else {
        assert.match(header, /HttpOnly/i)
        assert.match(header, /SameSite=strict/i)
        this.cookies.set(name, pair)
      }
    }
    return value.data
  }
  async page(path: string) {
    const res = await fetch(origin + path, { headers: { cookie: this.cookie }, redirect: 'error' })
    assert.equal(res.status, 200)
    assert.match(res.headers.get('cache-control') ?? '', /no-store/)
    assert.match(res.headers.get('content-security-policy') ?? '', /frame-ancestors 'none'/)
    assert.equal(res.headers.get('x-frame-options'), 'DENY')
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff')
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer')
    await res.body?.cancel()
  }
  async login(operator?: Tester) {
    const admin = this.role === 'operator'
    const input = admin
      ? { password: process.env.SETUP_PASSWORD }
      : {
          token: (
            await operator!.request<{ token: string }>('admin/console', {
              kind: 'invite',
              label: this.label,
              days: 1,
            })
          ).token,
        }
    const challenge = await this.request<Challenge>(admin ? 'admin/session' : 'login/local', input)
    // An invite or the operator password alone must never authorize a desk.
    await this.request(this.route + '?role=' + this.role, undefined, 401)
    const code = new TOTP({ secret: challenge.seed }).generate()
    const session = await this.request<Session>(admin ? 'admin/session' : 'login/confirm', { code })
    assert.equal(session.backups.length, 8)
    if (admin) this.csrf = session.csrf
    else this.csrf = (await this.desk()).csrf
    assert(this.csrf)
  }
  desk(page = 1) {
    return this.request<Desk>(this.route + '?role=' + this.role + '&orderPage=' + page)
  }
  async orders() {
    const first = await this.desk()
    const orders = [...first.orders]
    for (let i = 2; i <= first.orderPages; i++) orders.push(...(await this.desk(i)).orders)
    return orders
  }
  async inbox() {
    const notices = []
    for (let page = 1; page <= 20; page++) {
      const box = await this.request<Inbox>(this.route + '/inbox?page=' + page)
      notices.push(...box.items)
      if (!box.more) return notices
    }
    throw Error('unexpected inbox length')
  }
  async control(flag: 'inviteOnly' | 'freeze', value: boolean) {
    const { settings } = await this.request<Console>('admin/console')
    await this.request('admin/console', { kind: 'control', flag, value, version: settings.version })
  }
  async revoke(member: Tester) {
    const { invites } = await this.request<Console>('admin/console')
    const invite = invites.find((i) => i.label === member.label)
    assert(invite)
    await this.request('admin/console', { kind: 'revoke', id: invite.id })
  }
}
