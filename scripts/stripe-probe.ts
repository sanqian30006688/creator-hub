// Read-only checks. Never print an API response, a secret, a customer or a balance.
import { connect, liveEnabled } from '../src/server/stripe/client'
import { fundingAccount } from '../src/server/stripe/global-recipient'
import { randomUUID } from 'node:crypto'
import assert from 'node:assert/strict'
async function main() {
  assert(liveEnabled())
  const c = await connect()
  const { stripe, live } = c
  assert(live)
  console.log('LIVE_PLATFORM_OK')
  const readonly: Record<string, () => PromiseLike<unknown>> = {
    gbpFunding: () => fundingAccount(c),
    payoutMethods: () => stripe.v2.moneyManagement.payoutMethods.list({ limit: 1 }),
    payoutIntents: () => stripe.v2.moneyManagement.payoutIntents.list({ limit: 1 }),
    outboundPayments: () => stripe.v2.moneyManagement.outboundPayments.list({ limit: 1 }),
    checkout: () => stripe.checkout.sessions.list({ limit: 1 }),
    refund: () => stripe.refunds.list({ limit: 1 }),
    charges: () => stripe.charges.list({ limit: 1 }),
    disputes: () => stripe.disputes.list({ limit: 1 }),
    intents: () => stripe.paymentIntents.list({ limit: 1 }),
    transfers: () => stripe.transfers.list({ limit: 1 }),
    recipient: () =>
      stripe.v2.core.accounts.list({
        limit: 1,
        applied_configurations: ['recipient'],
      }),
    ledger: () => stripe.balanceTransactions.list({ limit: 1 }),
  }
  for (const [name, probe] of Object.entries(readonly)) {
    try {
      await probe()
      console.log('READ_OK', name)
    } catch (e) {
      console.log('READ_FAILED', name)
      throw e
    }
  }
  const spec = await stripe.countrySpecs.retrieve('GB')
  for (const name of ['gbp', 'eur', 'usd', 'hkd']) {
    const countries = spec.supported_bank_account_currencies[name]
    console.log('GB_SPEC', name, countries?.join(',') || 'unlisted')
  }
  if (process.argv.includes('--endpoint')) {
    const payload = JSON.stringify({
      id: 'evt_' + randomUUID(),
      livemode: true,
      object: 'event',
      type: 'site.diagnostic',
      data: { object: {} },
    })
    const sig = stripe.webhooks.generateTestHeaderString({
      payload,
      secret: process.env.STRIPE_LIVE_WEBHOOK_SECRET!,
    })
    const url = process.env.APP_ORIGIN + '/api/stripe/webhook'
    for (const [content, status] of [
      [payload + ' ', 400],
      [payload, 200],
    ] as const) {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'stripe-signature': sig },
        body: content,
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
      })
      console.log('EDGE_SIGNATURE', res.status)
      assert.equal(res.status, status)
    }
  }
}
main().catch((e) => {
  console.error('PROBE_FAILED', e?.type ?? e?.name, e?.statusCode, e?.code)
  process.exitCode = 1
})
