import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import Stripe from 'stripe'
import { isolated, rightsUntil } from './isolated'
import { brand } from '../src/domain/brand'
import { creatorOnboarding, onboardingError } from '../src/server/stripe/onboarding'

const db = await isolated('direct')
const platform = 'acct_offlineTest'
const key = 'rk_' + 'live_' + 'x'.repeat(32)
Object.assign(process.env, {
  ENABLE_HTTPS_BETA: 'true',
  APP_ORIGIN: brand.origin,
  ENABLE_STRIPE_LIVE: 'true',
  ENABLE_STRIPE_SANDBOX: 'false',
  ENABLE_LIVE_ORDERS: 'false',
  ENABLE_ALIPAY_BACKUP: 'false',
  STRIPE_LIVE_KEY: key,
  STRIPE_LIVE_ACCOUNT: platform,
  STRIPE_LIVE_WEBHOOK_SECRET: 'whsec_' + 'x'.repeat(32),
})
for (const country of ['DE', 'US', 'CA', 'HK']) {
  test(
    'Stripe SDK verifies ' + country + ', preserves the account retry key and renews only the link',
    async () => {
      const handle = 'sdk_fixture_' + country.toLowerCase()
      const { id } = await db.member.create({
        data: {
          provider: 'x',
          identityHash: randomUUID(),
          label: 'test',
          seedCipher: 'fixture',
          lastStep: 1,
          backups: [],
        },
      })
      const { id: creatorId } = await db.creator.create({
        data: {
          source: 'DIRECT',
          sourceRef: randomUUID(),
          isActive: true,
          rights: { scopes: ['commercial', 'display'] },
          rightsUntil: new Date(rightsUntil),
        },
      })
      await db.creatorStore.create({
        data: {
          memberId: id,
          handle,
          reviewStatus: 'approved',
          sampleUrl: 'https://x.com/' + handle + '/status/123',
          listed: true,
          intro: 'fixture',
          topics: 'test',
          offers: [],
          availableOn: new Date(),
          through: new Date(rightsUntil),
        },
      })
      await db.stripeRecipient.create({ data: { memberId: id, handle, creatorId, platform } })
      const global = country === 'HK'
      const owner = {
        id,
        handle,
        email: 'test@example.com',
        country,
        ...(global ? { entity: 'individual' as const } : {}),
      }
      const attempts: string[] = []
      const account = 'acct_localRecipient' + country
      const crossBorder = !global && country !== 'DE'
      let supported = false
      let specReads = 0
      let links = 0
      const httpClient = Stripe.createFetchHttpClient(async (input, init) => {
        const path = new URL(String(input)).pathname
        if (path.startsWith('/v1/country_specs/')) {
          assert.equal(init?.method, 'GET')
          const id = path.split('/').at(-1)
          assert(crossBorder && (id === 'GB' || id === country))
          specReads++
          return Response.json({ id, supported_transfer_countries: supported ? [country] : [] })
        }
        const headers = new Headers(init?.headers)
        const body = JSON.parse(String(init?.body || '{}'))
        const identity = { country: owner.country, ...(global ? { entity_type: 'individual' } : {}) }
        const base = {
          object: 'v2.core.account',
          livemode: true,
          id: account,
          identity,
          ...(global
            ? {
                configuration: {
                  recipient: {
                    capabilities: { bank_accounts: { swift: { status: links ? 'active' : 'pending' } } },
                  },
                },
              }
            : { dashboard: 'express' }),
          metadata: {
            hub_creator: creatorId,
            hub_member: id,
            ...(global ? { hub_route: 'global' } : {}),
          },
        }
        if (path === '/v2/core/accounts') {
          assert.equal(init?.method, 'POST')
          assert.equal(body.dashboard, global ? undefined : 'express')
          assert.deepEqual(body.identity, identity)
          if (global)
            assert.deepEqual(body.configuration.recipient.capabilities, {
              bank_accounts: { swift: { requested: true } },
            })
          else
            assert.equal(
              body.configuration.recipient.capabilities.stripe_balance.stripe_transfers.requested,
              true,
            )
          attempts.push(headers.get('idempotency-key')!)
          if (attempts.length === 1)
            return Response.json(
              {
                error: {
                  type: 'invalid_request_error',
                  code: 'unsupported_field_for_configs',
                  param: 'dashboard',
                  message: 'fixture-private',
                },
              },
              { status: 400, headers: { 'request-id': 'req_SDKfixture' } },
            )
          return Response.json(base)
        }
        if (path === '/v2/core/accounts/' + account) {
          assert.equal(init?.method, 'GET')
          return Response.json(base)
        }
        if (global && path === '/v2/money_management/payout_methods') {
          assert.equal(init?.method, 'GET')
          assert.equal(headers.get('stripe-context'), account)
          return Response.json({
            data: [
              {
                type: 'bank_account',
                id: 'pm_hk',
                livemode: true,
                usage_status: { payments: 'eligible' },
                bank_account: { country: 'HK', supported_currencies: ['hkd'] },
              },
            ],
            next_page_url: null,
          })
        }
        assert.equal(path, '/v2/core/account_links')
        assert.equal(body.account, account)
        assert.equal(body.use_case.type, 'account_onboarding')
        assert.equal(body.use_case.account_onboarding.refresh_url, brand.origin + '/creator')
        return Response.json({
          object: 'v2.core.account_link',
          account,
          livemode: true,
          use_case: body.use_case,
          url: 'https://accounts.stripe.com/r/fixture#' + ++links,
        })
      })
      const c = { platform, live: true, stripe: new Stripe(key, { httpClient, maxNetworkRetries: 0 }) }
      if (crossBorder) {
        await assert.rejects(creatorOnboarding(c, creatorId, owner), /跨境转账/)
        assert.equal(attempts.length, 0)
        assert.equal(
          (await db.stripeRecipient.findUniqueOrThrow({ where: { creatorId } })).startedAt,
          null,
        )
        supported = true
      }
      await assert.rejects(
        creatorOnboarding(c, creatorId, owner).catch(onboardingError),
        (e: unknown) =>
          e instanceof Error &&
          e.message.includes('req_SDKfixture') &&
          !e.message.includes('fixture-private'),
      )
      assert.equal((await db.stripeRecipient.findUniqueOrThrow({ where: { creatorId } })).account, null)
      assert.equal(
        await creatorOnboarding(c, creatorId, owner),
        'https://accounts.stripe.com/r/fixture#1',
      )
      assert.equal(
        await creatorOnboarding(c, creatorId, { id, handle, email: '' }),
        global ? null : 'https://accounts.stripe.com/r/fixture#2',
      )
      if (global)
        assert.equal(
          (await db.stripeRecipient.findUniqueOrThrow({ where: { creatorId } })).payoutMethod,
          'pm_hk',
        )
      assert.deepEqual(attempts, Array(2).fill('live-recipient-' + creatorId + '-' + id))
      assert.equal(specReads, crossBorder ? 6 : 0)
    },
  )
}
