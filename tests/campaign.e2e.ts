import 'dotenv/config'
import { dealJourney } from './deals.e2e'
import { brand } from '../src/domain/brand'
import { agenda, type OpsOrder } from '../src/domain/operations'
import { pricingDefaults } from '../src/domain/pricing'
import { test, after } from 'node:test'
import { TOTP } from 'otpauth'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { checkDemo, db } from '../src/server/db'
import { setTimeout as delay } from 'node:timers/promises'
checkDemo()
assert.match(
  new URL(process.env.DATABASE_URL!).pathname,
  /^\/hub_demo_test_[a-f0-9]{12}$/,
  '仅在隔离库运行 HTTP 测试',
)
const database = db()
const origin = process.env.APP_ORIGIN!
assert.match(origin, /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/)
const cookies = new Map<string, string>()
let csrf = ''
async function request(
  path: string,
  data?: object,
  status = 200,
  method = data ? 'POST' : 'GET',
  key = randomUUID(),
) {
  const r = await fetch(origin + '/api/' + path, {
    method,
    redirect: 'error',
    headers: {
      Origin: origin,
      'Content-Type': 'application/json',
      'Idempotency-Key': key,
      'x-csrf': csrf,
      Cookie: [...cookies.values()].join('; '),
    },
    body: data ? JSON.stringify(data) : undefined,
  })
  const v = await r.json()
  assert.equal(r.status, status, path + ' ' + String(v.error?.message ?? ''))
  for (const value of r.headers.getSetCookie()) {
    const pair = value.split(';')[0]
    cookies.set(pair.split('=')[0], pair)
  }
  return v.data
}
const created: string[] = []
const jobs: string[] = []
const synthetic: string[] = []
const matches: string[] = []
after(async () => {
  if (csrf) await request('admin/session', undefined, 200, 'DELETE')
  const records = await database.campaignOrder.findMany({
    where: { idempotencyKey: { in: created }, brandName: 'Internal QA' },
  })
  const ids = records.map((r) => r.id)
  await database.$transaction([
    database.auditEvent.deleteMany({ where: { entityType: 'creator', entityId: { in: synthetic } } }),
    database.creator.deleteMany({ where: { source: 'DEMO', id: { in: synthetic } } }),
    database.job.deleteMany({ where: { id: { in: jobs } } }),
    database.matchRun.deleteMany({ where: { id: { in: matches } } }),
    database.auditEvent.deleteMany({ where: { entityType: 'order', entityId: { in: ids } } }),
    database.financeEvent.deleteMany({ where: { campaignId: { in: ids } } }),
    database.campaignItem.deleteMany({ where: { campaignId: { in: ids } } }),
    database.campaignOrder.deleteMany({ where: { id: { in: ids } } }),
  ])
  await database.$disconnect()
})
test('T04–T07, T13–T15 HTTP journey through real transactions', async () => {
  await request('admin/campaigns', undefined, 401)
  await request('admin/notifications', undefined, 401)
  await request('admin/overview', undefined, 401)
  const card = await request('creators/C09')
  assert.doesNotMatch(JSON.stringify(card), /private_|verifiedPrice|example.invalid/)
  await request('creators/C10', undefined, 404)
  const desc = '开源代码审查助手，帮助小型研发团队自动检测重复逻辑。'
  const match = await request('ai/match', { description: desc, budgetUsd: 1000 })
  matches.push(match.matchId)
  assert.deepEqual(match.suggestedIds, ['C01', 'C02'])
  const input = {
    brandName: 'Internal QA',
    contactEmail: 'qa@example.invalid',
    description: desc,
    matchId: match.matchId,
    targetBudgetUsd: 1000,
    items: match.ranked.slice(0, 2).map((r: { creator: { publicId: string; version: number } }) => ({
      publicId: r.creator.publicId,
      version: r.creator.version,
    })),
  }
  await request('campaigns', { ...input, items: [{ publicId: 'C01', version: 9999999 }] }, 409)
  await request('campaigns', { ...input, targetBudgetUsd: 100 }, 422)
  const key = randomUUID()
  created.push(key)
  const proof = randomUUID()
  async function send() {
    const result = await fetch(origin + '/api/campaigns', {
      method: 'POST',
      headers: {
        'Idempotency-Key': key,
        'x-receipt-proof': proof,
        Origin: origin,
        'Content-Type': 'application/json',
        Cookie: [...cookies.values()].join('; '),
      },
      body: JSON.stringify(input),
    })
    return {
      status: result.status,
      json: await result.json(),
      cookie: result.headers.get('set-cookie')?.split(';')[0],
    }
  }
  const pair = await Promise.all([send(), send()])
  assert.deepEqual(pair.map((p) => p.status).sort(), [200, 201])
  assert.equal(pair[0].json.data.orderNo, pair[1].json.data.orderNo)
  assert.equal(pair[0].json.data.contactEmailMasked, 'q***@example.invalid')
  const { orderNo, code } = pair[0].json.data
  assert.equal(code.length, 43)
  assert.equal(code, pair[1].json.data.code)
  assert.deepEqual(await request('orders'), [])
  const replay = await request('campaigns', input, 200, 'POST', key)
  assert.equal(replay.code, undefined)
  assert.deepEqual(await request('orders'), [])
  const browser = async (cookie: string) => {
    const res = await fetch(origin + '/api/orders', { headers: { Cookie: cookie } })
    assert.equal(res.headers.get('cache-control'), 'private, no-store')
    return (await res.json()).data
  }
  assert.equal((await browser(pair[0].cookie!))[0].orderNo, orderNo)
  await request('orders', { orderNo, code: 'a'.repeat(43) }, 403)
  await request('orders', { orderNo, code })
  assert.deepEqual(
    (await request('orders')).map((o: { orderNo: string }) => o.orderNo),
    [orderNo],
  )
  await request('orders', undefined, 200, 'DELETE')
  assert.deepEqual(await request('orders'), [])
  await request('orders', { orderNo, code })
  await request('campaigns', { ...input, brandName: 'changed' }, 409, 'POST', key)
  const notify = (change: object, status = 200) =>
    request('orders/notifications', { orderNo, change }, status)
  await notify({ action: 'start', handle: 'https://fake.test/' }, 422)
  const sub = await notify({ action: 'start', handle: '@Example_Co' })
  assert.equal(sub.owner, 'test_operator')
  assert.equal(sub.binding.active, false)
  assert(!sub.phrase.includes(code))
  assert(!sub.phrase.includes(orderNo))
  assert.equal((await notify({ action: 'status' })).phrase, undefined)
  await request('orders', undefined, 200, 'DELETE')
  await notify({ action: 'status' }, 403)
  await request('orders', { orderNo, code })
  const password = process.env.SETUP_PASSWORD
  const challenge = await request('admin/session', { password })
  assert.equal(challenge.csrf, undefined)
  assert.ok(challenge.qr.startsWith('data:image/png'))
  await request('admin/overview', undefined, 401)
  const otp = new TOTP({ secret: challenge.seed }).generate()
  const login = await request('admin/session', { code: otp })
  assert.equal(login.backups.length, 8)
  assert.equal((await request('admin/session', { password })).seed, null)
  await request('admin/session', { code: otp }, 401)
  await request('admin/session', undefined, 403, 'DELETE')
  const confirmSub = { action: 'confirm', id: sub.binding.id, phrase: sub.phrase, handle: '@example_co' }
  await request('admin/notifications', confirmSub, 403)
  csrf = login.csrf
  await request('admin/notifications', { ...confirmSub, handle: 'wrong' }, 409)
  await request('admin/notifications', { ...confirmSub, phrase: 'invalid' }, 409)
  await request('admin/notifications', confirmSub)
  await request('admin/notifications', confirmSub, 409)
  assert.equal((await notify({ action: 'status' })).binding.active, true)
  await dealJourney(request)
  const alias = 'qa_' + randomUUID().slice(0, 10).replaceAll('-', '')
  const imported = await request('admin/creators/import', {
    source: 'DEMO',
    usernames: [alias, '@' + alias, 'bad.handle'],
  })
  assert.deepEqual(
    imported.map((i: { status: string }) => i.status),
    ['已创建草稿', '重复', '格式错误'],
  )
  const creator = await database.creator.findUniqueOrThrow({ where: { publicId: imported[0].code } })
  synthetic.push(creator.id)
  await request('creators/' + creator.publicId, undefined, 404)
  let expectedVersion = creator.version
  for (const step of ['sync/x', 'sync/x', 'analyze/claude']) {
    const { jobId } = await request('admin/' + step, { creatorId: creator.id, expectedVersion }, 202)
    jobs.push(jobId)
    for (let count = 0; count < 40; count++) {
      const job = await request('admin/jobs/' + jobId)
      if (job.status === 'SUCCEEDED') break
      assert.notEqual(job.status, 'FAILED')
      await delay(100)
    }
    expectedVersion++
  }
  const saved = await database.creator.findUniqueOrThrow({ where: { id: creator.id } })
  assert.equal(saved.version, expectedVersion)
  assert.ok(saved.lastAnalyzedAt)
  assert.equal(await database.tweet.count({ where: { creatorId: creator.id } }), 11)
  await request('admin/creators/' + creator.id, { isActive: true, expectedVersion }, 200, 'PATCH')
  await request('admin/creators/' + creator.id, { publicPriceUsd: 70, expectedVersion }, 409, 'PATCH')
  const fresh = await request('creators/' + creator.publicId)
  assert.equal(JSON.stringify(fresh).includes(alias), false)
  const batch = {
    targets: [{ id: creator.id, expectedVersion: expectedVersion + 1 }],
    changes: { isActive: false },
  }
  assert.equal((await request('admin/creators/batch', batch)).updated, 1)
  await request('admin/creators/batch', batch, 409)
  await request('creators/' + creator.publicId, undefined, 404)
  const list = await request('admin/campaigns')
  const target = list.find((o: { orderNo: string }) => o.orderNo === pair[0].json.data.orderNo)
  const path = 'admin/campaigns/' + target.id
  let o = await request(path)
  assert.equal(o.items.length, 2)
  assert.ok(o.items[0].aiMatchReason)
  const update = async (action: string, data: object = {}, index = -1, status = 200) => {
    const row = index === -1 ? o : o.items[index]
    const next = await request(
      path + (index === -1 ? '' : '/items/' + row.id),
      { expectedVersion: row.version, action, ...data },
      status,
      'PATCH',
    )
    if (next) o = next
  }
  const summary = async (): Promise<OpsOrder> => {
    const row = (await request('admin/overview')).orders.find((row: OpsOrder) => row.id === target.id)
    assert.ok(row)
    assert.doesNotMatch(
      JSON.stringify(row),
      /private note|contactEmail|paymentRef|example.invalid|draft|assumptions|generatedDm/,
    )
    return row
  }
  assert.equal(agenda([await summary()])[0].kind, 'CLAIM')
  assert.equal(o.access, undefined)
  assert.equal(JSON.stringify(o).includes(code), false)
  await update('claim')
  const queued = (await request('admin/notifications')).notices
  assert.equal(queued.length, 1)
  assert.match(queued[0].text, /已接单/)
  assert.doesNotMatch(queued[0].text, /XS-|example_co|@/)
  await request('admin/notifications', { action: 'sent', id: queued[0].id })
  await request('admin/notifications', { action: 'sent', id: queued[0].id }, 409)
  await notify({ action: 'stop', id: sub.binding.id })
  assert.equal((await notify({ action: 'status' })).binding, null)
  const estimates = o.items.map((i: { id: string }) => ({ itemId: i.id, usd: 300 }))
  const pricing = { ...pricingDefaults, estimates }
  await update('quote', { amount: 750, pricing: { ...pricing, profitCents: 1 } }, -1, 422)
  await update(
    'quote',
    { amount: 750, pricing: { ...pricing, estimates: [estimates[0], estimates[0]] } },
    -1,
    422,
  )
  await update('quote', { amount: 1001, pricing }, -1, 409)
  const oldVersion = o.version
  await update('quote', { amount: 750, pricing })
  assert.equal(o.pricing.result.totals.profitCents, 5790)
  assert.equal(o.pricing.result.plan.breakEvenUsd, 691)
  const firstId = o.pricingEventId
  const persisted = await request(path)
  assert.deepEqual(persisted.pricing, o.pricing)
  await request(
    path,
    { action: 'quote', amount: 900, pricing, expectedVersion: oldVersion },
    409,
    'PATCH',
  )
  assert.doesNotMatch(
    JSON.stringify(await request('creators/C01')),
    /pricing|profitCents|hourlyCents|estimates/,
  )
  const revision = {
    ...pricing,
    minutes: 180,
    estimates: estimates.map((e: { itemId: string }) => ({ ...e, usd: 315 })),
  }
  await update('quote', { amount: 820, pricing: revision })
  assert.equal(o.pricing.result.totals.profitCents, 6587)
  assert.notEqual(o.pricingEventId, firstId)
  assert.equal(
    o.events.find((e: { id: string }) => e.id === firstId).details.pricing.result.totals.profitCents,
    5790,
  )
  await update('pay', { amount: 820, reference: 'demo_bad1' }, -1, 409)
  await update('publish', { url: 'https://x.com/demo/status/1' }, 0, 409)
  const gen = async () => {
    const { jobId } = await request(path + '/generate-assets', { expectedVersion: o.version }, 202)
    jobs.push(jobId)
    for (let i = 0; i < 40; i++) {
      const j = await request('admin/jobs/' + jobId)
      if (j.status === 'SUCCEEDED') break
      assert.notEqual(j.status, 'FAILED')
      await delay(100)
    }
    o = await request(path)
  }
  await gen()
  assert.ok(o.items[0].generatedDm)
  await update('edit', { dm: 'Edited', brief: 'Edited draft' }, 0)
  await gen()
  assert.equal(o.items[0].generatedDm, 'Edited')
  const nextDay = new Date(Date.now() + 86400000).toISOString().slice(0, 10)
  const later = new Date(Date.now() + 3 * 86400000).toISOString().slice(0, 10)
  const sent = { kind: 'SENT', channel: 'X_DM', note: 'private note', followUpDate: nextDay }
  await update('contact', { outreach: { ...sent, followUpDate: '2024-02-30' } }, 0, 422)
  await update('contact', { outreach: { ...sent, followUpDate: '2000-01-01' } }, 0, 422)
  await update('contact', { outreach: { ...sent, note: 'x'.repeat(501) } }, 0, 422)
  await update('contact', { outreach: { ...sent, kind: 'INTERESTED' } }, 0, 422)
  await update('contact', { outreach: sent }, 0)
  assert.equal(o.items[0].outreach[0].note, 'private note')
  assert.equal(agenda([await summary()]).find((t) => t.kind === 'FOLLOW_UP')?.due, nextDay)
  const follow = { channel: 'EMAIL', kind: 'NEGOTIATING', followUpDate: later }
  const version = o.items[0].version
  await update('followUp', { outreach: follow }, 0)
  await update('followUp', { expectedVersion: version, outreach: follow }, 0, 409)
  assert.equal(o.items[0].outreach.length, 2)
  assert.equal(agenda([await summary()]).find((t) => t.kind === 'FOLLOW_UP')?.due, later)
  await update('followUp', { outreach: { ...follow, kind: 'DECLINED' } }, 0, 422)
  await update('followUp', { outreach: { kind: 'DECLINED', channel: 'EMAIL' } }, 0)
  await update('confirm', { amount: 300, form: 'POST' }, 0, 409)
  await update('followUp', { outreach: follow }, 0, 409)
  assert.equal(
    agenda([await summary()]).some((t) => t.kind === 'FOLLOW_UP'),
    false,
  )
  await update('followUp', { outreach: { kind: 'INTERESTED', channel: 'EMAIL' } }, 0)
  assert.equal(o.items[0].outreach[0].kind, 'INTERESTED')
  assert.doesNotMatch(JSON.stringify(o.events), /private note/)
  assert.doesNotMatch(
    JSON.stringify(await request('creators/C01')),
    /private note|outreach|followUpDate/,
  )
  await update('contact', {}, 1)
  for (const i of [0, 1])
    await update('confirm', { amount: 300, form: 'POST', scheduledFor: nextDay }, i)
  await update('followUp', { outreach: follow }, 0, 409)
  await update('schedule', { scheduledFor: nextDay }, 0, 409)
  await update('schedule', { scheduledFor: later }, 0)
  assert.equal(o.items[0].scheduledFor.slice(0, 10), later)
  const priced = await summary()
  assert.equal(priced.settlement, null)
  assert.equal(agenda([priced])[0].kind, 'PAYMENT')
  assert.ok(priced.firstQuoteMinutes !== null)
  const ref = 'demo_' + key
  const transfer = {
    channel: 'stripe',
    reference: ref,
    currency: 'USD',
    native: '820.00',
    fee: 2408,
    bearer: 'platform',
    proof: 'private receipt',
  }
  const allocation = o.items.map((i: { id: string }) => ({ itemId: i.id, gross: 41000 }))
  const funding = { transfer, agreement: 'agreed agreement', allocations: allocation }
  await update(
    'pay',
    { amount: 820, funding: { ...funding, allocations: [allocation[0], allocation[0]] } },
    -1,
    409,
  )
  await update('pay', { amount: 820, funding })
  assert.equal(o.status, 'PAID')
  const report = {
    approved: true,
    shareLink: false,
    measuredOn: new Date().toISOString().slice(0, 10),
    impressions: 10000,
    likes: 120,
    replies: 33,
    reposts: 4,
    bookmarks: null,
  }
  await update('report', { report }, 0, 409)
  await update('pause', { reason: 'QA hold' })
  await update('refund', { reason: 'bypass ledger' }, -1, 409)
  const snapshot = (await request('orders'))[0]
  assert.equal(snapshot.paused, true)
  assert.doesNotMatch(
    JSON.stringify(snapshot),
    /private note|QA hold|pricing|contactEmail|orderGrant|idempotency|paymentRef|agreedPriceUsd|outreach|generated|contactTwitter/,
  )
  await update('schedule', { scheduledFor: nextDay }, 0, 409)
  assert.equal(agenda([await summary()])[0].kind, 'PAUSED')
  await update('resume', { reason: 'QA resume' })
  const paid = await summary()
  assert.deepEqual(
    agenda([paid]).map((t) => t.due),
    [nextDay, later],
  )
  assert.deepEqual(paid.settlement, { feeCents: 22000, profitCents: 9587 })
  assert.equal(o.pricing.result.confirmed, 2)
  assert.equal(o.pricing.result.plan.procurementCents, 60000)
  assert.equal(o.pricing.result.totals.profitCents, 9587)
  assert.equal(o.pricing.assumptions.minutes, 180)
  assert.equal(
    o.events.find((e: { action: string }) => e.action === 'quote').details.pricing.result.totals
      .profitCents,
    6587,
  )
  for (const i of [0, 1]) {
    await update('publish', { url: 'https://x.com/demo/status/' + (100 + i) }, i)
    assert.equal(o.status, 'LIVE')
    await update('report', { report }, i, 409)
    await update('verify', {}, i)
    await update('report', { report: { ...report, approved: false } }, i, 422)
    await update('report', { report: { ...report, impressions: -1 } }, i, 422)
    await update('report', { report: { ...report, measuredOn: later } }, i, 422)
    await update('report', { report }, i)
    if (i === 0) await update('finish', {}, -1, 409)
  }
  await update('finish')
  assert.equal(o.status, 'COMPLETED')
  assert.deepEqual(agenda([await summary()]), [])
  await update('schedule', { scheduledFor: nextDay }, 0, 409)
  const firstDelivery = (await request('orders'))[0]
  assert.equal(firstDelivery.items[0].link, null)
  assert.equal(firstDelivery.items[0].report.bookmarks, null)
  assert.equal(firstDelivery.items[0].report.impressions, 10000)
  assert.doesNotMatch(
    JSON.stringify(firstDelivery),
    /x.com|private note|pricing|itemVersion|idempotency|outreach|contactEmail|paymentRef|purchase|agreedPriceUsd/,
  )
  await update('report', { report: { ...report, shareLink: true, impressions: 15000 } }, 0)
  assert.equal(o.items[0].reports.length, 2)
  const results = (await request('orders'))[0].items[0]
  assert.equal(results.link, 'https://x.com/demo/status/100')
  assert.equal(results.report.impressions, 15000)
  await update('report', { report }, 0)
  assert.equal((await request('orders'))[0].items[0].link, null)
  const reissued = await request(path + '/access', { expectedVersion: o.version })
  await request(path + '/access', { expectedVersion: o.version }, 409)
  assert.deepEqual(await request('orders'), [])
  assert.deepEqual(await browser(pair[0].cookie!), [])
  await request('orders', { orderNo, code }, 403)
  assert.equal((await send()).json.data.code, undefined)
  await request('orders', { orderNo, code: reissued.code })
  assert.equal((await request('orders'))[0].status, 'COMPLETED')
  assert.equal(JSON.stringify(await request(path)).includes(reissued.code), false)
  o = await request(path)
  const settle = async (command: object, status = 200, expectedVersion = o.version) => {
    const result = await request(path + '/finance', { expectedVersion, command }, status)
    if (result) o = result
  }
  const itemId = o.items[1].id
  const a = o.items[0].id
  const invoice = {
    kind: 'invoice',
    billing: {
      buyerRegion: 'outside_US',
      buyer: 'client',
      buyerAddress: 'test address',
      serviceDate: report.measuredOn,
    },
  }
  const before = o.version
  await settle({ ...invoice, billing: { ...invoice.billing, seller: 'Changed' } }, 422)
  await settle(invoice)
  assert.ok(o.finance.invoice.number.startsWith('SAMPLE-'))
  assert.equal(o.finance.invoice.billing.seller, brand.invoice.seller)
  assert.equal(o.finance.invoice.billing.taxBps, 0)
  await settle(invoice, 409)
  const open = { kind: 'open', party: 'brand', category: 'missing', proof, itemId }
  await settle(open, 409, before)
  await settle(open)
  await settle({ kind: 'accept', itemId, stage: 1, proof }, 409)
  await settle({ kind: 'accept', itemId: a, stage: 1, proof })
  assert.equal((await request('orders'))[0].billing.disputes, 1)
  for (const channel of ['alipay', 'usdt', 'wise']) {
    const currency = channel === 'alipay' ? 'CNY' : channel === 'usdt' ? 'USDT' : 'USD'
    await settle(
      {
        ...transfer,
        channel,
        currency,
        kind: 'send',
        direction: 'payout',
        itemId: a,
        cents: 9000,
        native: '90',
        reference: 'demo_block_' + channel + key,
        ...(channel === 'usdt' ? { network: 'TRC20' } : {}),
      },
      409,
    )
  }
  assert.equal(o.finance.entries.length, 1)
  await settle({ kind: 'propose', itemId, rate: 0, reason: proof }, 409)
  await settle({ kind: 'respond', itemId, proof })
  await settle({ kind: 'propose', itemId, rate: 30, reason: proof })
  await settle({ kind: 'appeal', itemId, proof })
  await settle({ kind: 'propose', itemId, rate: 0, reason: proof })
  await settle({ kind: 'appeal', itemId, proof }, 409)
  await settle({ kind: 'decide', itemId, proof })
  assert.equal(o.finance.fee, 11000)
  const refund = {
    kind: 'send',
    direction: 'refund',
    itemId,
    ...transfer,
    native: '410',
    cents: 41000,
    fee: 0,
    reference: 'demo_refund_' + key,
  }
  await settle({ ...refund, channel: 'wise' }, 409)
  await settle({ ...refund, reference: ref }, 409)
  await settle({ kind: 'hold', proof })
  await settle(refund, 409)
  await settle({ kind: 'release', proof })
  await settle(refund)
  assert.equal(o.finance.refunded, 0)
  await settle({ ...refund, reference: 'demo_new' + key }, 409)
  const check = { kind: 'check', entry: o.finance.entries.at(-1).id, proof, success: true }
  await settle({ ...check, success: false })
  await settle(check, 409)
  await settle(refund, 409)
  await settle({ ...refund, reference: 'demo_retry_' + key })
  const retry = { ...check, entry: o.finance.entries.at(-1).id }
  await settle(retry)
  await settle(retry, 409)
  assert.equal(o.finance.refunded, 41000)
  assert.equal(o.finance.summary[0].net, 38592)
  assert.equal((await summary()).settlement?.profitCents, -1413)
  const client = (await request('orders'))[0]
  assert.equal(client.billing.refunded, 41000)
  assert.equal(client.billing.pending, 0)
  assert.doesNotMatch(
    JSON.stringify(client),
    /private|receipt|agreement|reference|contactEmail|proof|SAMPLE|address|purchase|profit|bearer|native|transfer|example.invalid/,
  )
  await database.orderGrant.updateMany({
    where: { campaignId: target.id },
    data: { expiresAt: new Date(0) },
  })
  assert.deepEqual(await request('orders'), [])
  assert.ok(o.events.length >= 14)
  for (const channel of ['alipay', 'usdt', 'wise']) {
    const idempotencyKey = randomUUID()
    created.push(idempotencyKey)
    const draft = await database.campaignOrder.create({
      data: {
        idempotencyKey,
        orderNo: 'QA-' + idempotencyKey,
        requestHash: 'QA',
        productSummary: desc,
        contactEmail: input.contactEmail,
        brandName: input.brandName,
        targetBudgetUsd: 1000,
        quotedTotalUsd: 410,
        status: 'QUOTING',
        items: {
          create: {
            creatorId: o.items[0].creatorId,
            selectionSnapshot: { publicId: 'C01' },
            deliveryStatus: 'CONFIRMED',
            agreedPriceUsd: 300,
            collaborationForm: 'POST',
          },
        },
      },
    })
    const endpoint = 'admin/campaigns/' + draft.id
    const receipt = {
      channel,
      reference: 'demo_' + idempotencyKey,
      fee: 0,
      bearer: 'platform',
      proof,
      ...(channel === 'alipay'
        ? { currency: 'CNY', native: '2952' }
        : channel === 'usdt'
          ? { currency: 'USDT', network: 'TRC20', native: '410.000001' }
          : { currency: 'USD', native: '410' }),
    }
    const enabled = channel === 'alipay' && process.env.ENABLE_ALIPAY_BACKUP === 'true'
    await request(
      endpoint,
      {
        action: 'pay',
        amount: 410,
        expectedVersion: draft.version,
        funding: { agreement: proof, transfer: receipt },
      },
      enabled ? 200 : 409,
      'PATCH',
    )
    if (enabled) {
      let paid = await request(endpoint)
      assert.equal(paid.finance.channel, 'alipay')
      assert.ok(paid.alipayAvailable)
      const line = paid.items[0].id
      const reconcile = async (command: object, status = 200) => {
        const changed = await request(
          endpoint + '/finance',
          { expectedVersion: paid.version, command },
          status,
        )
        if (changed) paid = changed
      }
      await reconcile(invoice, 409)
      await reconcile({ ...open, itemId: line })
      await reconcile({ kind: 'respond', itemId: line, proof })
      await reconcile({ kind: 'propose', itemId: line, rate: 30, reason: proof })
      await reconcile({ kind: 'decide', itemId: line, proof })
      const pay = {
        ...receipt,
        kind: 'send',
        direction: 'payout',
        itemId: line,
        reference: 'demo_creator_' + idempotencyKey,
        native: '648',
        cents: 9000,
        fee: 100,
        bearer: 'creator',
      }
      await reconcile(
        { ...pay, channel: 'stripe', currency: 'USD', native: '90', fee: 0, bearer: 'platform' },
        409,
      )
      await reconcile(pay, 409)
      await reconcile({ ...pay, feeConsent: proof }, 409)
      await reconcile({ ...pay, bearer: 'platform' })
      const ok = () => ({ kind: 'check', entry: paid.finance.entries.at(-1).id, proof, success: true })
      await reconcile(ok())
      await reconcile(ok(), 409)
      const returnPayment = {
        ...receipt,
        kind: 'send',
        itemId: line,
        direction: 'refund',
        cents: 28700,
        native: '2066.40',
        reference: 'demo_back_' + idempotencyKey,
      }
      await reconcile({ ...returnPayment, native: '2066.41' }, 409)
      await reconcile(returnPayment)
      await reconcile(ok())
      assert.equal(paid.finance.refunded, 28700)
      assert.equal(paid.finance.lines[0].paid, 9000)
      assert.equal(paid.finance.invoice, null)
      continue
    }
    const unchanged = await request(endpoint)
    assert.equal(unchanged.status, 'QUOTING')
    assert.equal(unchanged.finance, null)
    assert.equal(unchanged.version, draft.version)
    assert.equal(await database.financeEvent.count({ where: { campaignId: draft.id } }), 0)
  }
  const manage = (cmd: object) => request('admin/console', cmd)
  const ctrl = await request('admin/console')
  assert.doesNotMatch(JSON.stringify(ctrl), /tokenHash|seedCipher|password|backups|identityHash/)
  const invite = await manage({ kind: 'invite', days: 7, label: 'alpha' })
  const start = await request('login/local', { token: invite.token })
  assert.equal((await request('login/session')).member, null)
  const enrolled = await request('login/confirm', { code: new TOTP({ secret: start.seed }).generate() })
  assert.equal(enrolled.backups.length, 8)
  const account = await request('login/session')
  assert.equal(account.member.label, 'alpha')
  assert.equal(account.pending, null)
  await request('login/feedback', { message: 'Test message from alpha', category: 'BUG' }, 201)
  const ticket = (await request('admin/console')).feedback[0]
  await manage({ kind: 'feedback', id: ticket.id, state: 'WORKING', response: 'Checking now' })
  assert.equal((await request('login/session')).feedback[0].response, 'Checking now')
  // Creator data rights (SPEC 4.5)
  await request('login/rights', { category: 'ERASE', scope: 'ALL', confirm: false }, 422)
  await request('login/rights', { category: 'ERASE', scope: 'ALL', note: '', confirm: true }, 201)
  await request('login/rights', { category: 'ERASE', scope: 'PROFILE', confirm: true }, 409)
  await request('login/rights', { category: 'APPEAL', target: 'SCORE', reason: 'short' }, 422)
  await request(
    'login/rights',
    { category: 'APPEAL', target: 'SCORE', reason: '互动分没有计入最近两周的原创长帖' },
    201,
  )
  const rights = (await request('admin/console')).feedback.filter((f: { category: string }) =>
    ['ERASE', 'APPEAL'].includes(f.category),
  )
  assert.equal(rights.length, 2)
  assert.match(rights.find((f: { category: string }) => f.category === 'ERASE').message, /申请删除资料/)
  await manage({ kind: 'feedback', id: rights[0].id, state: 'CLOSED', response: '已处理' })
  assert.equal((await request('admin/console')).retention.overdue, true)
  await request('admin/console', { kind: 'retention', checked: 3, cleaned: 5 }, 409)
  await manage({ kind: 'retention', checked: 12, cleaned: 2 })
  const retention = (await request('admin/console')).retention
  assert.equal(retention.overdue, false)
  assert.equal(retention.last.cleaned, 2)
  await manage({ kind: 'control', flag: 'inviteOnly', value: true, version: ctrl.settings.version })
  await request('login/logout', {})
  await request('creators', undefined, 401)
  await request('ai/match', { description: desc, budgetUsd: 1000 }, 401)
  await request('orders', undefined, 401)
  await request('campaigns', input, 401)
  await request('login/local', { token: invite.token })
  await request('login/confirm', { code: enrolled.backups[0] })
  const current = (await request('creators')).items[0]
  const memberKey = randomUUID()
  created.push(memberKey)
  const owned = await request(
    'campaigns',
    {
      ...input,
      matchId: undefined,
      acceptManualQuote: true,
      items: [{ publicId: current.publicId, version: current.version }],
    },
    201,
    'POST',
    memberKey,
  )
  const ownedReceipt = { orderNo: owned.orderNo, code: owned.code }
  await request('orders', ownedReceipt)
  await request('login/logout', {})
  const otherInvite = await manage({ kind: 'invite', days: 1, label: 'beta' })
  const otherFlow = await request('login/local', { token: otherInvite.token })
  await request('login/confirm', { code: new TOTP({ secret: otherFlow.seed }).generate() })
  await request('orders', ownedReceipt, 403)
  await request('login/logout', {})
  await request('login/local', { token: invite.token })
  await request('login/confirm', { code: enrolled.backups[0] }, 401)
  await request('login/confirm', { code: enrolled.backups[1] })
  await request('orders', ownedReceipt)
  const dashboard = await request('admin/console')
  await manage({
    kind: 'revoke',
    id: dashboard.invites.find((i: { label: string }) => i.label === 'alpha').id,
  })
  await request('creators', undefined, 401)
  await request('login/local', { token: invite.token }, 403)
  const dup = randomUUID()
  created.push(dup)
  await assert.rejects(
    database.campaignOrder.create({
      data: {
        idempotencyKey: dup,
        orderNo: 'TEST-' + dup,
        requestHash: 'test',
        contactEmail: input.contactEmail,
        brandName: input.brandName,
        targetBudgetUsd: 1000,
        productSummary: desc,
        paymentRef: ref,
      },
    }),
    { code: 'P2002' },
  )
})
