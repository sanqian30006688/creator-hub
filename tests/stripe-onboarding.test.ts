import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { globalRegions } from '../src/domain/global-regions'
import Stripe from 'stripe'
import { CreatorBank } from '../src/components/live-stripe'
import type { Desk } from '../src/contracts/deals'
import { stripeRedirectAllowed, transferRegions } from '../src/domain/stripe-onboarding'
import { onboardingError } from '../src/server/stripe/onboarding'

test('creator and buyer Stripe destinations are separate and HTTPS only', () => {
  for (const url of [
    'https://accounts.stripe.com/r/fixture#once',
    'https://connect.stripe.com/setup/test',
  ]) {
    assert(stripeRedirectAllowed('creator', url))
    assert(!stripeRedirectAllowed('buyer', url))
  }
  for (const url of ['https://checkout.stripe.com/c/pay/test', 'https://pay.stripe.com/receipts/test']) {
    assert(stripeRedirectAllowed('buyer', url))
    assert(!stripeRedirectAllowed('creator', url))
  }
  for (const url of [
    'http://accounts.stripe.com',
    'https://accounts.stripe.com.example.com',
    'https://example.org@connect.stripe.com',
    'https://connect.stripe.com:9000',
    '//connect.stripe.com',
    'bad url',
  ]) {
    assert(!stripeRedirectAllowed('creator', url))
  }
})
test('only new recipients see a required, unselected transfer region and contact email', () => {
  const render = (started: boolean) =>
    renderToStaticMarkup(
      createElement(CreatorBank, {
        data: {
          stripeRecipient: { publicId: 'one', profile: 'creator', started, ready: false },
        } as Desk,
      }),
    )
  const form = render(false)
  assert.equal(Object.keys(transferRegions).length, 34)
  assert.match(form, /select name="country" required/)
  assert.match(form, /value="" disabled="" selected=""/)
  assert.doesNotMatch(form, /value="[A-Z]{2}" selected|value="(CN|KH|ZZ)"/)
  assert.match(form, /value="US">美国（US） · 跨境申请/)
  assert.match(form, /value="CA">加拿大（CA） · 跨境申请/)
  assert.equal(new Set([...Object.keys(globalRegions), ...Object.keys(transferRegions)]).size, 101)
  assert.equal(Object.keys(globalRegions).length, 67)
  for (const [code, { name, currency }] of Object.entries(globalRegions))
    assert(
      form.includes('value="' + code + '">' + name + '（' + code + '） · ' + currency.toUpperCase()),
    )
  assert.match(form, /中国香港（HK） · HKD/)
  assert.match(form, /新加坡（SG） · SGD/)
  assert.match(form, /新西兰（NZ） · NZD/)
  assert.match(form, /name="email"/)
  assert.doesNotMatch(render(true), /name="email"|name="country"/)
  assert.match(render(true), /继续入驻/)
})
test('Stripe configuration errors show a request reference, never the private payload', () => {
  const err = new Stripe.errors.StripeInvalidRequestError({
    type: 'invalid_request_error',
    message: 'secret@example.com',
    code: 'unsupported_field_for_configs',
    statusCode: 400,
    requestId: 'req_Fixture',
  })
  assert.throws(
    () => onboardingError(err),
    (e: unknown) =>
      e instanceof Error && e.message.includes('req_Fixture') && !e.message.includes('secret'),
  )
})
