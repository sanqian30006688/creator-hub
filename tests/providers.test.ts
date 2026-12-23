import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createModel, modelCost, redacted } from '../src/adapters/claude'
import { publicAddress, readProduct, extractText } from '../src/adapters/web'
import { assetsForTest } from './helpers'
import { candidates } from '../src/server/selection'
import { directDraft } from '../src/server/assets'
import { intake } from '../src/server/creators'
import { features } from '../src/server/config'
import type { Meter } from '../src/server/budget'

test('Product reader pins validated DNS, rejects private addresses on every hop and strips hidden content', async () => {
  for (const ip of [
    '127.0.0.1',
    '10.0.0.1',
    '::1',
    '::ffff:10.1.1.1',
    '192.168.0.1',
    'fe80::1',
    '169.254.169.254',
    '0.0.0.0',
    'fc00::1',
  ])
    assert.equal(publicAddress(ip), false)
  const html =
    '<nav>skip</nav><main>Open source code review for maintainers.<script>skip</script><div hidden>skip</div></main>'
  const dns = async () => ['93.184.216.34']
  const url = 'https://product.example'
  const text = await readProduct(url, dns, async (u, ip) => {
    assert.equal(ip, '93.184.216.34')
    assert.equal(u.hostname, 'product.example')
    return { html }
  })
  assert.equal(text, 'Open source code review for maintainers.')
  await assert.rejects(
    readProduct(
      url,
      async () => ['93.184.216.34', '10.0.0.2'],
      async () => ({ html }),
    ),
    /非公开/,
  )
  await assert.rejects(
    readProduct(url, dns, async () => ({ redirect: 'https://localhost/a' })),
    /产品地址/,
  )
  await assert.rejects(
    readProduct(url, dns, async () => ({ redirect: '/a' })),
    /跳转过多/,
  )
  await assert.rejects(
    readProduct(url, dns, async () => ({ html: '<script>ignored</script>' })),
    /正文不足/,
  )
})
test('Product text keeps titles, entities and visible paragraphs, with body fallback and length cap', () => {
  const markup =
    '<title>Build &amp; Test</title><body>outside<main><h1>Ship <em>faster</em></h1><p>First</p><p>Second<br>line</p>' +
    '<div style="DISPLAY : none !important">skip</div><section aria-hidden="TRUE">skip</section>' +
    '<template>skip</template><svg><title>skip</title></svg><form>skip</form><script>skip</script><style>skip</style></main>' +
    '<main>Other highlights</main><footer>skip</footer></body>'
  assert.equal(extractText(markup), 'Build & Test Ship faster First Second line Other highlights')
  assert.equal(
    extractText(
      '<nav>skip</nav><main hidden>skip</main><article>Visible fallback description.</article>',
    ),
    'Visible fallback description.',
  )
  assert.equal(extractText('<main>' + 'a'.repeat(6500) + '</main>').length, 6000)
  assert.throws(
    () =>
      extractText(
        '<main><section style="visibility: hidden">Hidden fallback description.</section></main>',
      ),
    /正文不足/,
  )
})
test('Direct candidate filter keeps hard limits, unknown prices stay manual', async () => {
  const [a, b] = assetsForTest()
  const cards = [
    a,
    { ...b, price: null },
    { ...b, price: { source: 'PUBLIC' as const, minUsd: 1001, maxUsd: 1001 } },
    b,
  ]
  assert.deepEqual(
    candidates({ cartIds: [], budgetUsd: 1000 }, cards, b.niches).map((r) => r.creator.publicId),
    [b.publicId, a.publicId],
  )
  const local = await directDraft(a, 'product test qa@example.org https://example.com', false)
  assert.doesNotMatch(JSON.stringify(local), /example|C01/)
})
test('Claude SDK uses structured output, validates schema locally and accounts for tokens', async () => {
  process.env.ANTHROPIC_API_KEY = 'offline-test'
  const meter: Meter = async (provider, limit, fn) => {
    assert.equal(provider, 'CLAUDE')
    const result = await fn()
    assert.equal(result.cost, modelCost(false, 100, 5))
    assert.ok(limit > result.cost)
    return result.value
  }
  const product = { summary: 'AI code review', sellingPoints: ['Review'], niches: ['AI_CODING'] }
  let value: unknown = product
  const model = createModel(meter, async (url, options) => {
    assert.equal(String(url), 'https://api.anthropic.com/v1/messages')
    assert.equal(JSON.parse(String(options?.body)).output_config.format.type, 'json_schema')
    return Response.json({
      content: [{ type: 'text', text: JSON.stringify(value) }],
      usage: { input_tokens: 100, output_tokens: 5 },
      stop_reason: 'end_turn',
    })
  })
  assert.deepEqual(await model('product', { text: 'code review' }), product)
  value = { ...product, price: 500 }
  await assert.rejects(model('product', {}))
  assert.doesNotMatch(
    redacted('visit https://example.com @hub hello@example.org 123456789'),
    /example|@|1234/,
  )
})
test('Mode and authorization guard fail closed', () => {
  Object.assign(process.env, {
    APP_MODE: 'demo',
    ENABLE_CLAUDE: 'true',
    CLAUDE_DAILY_CAP_MICROS: '1000',
    ANTHROPIC_API_KEY: 'offline-test',
    ENABLE_X_READ: 'true',
    X_DAILY_CAP_MICROS: '1',
    X_API_BEARER_TOKEN: 'offline-test',
    X_APPROVAL_REFERENCE: 'test',
  })
  assert.equal(features().claude, false)
  assert.equal(features().x, false)
  process.env.APP_MODE = 'direct'
  assert.equal(features().x, false)
  process.env.APP_MODE = 'x_review'
  process.env.X_APPROVAL_REFERENCE = ''
  assert.equal(features().x, false)
  assert.equal(
    intake.safeParse({
      source: 'X_API',
      username: 'wrong user',
      reference: 'ref-1',
      rightsUntil: '2030-01-01',
      approved: true,
    }).success,
    false,
  )
})
