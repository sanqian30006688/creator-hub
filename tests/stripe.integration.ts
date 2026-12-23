import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { isolated } from './isolated'
import { type Connection, sandbox } from '../src/server/stripe/client'
import { syncPayment, group } from '../src/server/stripe/checkout'
import { reserve, settle, verifyCharge } from '../src/server/stripe/moves'
import { changeOrder, readOrder } from '../src/server/orders'
import { finance } from '../src/server/finance'
import { POST } from '../src/app/api/stripe/webhook/route'

const client = await isolated('demo')
const platform = 'acct_offline'
Object.assign(process.env, {
  ENABLE_STRIPE_SANDBOX: 'true',
  STRIPE_SANDBOX_ACCOUNT: platform,
  STRIPE_SANDBOX_KEY: 'sk_test_' + 'x'.repeat(24),
  STRIPE_SANDBOX_WEBHOOK_SECRET: 'whsec_offline',
})
test('webhook checks original bytes, timestamp and test scope before database writes', async () => {
  const id = 'evt_' + randomUUID()
  await client.stripeReceipt.create({ data: { id, type: 'checkout.session.completed' } })
  const secret = process.env.STRIPE_SANDBOX_WEBHOOK_SECRET!
  async function submit(live: boolean, delta = 0, tamper = false) {
    const payload = JSON.stringify({
      id,
      object: 'event',
      livemode: live,
      type: 'checkout.session.completed',
    })
    const signature = sandbox().stripe.webhooks.generateTestHeaderString({
      secret,
      payload,
      timestamp: Math.floor(Date.now() / 1000) + delta,
    })
    return (
      await POST(
        new Request('http://localhost/api/stripe/webhook', {
          method: 'POST',
          body: payload + (tamper ? ' ' : ''),
          headers: { 'stripe-signature': signature },
        }),
      )
    ).status
  }
  assert.equal(await submit(true), 400)
  assert.equal(await submit(false, -600), 400)
  assert.equal(await submit(false, 0, true), 400)
  assert.equal(await submit(false), 200)
  assert.equal(await client.stripeReceipt.count(), 1)
  const key = process.env.STRIPE_SANDBOX_KEY
  try {
    process.env.STRIPE_SANDBOX_KEY = 'sk_' + 'live_' + 'x'.repeat(24)
    assert.throws(() => sandbox())
  } finally {
    process.env.STRIPE_SANDBOX_KEY = key
  }
})
test('locked quote → paid once → reserve concurrently → recover response loss → dispute freeze', async () => {
  execFileSync('pnpm', ['exec', 'tsx', 'prisma/seed.ts'], { stdio: 'pipe' })
  const creator = await client.creator.findFirstOrThrow({ where: { publicId: 'C01' } })
  const { id, items } = await client.campaignOrder.create({
    data: {
      orderNo: 'XS-STRIPE',
      brandName: 'Test',
      targetBudgetUsd: 1000,
      quotedTotalUsd: 1000,
      contactEmail: 'test@example.com',
      requestHash: 'test',
      idempotencyKey: randomUUID(),
      productSummary: 'sandbox',
      status: 'QUOTING',
      items: {
        create: {
          creatorId: creator.id,
          deliveryStatus: 'CONFIRMED',
          agreedPriceUsd: 400,
          selectionSnapshot: { publicId: 'C01' },
        },
      },
    },
    include: { items: true },
  })
  const itemId = items[0].id
  const row = await client.stripeCheckout.create({
    data: { platform, campaignId: id, grossUsd: 100000, session: 'cs_test_offline' },
  })
  const recipient = 'acct_abc'
  await client.stripeRecipient.create({
    data: { platform, creatorId: creator.id, account: recipient, ready: true },
  })
  const charge = {
    id: 'ch_fake',
    payment_intent: 'pi_fake',
    amount_captured: 100000,
    amount: 100000,
    paid: true,
    captured: true,
    livemode: false,
    disputed: false,
    amount_refunded: 0,
    currency: 'usd',
    transfer_group: group(row),
    created: Math.floor(Date.now() / 1000),
    balance_transaction: { amount: 77870, currency: 'gbp', fee: 2745 },
  }
  const session = {
    id: row.session,
    client_reference_id: row.id,
    metadata: { hub: row.id },
    livemode: false,
    mode: 'payment',
    status: 'complete',
    payment_status: 'paid',
    currency: 'usd',
    amount_total: 99999,
    payment_intent: {
      id: 'pi_fake',
      amount_received: 100000,
      currency: 'usd',
      metadata: { hub: row.id },
      status: 'succeeded',
      transfer_group: group(row),
      livemode: false,
      latest_charge: charge,
    },
  }
  const keys = new Set<string>()
  let timeout = true
  const c = {
    platform,
    stripe: {
      checkout: { sessions: { retrieve: async () => session } },
      charges: { retrieve: async () => charge },
      disputes: { list: async () => ({ has_more: false, data: [{ status: 'needs_response' }] }) },
      v2: {
        core: {
          accounts: {
            retrieve: async () => ({
              id: recipient,
              livemode: false,
              dashboard: 'express',
              identity: { country: 'GB' },
              metadata: { hub_creator: creator.id },
              configuration: {
                recipient: {
                  capabilities: {
                    stripe_balance: {
                      stripe_transfers: { status: 'active' },
                      payouts: { status: 'active' },
                    },
                  },
                },
              },
            }),
          },
        },
      },
      transfers: {
        create: async (data: object, opts: { idempotencyKey: string }) => {
          keys.add(opts.idempotencyKey)
          if (timeout) {
            timeout = false
            throw Error('timeout')
          }
          return { ...data, id: 'tr_1', livemode: false }
        },
      },
    },
  } as unknown as Connection
  await assert.rejects(
    changeOrder(id, undefined, {
      action: 'pay',
      expectedVersion: 1,
      amount: 1000,
      reference: 'demo_already',
    }),
  )
  await assert.rejects(syncPayment(c, row))
  session.amount_total = 100000
  await Promise.all([syncPayment(c, row), syncPayment(c, row)])
  const order = await readOrder(id)
  assert.equal(order.finance?.entries.length, 1)
  assert.equal(order.finance?.platformFees, 3525)
  await assert.rejects(reserve(c, id, order.version, itemId, 'payout'))
  for (const command of [
    { kind: 'open', party: 'brand', category: 'content', proof: 'dispute' },
    { kind: 'respond', proof: 'response' },
    { kind: 'propose', rate: 80, reason: 'adjust' },
    { kind: 'decide', proof: 'settled' },
  ])
    await finance(id, {
      expectedVersion: (await readOrder(id)).version,
      command: { ...command, itemId },
    })
  const version = (await readOrder(id)).version
  const results = await Promise.allSettled([
    reserve(c, id, version, itemId, 'payout'),
    reserve(c, id, version, itemId, 'payout'),
  ])
  assert.equal(results.filter((v) => v.status === 'fulfilled').length, 1)
  const move = await client.stripeMove.findFirstOrThrow()
  assert.equal(move.amount, 24918)
  await assert.rejects(
    finance(id, {
      expectedVersion: version + 1,
      command: { kind: 'check', entry: move.id, proof: 'manual', success: true },
    }),
  )
  await assert.rejects(settle(c, move), /timeout/)
  assert.equal((await readOrder(id)).finance?.lines[0].reserved, 32000)
  await settle(c, move)
  assert.equal(keys.size, 1)
  assert.equal((await readOrder(id)).finance?.lines[0].paid, 32000)
  charge.disputed = true
  await verifyCharge(c, await client.stripeCheckout.findFirstOrThrow())
  assert.equal((await readOrder(id)).connect?.checkout?.blocked, true)
  await assert.rejects(reserve(c, id, (await readOrder(id)).version, itemId, 'refund'))
})
