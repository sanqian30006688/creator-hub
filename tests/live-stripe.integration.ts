import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { isolated } from './isolated'
import { liveRecipient, liveEnabled, provider, type Connection } from '../src/server/stripe/client'
import { brand } from '../src/domain/brand'
import { creatorOnboarding } from '../src/server/stripe/onboarding'
import { approve, assign } from '../src/server/stripe/live'
import { checkout, group, syncPayment } from '../src/server/stripe/checkout'
import { globalRoute } from '../src/domain/global-regions'
import {
  bankDecision,
  syncBank,
  verifyCharge,
  settle,
  release,
  reserve,
} from '../src/server/stripe/moves'
import { digest } from '../src/server/http'
import { finance } from '../src/server/finance'
import { POST } from '../src/app/api/stripe/webhook/route'
import { overview } from '../src/server/operations'
import { clientOrders } from '../src/server/reports'
const db = await isolated('direct')
const platform = 'acct_offlinePlatform',
  secret = 'whsec_' + 'a'.repeat(30)
Object.assign(process.env, {
  ENABLE_STRIPE_LIVE: 'true',
  ENABLE_STRIPE_CHECKOUT: 'true',
  ENABLE_STRIPE_TRANSFERS: 'false',
  ENABLE_HTTPS_BETA: 'true',
  APP_ORIGIN: brand.origin,
  STRIPE_LIVE_ACCOUNT: platform,
  STRIPE_LIVE_WEBHOOK_SECRET: secret,
  STRIPE_LIVE_KEY: 'rk_' + 'live_' + 'x'.repeat(32),
  ENABLE_STRIPE_SANDBOX: 'false',
  ENABLE_LIVE_ORDERS: 'false',
  ENABLE_ALIPAY_BACKUP: 'false',
})
test('live rejects sandbox, unrestricted secrets, manual funding, wrong origin, unsigned and test callbacks', async () => {
  assert(liveEnabled())
  for (const [k, v] of Object.entries({
    ENABLE_STRIPE_SANDBOX: 'true',
    ENABLE_LIVE_ORDERS: 'true',
    APP_ORIGIN: 'http://localhost:3000',
    STRIPE_LIVE_KEY: 'sk_' + 'live_' + 'x'.repeat(32),
    STRIPE_LIVE_WEBHOOK_SECRET: '',
    ENABLE_ALIPAY_BACKUP: 'true',
  })) {
    const saved = process.env[k]
    process.env[k] = v
    assert.equal(liveEnabled(), false)
    process.env[k] = saved
  }
  const stripe = provider().stripe
  for (const [livemode, account, delta, ok] of [
    [false, undefined, 0, false],
    [true, 'acct_other', 0, false],
    [true, undefined, -700, false],
    [true, undefined, 0, true],
  ] as const) {
    const payload = JSON.stringify({
      id: 'evt_' + randomUUID(),
      livemode,
      account,
      type: 'checkout.session.completed',
      data: { object: { id: 'cs_live_unknown' } },
    })
    const sig = stripe.webhooks.generateTestHeaderString({
      payload,
      secret,
      timestamp: Math.floor(Date.now() / 1000) + delta,
    })
    const r = await POST(
      new Request(brand.origin + '/api/stripe/webhook', {
        method: 'POST',
        headers: { 'stripe-signature': sig },
        body: payload,
      }),
    )
    assert.equal(r.status, ok ? 200 : 400)
  }
})
for (const paymentCase of ['usd', 'gbp', 'eur', 'hkd', 'HK', 'SG', 'NZ'])
  test('offline live-shaped managed flow with ' + paymentCase, async () => {
    const bank = globalRoute(paymentCase)
    const currency = bank ? (paymentCase === 'SG' ? 'usd' : 'gbp') : paymentCase
    const idToken = randomUUID(),
      handle = 'art' + paymentCase.toLowerCase()
    const creator = await db.creator.create({
      data: {
        source: 'DIRECT',
        sourceRef: idToken,
        isActive: true,
        rights: { scopes: ['commercial', 'display'] },
        rightsUntil: new Date(Date.now() + 86400000),
      },
    })
    const member = await db.member.create({
      data: {
        identityHash: idToken,
        provider: 'x',
        label: handle,
        seedCipher: 'offline',
        lastStep: 1,
        backups: [],
      },
    })
    await db.creatorStore.create({
      data: {
        memberId: member.id,
        handle,
        reviewStatus: 'approved',
        sampleUrl: 'https://x.com/' + handle + '/status/123',
        listed: true,
        intro: 'Test',
        topics: 'test',
        offers: [],
        availableOn: new Date(),
        through: new Date(Date.now() + 86400000),
      },
    })
    const orderNo = 'XS-' + idToken.replaceAll('-', '').slice(0, 12).toUpperCase(),
      cookie = randomUUID()
    const o = await db.campaignOrder.create({
      data: {
        orderNo,
        brandName: 'Example',
        productSummary: 'product',
        memberId: 'buyer',
        targetBudgetUsd: 1000,
        quotedTotalUsd: 1000,
        contactEmail: 'offline@example.com',
        requestHash: 'xx',
        idempotencyKey: randomUUID(),
        status: 'QUOTING',
        items: {
          create: {
            creatorId: creator.id,
            deliveryStatus: 'CONFIRMED',
            agreedPriceUsd: 400,
            selectionSnapshot: { publicId: creator.publicId },
          },
        },
        access: {
          create: {
            codeHash: 'test',
            grants: {
              create: { sessionHash: digest(cookie), expiresAt: new Date(Date.now() + 86400000) },
            },
          },
        },
      },
      include: { items: true },
    })
    const id = o.id,
      itemId = o.items[0].id,
      account = 'acct_' + paymentCase,
      session = 'cs_live_' + paymentCase
    const region = bank ? paymentCase : currency === 'gbp' ? 'GB' : 'DE'
    let createdAccounts = 0,
      links = 0
    let native = false
    let disputes: { id: string; status: string; amount: number }[] = []
    let active = false,
      transferred = 0
    let payment: Record<string, unknown> = {}
    const amounts: Record<string, number> = { usd: 100000, gbp: 78000, eur: 91000, hkd: 779000 }
    const gross = amounts[currency]
    let payout: Record<string, unknown> = {}
    let expired = false,
      funds = 0,
      confirms = 0,
      fee = 120,
      posted = false,
      returned = false,
      changed = false
    const method = () => ({
      id: changed ? 'other' : 'pm_bank',
      livemode: true,
      type: 'bank_account',
      archived: false,
      restricted: false,
      usage_status: { payments: 'eligible' },
      bank_account: {
        country: region,
        bank_name: 'Fixture',
        last4: '1234',
        supported_currencies: [bank?.currency],
      },
    })
    const intent = () => ({
      ...payout,
      id: 'poi_' + paymentCase,
      livemode: true,
      from: {
        financial_account: 'fa_uk',
        currency: 'gbp',
        debited: { value: 24960 + fee, currency: 'gbp' },
      },
      to: {
        recipient: account,
        payout_method: 'pm_bank',
        currency: bank?.currency,
        credited: { currency: bank?.currency, value: 247987 },
      },
      estimated_fees: [{ type: 'network_fee', amount: { value: fee, currency: 'gbp' } }],
      fx_quote: {
        lock_status: expired ? 'expired' : 'none',
        to_currency: bank?.currency,
        rates: { gbp: { exchange_rate: '9.9354' } },
      },
      ...(confirms
        ? {
            status: posted ? 'posted' : 'processing',
            latest_payout: { type: 'outbound_payment', outbound_payment: 'obp_bank' },
          }
        : {
            status: 'requires_action',
            next_action: {
              type: 'confirm',
              confirm: { fields_to_review: ['estimated_fees', 'fx_quote'] },
            },
          }),
    })
    const c = {
      platform,
      live: true,
      stripe: {
        v2: {
          moneyManagement: {
            financialAccounts: {
              list: async ({ limit }: { limit: number }) => {
                assert(limit > 0 && limit <= 20)
                return {
                  data: [
                    {
                      id: 'fa_uk',
                      status: 'open',
                      type: 'storage',
                      country: 'GB',
                      livemode: true,
                      storage: { holds_currencies: ['gbp'] },
                      balance: { available: { gbp: { currency: 'gbp', value: funds } } },
                    },
                  ],
                }
              },
            },
            payoutMethods: {
              list: async (_: unknown, opts: { stripeContext: string }) => {
                assert.equal(opts.stripeContext, account)
                return { data: [method()] }
              },
              retrieve: async (id: string, _: unknown, opts: { stripeContext: string }) => {
                assert.equal(id, 'pm_bank')
                assert.equal(opts.stripeContext, account)
                return method()
              },
            },
            payoutIntents: {
              create: async (params: Record<string, unknown>) => {
                assert.equal(params.confirmation_method, 'manual')
                assert.deepEqual(params.amount, { value: 24960, currency: 'gbp' })
                assert.deepEqual(params.to, {
                  recipient: account,
                  currency: bank?.currency,
                  payout_method: 'pm_bank',
                })
                payout = params
                return intent()
              },
              retrieve: async () => intent(),
              confirm: async () => {
                confirms++
                return intent()
              },
              cancel: async () => ({ ...intent(), status: 'canceled' }),
            },
            outboundPayments: {
              retrieve: async () => ({
                id: 'obp_bank',
                livemode: true,
                payout_intent: intent().id,
                amount: payout.amount,
                status: returned ? 'returned' : posted ? 'posted' : 'processing',
                from: intent().from,
                to: intent().to,
              }),
            },
          },
          core: {
            accountLinks: {
              create: async (params: { account: string; use_case: { type: string } }) => {
                assert.equal(params.account, account)
                assert.equal(params.use_case.type, 'account_onboarding')
                return {
                  livemode: true,
                  account,
                  use_case: params.use_case,
                  url: 'https://accounts.stripe.com/r/fixture#' + ++links,
                }
              },
            },
            accounts: {
              create: async (
                params: {
                  identity: { country: string }
                  dashboard: string
                  configuration: unknown
                  defaults: Record<string, unknown>
                },
                opts: { idempotencyKey: string },
              ) => {
                createdAccounts++
                assert.equal(opts.idempotencyKey, 'live-recipient-' + creator.id + '-' + member.id)
                if (bank) {
                  assert.equal(params.dashboard, undefined)
                  assert.deepEqual(params.configuration, {
                    recipient: { capabilities: { bank_accounts: { [bank.rail]: { requested: true } } } },
                  })
                  assert.deepEqual(params.identity, { country: region, entity_type: 'individual' })
                  return { ...params, id: account, livemode: true }
                }
                assert.equal(params.dashboard, 'express')
                assert.equal(params.identity.country, region)
                assert.equal('currency' in params.defaults, false)
                assert.deepEqual(params.configuration, {
                  recipient: {
                    capabilities: { stripe_balance: { stripe_transfers: { requested: true } } },
                  },
                })
                return {
                  id: account,
                  identity: { country: region },
                  livemode: true,
                  dashboard: 'express',
                  metadata: { hub_creator: creator.id, hub_member: member.id },
                }
              },
              retrieve: async () =>
                bank
                  ? {
                      id: account,
                      livemode: true,
                      identity: { country: region, entity_type: 'individual' },
                      metadata: {
                        hub_creator: creator.id,
                        hub_member: member.id,
                        hub_route: 'global',
                      },
                      configuration: {
                        recipient: {
                          capabilities: {
                            bank_accounts: { [bank.rail]: { status: active ? 'active' : 'pending' } },
                          },
                        },
                      },
                    }
                  : {
                      id: account,
                      livemode: true,
                      dashboard: 'express',
                      ...(native ? { identity: { country: 'DE' } } : {}),
                      metadata: { hub_creator: creator.id, hub_member: member.id },
                      configuration: {
                        recipient: {
                          capabilities: {
                            stripe_balance: {
                              payouts: { status: active ? 'active' : 'pending' },
                              stripe_transfers: { status: 'active' },
                            },
                          },
                        },
                      },
                    },
            },
          },
        },
        checkout: {
          sessions: {
            create: async (p: {
              client_reference_id: string
              metadata: object
              line_items: { price_data: { unit_amount: number } }[]
            }) => {
              assert.equal(p.line_items[0].price_data.unit_amount, 100000)
              return {
                id: session,
                mode: 'payment',
                livemode: true,
                amount_total: 100000,
                currency: 'usd',
                client_reference_id: p.client_reference_id,
                metadata: p.metadata,
                status: 'open',
                url: 'https://checkout.stripe.com/c/pay/test',
              }
            },
            retrieve: async () => payment,
          },
        },
        transfers: {
          create: async (data: { amount: number; currency: string }) => {
            transferred++
            assert.equal(data.currency, currency)
            assert.equal(data.amount, Math.round(gross * 0.32))
            return { ...data, livemode: true, id: 'tr_' + currency }
          },
        },
        charges: { retrieve: async () => charge },
        disputes: {
          list: async ({ charge: ref }: { charge: string }) => {
            assert.equal(ref, charge.id)
            return { has_more: false, data: disputes }
          },
        },
        // A shared account also holds another business's income, which must stay on the balance.
        balance: {
          retrieve: async () => ({
            available: [{ currency, amount: 10_000_000 }],
            pending: [{ currency, amount: 0 }],
          }),
        },
        balanceTransactions: {
          list: async function* () {
            yield {
              amount: 5000,
              currency,
              type: 'payment',
              created: Math.floor(Date.now() / 1000),
              source: 'py_other',
            }
          },
        },
      },
    } as unknown as Connection
    await assert.rejects(assign(c, id, 1, itemId, handle, 'admin'))
    await db.campaignOrder.update({ where: { id }, data: { stripeLive: true } })
    await assign(c, id, 1, itemId, handle, 'operator')
    await assert.rejects(assign(c, id, 2, itemId, handle, 'operator'))
    const owner = {
      id: member.id,
      handle,
      email: 'owner@example.com',
      country: region,
      entity: 'individual' as const,
    }
    await assert.rejects(liveRecipient(c, creator.id, { ...owner, id: 'wrong' }))
    for (const country of [undefined, '', 'XX', 'KH', '__proto__']) {
      await assert.rejects(creatorOnboarding(c, creator.id, { ...owner, country }), {
        code: 'STRIPE_REGION',
      })
    }
    assert.equal(createdAccounts, 0)
    // A previous rejected /v2 account request must not strand the legitimate owner.
    await db.stripeRecipient.update({
      where: { creatorId: creator.id },
      data: { startedAt: new Date(Date.now() - 2 * 86400000) },
    })
    assert.equal(
      await creatorOnboarding(c, creator.id, owner),
      'https://accounts.stripe.com/r/fixture#1',
    )
    const created = await db.stripeRecipient.findUniqueOrThrow({ where: { creatorId: creator.id } })
    assert.equal(created.account, account)
    assert.equal(created.ready, false)
    const returning = { id: member.id, handle, email: '' }
    assert.equal(
      await creatorOnboarding(c, creator.id, returning),
      'https://accounts.stripe.com/r/fixture#2',
    )
    assert.equal(createdAccounts, 1)
    native = currency !== 'gbp'
    await assert.rejects(approve(c, id, 2, 0, 'contract', 'admin'))
    active = true
    assert.equal(await creatorOnboarding(c, creator.id, returning), null)
    assert.equal(links, 2)
    await assert.rejects(approve(c, id, 2, 70000, 'contract', 'admin'))
    const row = await approve(c, id, 2, 400, 'contract', 'admin')
    const buyer = { memberId: 'buyer', checkout: row.id, gross: 100000, cookie }
    for (const wrong of [
      { cookie: 'wrong' },
      { memberId: 'other' },
      { gross: 90000 },
      { checkout: 'other' },
    ])
      await assert.rejects(checkout(c, id, 3, { ...buyer, ...wrong }))
    const buyerOrder = (await clientOrders(cookie, 'buyer'))[0]
    assert.equal(buyerOrder.stripe?.ready, true)
    assert.deepEqual(buyerOrder.stripe?.breakdown, {
      compensation: 40000,
      service: 59600,
      tax: 400,
      gross: 100000,
    })
    assert.doesNotMatch(
      JSON.stringify(buyerOrder),
      /agreedPriceUsd|reviewRef|operatingCents|profitCents/,
    )
    assert.equal((await clientOrders(cookie, 'other')).length, 0)
    assert.match(await checkout(c, id, 3, buyer), /^https:\/\/checkout.stripe.com/)
    const r = await db.stripeCheckout.findUniqueOrThrow({ where: { campaignId: id } })
    const charge = {
      id: 'ch_' + paymentCase,
      metadata: { hub: r.id },
      paid: true,
      captured: true,
      livemode: true,
      payment_intent: 'pi_offline' + paymentCase,
      amount: 100000,
      amount_captured: 100000,
      amount_refunded: 0,
      disputed: false,
      created: Math.floor(Date.now() / 1000),
      transfer_group: group(r),
      currency: 'usd',
      balance_transaction: { amount: gross, currency, fee: 100 },
    }
    payment = {
      id: session,
      mode: 'payment',
      livemode: false,
      amount_total: 100000,
      currency: 'usd',
      client_reference_id: r.id,
      metadata: charge.metadata,
      status: 'complete',
      payment_status: 'paid',
      payment_intent: {
        id: charge.payment_intent,
        metadata: charge.metadata,
        latest_charge: charge,
        status: 'succeeded',
        livemode: true,
        amount_received: 100000,
        currency: 'usd',
        transfer_group: group(r),
      },
    }
    await assert.rejects(syncPayment(c, r))
    payment.livemode = true
    await Promise.all([syncPayment(c, r), syncPayment(c, r)])
    assert.equal(await db.financeEvent.count({ where: { campaignId: id, kind: 'fund' } }), 1)
    assert.equal((await clientOrders(cookie, 'buyer'))[0].billing?.invoiceEligible, false)
    const admin = await overview()
    assert.equal(admin.stripeReserve.unknown, 0)
    assert(admin.stripeReserve.byCurrency[currency] >= gross)
    assert(!JSON.stringify(admin).includes('ch_' + paymentCase))
    assert(!JSON.stringify(admin).includes('pm_bank'))
    const version = async () => (await db.campaignOrder.findUniqueOrThrow({ where: { id } })).version
    for (const command of [
      { kind: 'open', party: 'brand', category: 'content', proof: 'dispute' },
      { kind: 'respond', proof: 'response' },
      { kind: 'propose', rate: 80, reason: 'adjust' },
      { kind: 'decide', proof: 'settled' },
    ]) {
      await finance(id, { expectedVersion: await version(), command: { ...command, itemId } })
    }
    process.env.ENABLE_STRIPE_TRANSFERS = 'false'
    await assert.rejects(reserve(c, id, await version(), itemId, 'payout'))
    process.env.ENABLE_STRIPE_TRANSFERS = 'true'
    if (bank && currency !== 'gbp')
      await assert.rejects(reserve(c, id, await version(), itemId, 'payout'), /汇率/)
    const pay = async () =>
      reserve(c, id, await version(), itemId, 'payout', bank && currency !== 'gbp' ? '0.78' : undefined)
    const check = async () => {
      const current = await db.stripeCheckout.findUniqueOrThrow({ where: { campaignId: id } })
      await verifyCharge(c, current)
      return (await db.stripeCheckout.findUniqueOrThrow({ where: { campaignId: id } })).blocked
    }
    // Stripe leaves charge.disputed true after a win. Once the operator releases
    // the order, later checks must let the payout through.
    charge.disputed = true
    disputes = [{ id: 'du_' + paymentCase, status: 'under_review', amount: 100000 }]
    await assert.rejects(pay(), /暂停/)
    await assert.rejects(release(c, id, await version(), 'operator'), /尚未结束/)
    disputes[0].status = 'won'
    assert.equal(await check(), true)
    await release(c, id, await version(), 'operator')
    assert.equal(await check(), false)
    const move = await pay()
    const preview = await settle(c, move)
    if (bank) {
      assert(preview && !preview.funded && preview.bank.includes('1234'))
      const loadMove = () => db.stripeMove.findUniqueOrThrow({ where: { id: move.id } })
      const m = await loadMove()
      assert.equal(m.state, 'pending')
      assert.equal(m.globalGbp, 24960)
      const paidRow = await db.stripeCheckout.findUniqueOrThrow({ where: { campaignId: id } })
      await syncBank(c, paidRow, m)
      assert.equal(confirms, 0)
      const v = await version()
      const confirm = (token: string) => bankDecision(c, m, v, 'operator', token)
      await assert.rejects(confirm(preview.token), /余额不足/)
      funds = 200000
      expired = true
      await assert.rejects(confirm(preview.token), /过期/)
      expired = false
      await db.stripeCheckout.update({ where: { campaignId: id }, data: { blocked: true } })
      await assert.rejects(confirm(preview.token), /冻结/)
      await db.stripeCheckout.update({ where: { campaignId: id }, data: { blocked: false } })
      fee++
      await assert.rejects(confirm(preview.token), /变更/)
      fee--
      changed = true
      await assert.rejects(confirm(preview.token), /银行/)
      changed = false
      assert.equal(confirms, 0)
      if (region === 'NZ') {
        await bankDecision(c, m, v, 'operator', null)
        assert.equal((await loadMove()).state, 'failed')
        await assert.rejects(confirm(preview.token))
        assert.equal(confirms, 0)
      } else {
        const result = await Promise.allSettled([confirm(preview.token), confirm(preview.token)])
        assert.equal(result.filter((t) => t.status === 'fulfilled').length, 1)
        assert.equal(confirms, 1)
        assert.equal((await loadMove()).state, 'pending')
        posted = true
        await syncBank(c, paidRow, await loadMove())
        assert.equal((await loadMove()).state, 'success')
        returned = true
        await syncBank(c, paidRow, await loadMove())
        assert.equal(
          (await db.stripeCheckout.findUniqueOrThrow({ where: { campaignId: id } })).blocked,
          true,
        )
      }
      assert.equal(transferred, 0)
    } else assert.equal(transferred, 1)
    // A second dispute, an appeal or a reversed decision freezes the order again.
    const second = { id: 'du_second', status: 'needs_response', amount: 5000 }
    for (const list of [
      [disputes[0], second],
      [{ ...disputes[0], status: 'appeal_needs_response' }],
      [{ ...disputes[0], status: 'lost' }],
      [],
    ]) {
      await db.stripeCheckout.update({ where: { campaignId: id }, data: { blocked: false } })
      disputes = list
      assert.equal(await check(), true)
      await assert.rejects(release(c, id, await version(), 'operator'))
    }
  })
