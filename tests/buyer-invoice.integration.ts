import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { NextRequest } from 'next/server'
import { GET, POST } from '../src/app/api/orders/invoice/route'
import { betaCookie } from '../src/server/identity'
import { digest, random } from '../src/server/http'
import { isolated } from './isolated'
import { brand } from '../src/domain/brand'
import { advance, place } from '../src/server/deal-orders'
import { dateOf, day } from '../src/domain/deals'
import { clientOrders } from '../src/server/reports'
import { finance, ledger, logQuery } from '../src/server/finance'
import type { BuyerStatement } from '../src/domain/buyer-invoice'
const db = await isolated('demo')
const origin = process.env.APP_ORIGIN!
async function person() {
  const raw = random()
  const member = await db.member.create({
    data: {
      provider: 'local',
      identityHash: random(),
      label: 'Test',
      seedCipher: 'mock',
      lastStep: 0,
      backups: [],
      sessions: { create: { tokenHash: digest(raw), expiresAt: new Date(Date.now() + day) } },
    },
  })
  const token = random(),
    grant = token + '.' + digest(['browser', 'demo', token])
  async function call(orderNo: string, status = 200, input?: object, csrf = '', receipt = grant) {
    const req = new NextRequest(origin + '/api/orders/invoice?orderNo=' + orderNo, {
      method: input ? 'POST' : 'GET',
      body: input ? JSON.stringify(input) : undefined,
      headers: {
        host: new URL(origin).host,
        origin,
        cookie: betaCookie() + '=' + raw + '; hub_orders_demo=' + receipt,
        'x-csrf': csrf,
        'content-type': 'application/json',
      },
    })
    const res = await (input ? POST : GET)(req)
    const response = await res.json()
    assert.equal(res.status, status, response.error?.message)
    assert.match(res.headers.get('cache-control') ?? '', /no-store/)
    return response.data as BuyerStatement
  }
  return { call, grant, member }
}
const form = (s: BuyerStatement) => ({
  revision: s.revision,
  buyer: 'North Studio Ltd',
  buyerAddress: '123 Sample Road, Fiction City, UK',
  buyerTaxId: 'TEST-007',
  buyerRegion: 'outside_US',
  acknowledged: true,
})
test('managed invoice requires a signed-in buyer plus a current grant and matching Stripe funding', async () => {
  const buyer = await person(),
    stranger = await person()
  const no = 'XS-00000000AB12'
  const o = await db.campaignOrder.create({
    data: {
      idempotencyKey: randomUUID(),
      orderNo: no,
      memberId: buyer.member.id,
      brandName: 'Test buyer',
      productSummary: 'Demo test product',
      contactEmail: 'contact@example.invalid',
      targetBudgetUsd: 1000,
      quotedTotalUsd: 820,
      status: 'QUOTING',
      requestHash: random(),
      access: {
        create: {
          codeHash: random(),
          grants: {
            create: { sessionHash: digest(buyer.grant), expiresAt: new Date(Date.now() + day) },
          },
        },
      },
    },
  })
  await buyer.call(no, 409)
  const transfer = {
    channel: 'stripe',
    currency: 'USD',
    native: '820',
    reference: 'demo_pi_test',
    bearer: 'platform',
    fee: 2300,
    proof: 'private reference',
  }
  const fund = {
    kind: 'fund',
    agreement: 'private agreement',
    lines: [{ itemId: 'private', price: 60000, gross: 82000 }],
    transfer,
  }
  const update = (data: object) => db.campaignOrder.update({ where: { id: o.id }, data })
  await update({
    version: 2,
    paidAt: new Date(),
    status: 'PAID',
    paymentRef: 'demo_wrong',
    paidAmountUsd: 820,
    confirmedBy: 'stripe-sandbox',
    financeEvents: { create: { kind: 'fund', orderVersion: 2, data: fund } },
    stripeCheckout: {
      create: { platform: 'test', grossUsd: 82000, intent: 'pi_test', charge: 'ch_test', blocked: true },
    },
  })
  await buyer.call(no, 409)
  await update({ paymentRef: transfer.reference })
  await buyer.call(no, 409)
  await update({ stripeCheckout: { update: { blocked: false } } })
  await stranger.call(no, 404, undefined, '', buyer.grant)
  await buyer.call(no, 404, undefined, '', stranger.grant)
  const details = await buyer.call(no)
  assert.equal(details.method, 'Stripe test payment')
  assert.equal(details.gross, 82000)
  // Random hex digests can themselves contain "fee" or "60000".
  const { csrf, revision, ...invoice } = details
  for (const hash of [csrf, revision]) assert.match(hash, /^[0-9a-f]{64}$/)
  assert.doesNotMatch(JSON.stringify(invoice), /60000|pi_test|ch_test|private|fee|transfer|profit/)
  await buyer.call(no, 422, { ...form(details), taxBps: 0 }, details.csrf)
  await buyer.call(no, 422, { ...form(details), acknowledged: false }, details.csrf)
  await update({ version: 3 })
  await buyer.call(no, 409, form(details), details.csrf)
  const current = await buyer.call(no)
  const [a, b] = await Promise.all([1, 2].map(() => buyer.call(no, 200, form(current), current.csrf)))
  assert.deepEqual(a, b)
  assert.equal(a.papers[0].number, 'SAMPLE-' + no)
  assert.equal(a.papers[0].amount, 82000)
  assert.equal(a.billing.taxBps, 0)
  assert.equal(a.billing.seller, brand.invoice.seller)
  assert.equal(a.billing.sellerRegistration, brand.invoice.registration)
  assert.equal(a.papers[0].tax, 0)
  await buyer.call(no, 409, { ...form(current), buyerRegion: 'US' }, current.csrf)
  const logs = await db.financeEvent.findMany({ where: { campaignId: o.id }, ...logQuery })
  assert.equal(logs.length, 2)
  assert.doesNotMatch(JSON.stringify(logs), /North Studio|Sample Road|TEST-007/)
  assert.equal(ledger(logs)?.invoice?.billing.buyer, 'North Studio Ltd')
  assert.doesNotMatch(
    JSON.stringify(await clientOrders(buyer.grant, buyer.member.id)),
    /North Studio|Sample Road|TEST-007/,
  )
  await assert.rejects(
    finance(o.id, {
      expectedVersion: 4,
      command: {
        kind: 'invoice',
        billing: {
          buyer: a.billing.buyer,
          buyerAddress: a.billing.buyerAddress,
          serviceDate: a.billing.serviceDate,
        },
      },
    }),
    /已生成/,
  )
  await db.orderGrant.deleteMany({ where: { campaignId: o.id } })
  await buyer.call(no, 404)
})
test('CNY booking uses brand gross, keeps the original immutable and links refunds to a single sample', async () => {
  const buyer = await person(),
    creator = await person()
  const offer = { net: 30000, format: 'POST', currency: 'CNY' } as const
  const store = await db.creatorStore.create({
    data: {
      memberId: creator.member.id,
      handle: 'sample',
      sampleUrl: 'https://x.com/sample/status/123',
      listed: true,
      reviewStatus: 'approved',
      intro: 'sample',
      topics: 'AI 编程',
      offers: [offer],
      availableOn: new Date(dateOf()),
      through: new Date(dateOf(Date.now() + day)),
    },
  })
  async function order() {
    const id = await place(buyer.member.id, {
      action: 'place',
      terms: 'platform-v2',
      storeId: store.id,
      requestKey: randomUUID(),
      brand: 'Beta',
      brief: 'demo booking',
      offer,
      expectedGross: 36000,
      scheduled: dateOf(),
      version: store.version,
      simulation: true,
    })
    const { orderNo } = await db.smallOrder.findUniqueOrThrow({ where: { id } })
    return {
      id,
      no: orderNo,
      cancel: () =>
        advance({ role: 'member', id: buyer.member.id }, { action: 'cancel', version: 1, id }),
    }
  }
  const first = await order()
  const s = await buyer.call(first.no)
  await creator.call(first.no, 404)
  const result = await buyer.call(first.no, 200, form(s), s.csrf)
  assert.equal(result.papers[0].amount, 36000)
  assert.equal(result.currency, 'CNY')
  assert.equal(result.billing.taxBps, 0)
  assert.equal(result.billing.proposedCollector, brand.merchant + ' · Stripe')
  assert.doesNotMatch(
    (await db.smallInvoice.findUniqueOrThrow({ where: { orderId: first.id } })).cipher,
    /North Studio|TEST-007/,
  )
  await first.cancel()
  const after = await buyer.call(first.no)
  assert.deepEqual(after.papers[0], result.papers[0])
  assert.equal(after.papers.length, 2)
  assert.deepEqual(after.billing, result.billing)
  assert.equal(after.papers[1].original, result.papers[0].number)
  assert.equal(after.papers[1].amount, 36000)
  assert.equal(after.refunded, 36000)
  const next = await order()
  await next.cancel()
  await buyer.call(next.no, 409)
  assert.equal(await db.smallInvoice.count(), 1)
})
