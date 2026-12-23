import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { brand } from '../src/domain/brand'

// Static files cannot import src/domain/brand.ts. These checks list what to update after a change.
const read = (name: string) => readFileSync(new URL('../cloudflare/' + name, import.meta.url), 'utf8')

test('brand values have the shape the app relies on', () => {
  assert.equal(new URL(brand.origin).origin, brand.origin)
  assert.match(brand.origin, /^https:/)
  assert.match(brand.statementSuffix, /^(?=.*[A-Za-z])[A-Za-z0-9 .-]{2,16}$/)
  assert.match(brand.stripeTag, /^[a-z0-9_]{2,40}$/)
  for (const address of [brand.mailFrom, brand.billingEmail])
    assert.match(address, /^[^\s@]+@[a-z0-9.-]+\.[a-z]{2,}$/i)
})

test('the landing page uses the same name, merchant and app address', () => {
  const page = read('public/site/index.html')
  const home = /rel="canonical" href="([^"]+)"/.exec(page)![1]
  assert.ok(page.includes(`property="og:site_name" content="${brand.name}"`), 'og:site_name')
  assert.ok(page.includes(brand.merchant), 'merchant')
  const links = [...page.matchAll(/href="(https:[^"]+)"/g)].map(([, href]) => href)
  for (const href of links.filter((href) => href !== home))
    assert.ok(href.startsWith(brand.origin + '/'), href)
})

test('the mail Worker accepts the same address and sender', () => {
  const config = read('wrangler.jsonc')
  assert.ok(config.includes(`"${new URL(brand.origin).host}/_notify/v1"`), 'routes')
  assert.ok(config.includes(`"allowed_sender_addresses": ["${brand.mailFrom}"]`), 'send_email')
})
