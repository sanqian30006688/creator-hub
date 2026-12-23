import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { randomUUID } from 'node:crypto'
import { isolated, rightsUntil, fakeModel } from './isolated'
import { register, intake, withdraw } from '../src/server/creators'
import { features } from '../src/server/config'
import { catalog } from '../src/server/catalog'
import { selectDirect } from '../src/server/selection'
import { metered, status } from '../src/server/budget'
import { estimateJob, enqueue, execute } from '../src/server/jobs'
import { pricingDefaults } from '../src/domain/pricing'
import { batchCreators } from '../src/server/batch'
import { clientOrders } from '../src/server/reports'
import { digest } from '../src/server/http'
import { overview } from '../src/server/operations'
import { changeOrder, readOrder } from '../src/server/orders'
const client = await isolated('direct')
test('Direct intake, consent, local ranking, versioned draft and withdrawal', async () => {
  const data = intake.parse({
    source: 'DIRECT',
    name: 'private user',
    reference: 'permission-123',
    rightsUntil,
    approved: true,
    allowModel: true,
    lang: 'zh',
    style: '实操教程',
    niche: 'AI_CODING',
    publicPriceUsd: 350,
    bio: 'private bio',
  })
  const row = await register(data)
  await assert.rejects(register(data), { code: 'DUPLICATE' })
  await assert.rejects(register({ ...data, rightsUntil: '2000-01-01' }), { code: 'INVALID_INPUT' })
  const other = await register({ ...data, allowModel: false, reference: 'permission-456' })
  assert.equal((await catalog()).length, 0)
  await client.creator.updateMany({ data: { isActive: true, verifiedPriceUsd: 271 } })
  const cards = await catalog()
  assert.doesNotMatch(JSON.stringify(cards), /private|permission|271|bio/)
  const input = { description: '一款帮助开发者审查代码的实用工具', cartIds: [], budgetUsd: 400 }
  assert.equal((await selectDirect(input, [], features())).emptyReason, 'NO_CREATORS')
  const unpriced = cards.map((card) => ({ ...card, price: null }))
  assert.equal((await selectDirect(input, unpriced, features())).emptyReason, 'NO_PRICES')
  const lowBudget = await selectDirect({ ...input, budgetUsd: 1 }, cards, features())
  assert.equal(lowBudget.ranked.length, 0)
  assert.equal(lowBudget.emptyReason, undefined)
  const local = await selectDirect(input, cards, features())
  assert.equal(local.mode, 'rules')
  assert.equal(local.remainingUsd, 50)
  await assert.rejects(
    selectDirect(
      { ...input, description: undefined, productUrl: 'https://example.com' },
      cards,
      features(),
    ),
    { code: 'DESCRIPTION_REQUIRED' },
  )
  const calls: string[] = []
  const model = fakeModel((s) => {
    calls.push(s)
    if (JSON.parse(s).text)
      return { summary: 'review', niches: ['AI_CODING'], sellingPoints: ['review'] }
    return { ranked: [{ id: 'k0', reason: '代码审查实操教程', format: 'POST' }] }
  })
  const result = await selectDirect(input, cards, { ...features(), claude: true }, model)
  assert.equal(result.mode, 'claude')
  assert.equal(JSON.parse(calls[1]).options.length, 1)
  assert.doesNotMatch(calls.join(''), /private|permission|350|271|D[A-F0-9]{10}/)
  const order = await client.campaignOrder.create({
    data: {
      orderNo: 'XS-test',
      idempotencyKey: randomUUID(),
      requestHash: 'test',
      brandName: 'testing',
      productSummary: input.description,
      contactEmail: 'test@example.invalid',
      targetBudgetUsd: 400,
      status: 'QUOTING',
      items: {
        create: {
          creatorId: row.id,
          selectionSnapshot: { publicId: row.publicId },
          aiMatchReason: 'test',
        },
      },
    },
  })
  const job = { target: order.id, kind: 'assets' as const, version: 1 }
  const id = await enqueue(job, randomUUID(), await estimateJob(job))
  await execute(id)
  assert.equal((await client.job.findUniqueOrThrow({ where: { id } })).status, 'SUCCEEDED')
  assert.match(JSON.stringify((await client.campaignItem.findFirstOrThrow()).generatedBrief), /本地模板/)
  await assert.rejects(
    changeOrder(order.id, undefined, {
      action: 'quote',
      expectedVersion: 2,
      amount: 380,
      paymentLink: 'https://buy.stripe.com/abcdefghijk',
    }),
  )
  const original = await changeOrder(order.id, undefined, {
    action: 'quote',
    expectedVersion: 2,
    amount: 380,
  })
  assert.equal(original.pricing?.result.missing, 1)
  assert.equal(original.pricing?.result.totals, null)
  const item = original.items[0]
  const pricing = { ...pricingDefaults, estimates: [{ itemId: item.id, usd: 220 }] }
  const revised = await changeOrder(order.id, undefined, {
    action: 'quote',
    expectedVersion: original.version,
    amount: 380,
    pricing,
  })
  assert.equal(revised.pricing?.result.plan?.procurementCents, 22000)
  assert.doesNotMatch(
    JSON.stringify(revised.pricing),
    /private|permission|bio|verifiedPrice|contactEmail/,
  )
  const contacted = await changeOrder(order.id, item.id, {
    expectedVersion: item.version,
    action: 'contact',
    outreach: { kind: 'SENT', channel: 'EMAIL', note: 'private invitation', followUpDate: rightsUntil },
  })
  const confirmed = await changeOrder(order.id, item.id, {
    expectedVersion: contacted.items[0].version,
    scheduledFor: rightsUntil,
    action: 'confirm',
    amount: 250,
    form: 'POST',
  })
  const locked = await changeOrder(order.id, undefined, {
    action: 'quote',
    expectedVersion: confirmed.version,
    amount: 380,
    pricing,
  })
  assert.equal(locked.pricing?.result.plan?.procurementCents, 25000)
  assert.equal(locked.pricing?.result.confirmed, 1)
  assert.equal(revised.pricing?.result.plan?.procurementCents, 22000)
  await assert.rejects(
    changeOrder(order.id, undefined, {
      expectedVersion: locked.version,
      action: 'pay',
      reference: 'demo_1234567',
      amount: 380,
    }),
  )
  await client.matchRun.create({
    data: {
      productHash: 'test',
      sessionHash: 'test',
      product: {},
      ranked: [{ id: row.publicId, reason: 'test' }],
      expiresAt: new Date(),
    },
  })
  assert.equal(await client.outreach.count(), 1)
  const stats = await overview()
  assert.equal(stats.orders[0].items[0].latest?.channel, 'EMAIL')
  assert.doesNotMatch(JSON.stringify(stats), /private invitation|permission-123/)
  const guest = randomUUID()
  const access = {
    codeHash: 'test',
    grants: { create: { sessionHash: digest(guest), expiresAt: new Date(Date.now() + 60000) } },
  }
  await client.campaignOrder.update({
    where: { id: order.id },
    data: { status: 'COMPLETED', paidAmountUsd: 380, access: { create: access } },
  })
  await client.campaignItem.update({
    where: { id: item.id },
    data: { deliveryStatus: 'VERIFIED', publishedTweetUrl: 'https://x.com/sample/status/12' },
  })
  const report = {
    approved: true,
    measuredOn: new Date().toISOString().slice(0, 10),
    impressions: 1234,
    likes: 1,
    replies: null,
    reposts: null,
    bookmarks: null,
    shareLink: true,
  }
  await changeOrder(order.id, item.id, {
    action: 'report',
    expectedVersion: locked.items[0].version,
    report,
  })
  assert.equal((await clientOrders(guest))[0].items[0].link, 'https://x.com/sample/status/12')
  await withdraw(row.id, 1)
  assert.equal(await client.deliveryReport.count(), 0)
  const withdrawn = (await clientOrders(guest))[0].items[0]
  assert.equal(withdrawn.report, null)
  assert.equal(withdrawn.link, null)
  assert.equal(await client.outreach.count(), 0)
  assert.equal((await client.campaignItem.findFirstOrThrow()).scheduledFor, null)
  assert.equal((await overview()).orders[0].items[0].permitted, false)
  const cleared = await readOrder(order.id)
  assert.equal(cleared.items[0].permitted, false)
  assert.deepEqual(cleared.items[0].outreach, [])
  assert.doesNotMatch(JSON.stringify(cleared), /private invitation|permission-123/)
  await assert.rejects(
    changeOrder(order.id, item.id, {
      action: 'schedule',
      expectedVersion: cleared.items[0].version,
      scheduledFor: rightsUntil,
    }),
    { code: 'SOURCE_NOT_ALLOWED' },
  )
  assert.doesNotMatch(JSON.stringify(await client.auditEvent.findMany()), /private invitation/)
  await withdraw(other.id, 1)
  assert.equal((await catalog()).length, 0)
  assert.equal((await client.campaignItem.findFirstOrThrow()).generatedDm, null)
  assert.equal(await client.matchRun.count(), 0)
  assert.equal((await client.creator.findFirstOrThrow()).name, null)
})
test('Creator batches validate every version and scope before writing or logging', async () => {
  const entry = (name: string) =>
    register(
      intake.parse({
        source: 'DIRECT',
        name,
        reference: name + '-id',
        rightsUntil,
        approved: true,
        lang: 'en',
        style: '实操教程',
        niche: 'AI_CODING',
        publicPriceUsd: 300,
      }),
    )
  const a = await entry('first')
  const b = await entry('second')
  const targets = [a, b].map((r) => ({ id: r.id, expectedVersion: 1 }))
  const changes = { niche: 'AI_AGENTS', primaryLanguage: 'zh', isActive: true }
  await assert.rejects(batchCreators({ targets: [targets[0], targets[0]], changes }), {
    code: 'INVALID_INPUT',
  })
  await assert.rejects(
    batchCreators({ targets: [targets[0], { id: b.id, expectedVersion: 2 }], changes }),
    { code: 'VERSION_CONFLICT' },
  )
  await assert.rejects(batchCreators({ targets, changes: { publicPriceUsd: 200 } }))
  await client.creator.update({ where: { id: b.id }, data: { rightsUntil: new Date(0) } })
  await assert.rejects(batchCreators({ targets, changes }), { code: 'SOURCE_NOT_ALLOWED' })
  const check = () => client.creator.findMany({ where: { id: { in: [a.id, b.id] } } })
  assert.ok((await check()).every((r) => !r.isActive && r.version === 1))
  await client.creator.update({
    where: { id: b.id },
    data: { rightsUntil: new Date(Date.now() + 86400000) },
  })
  assert.deepEqual(await batchCreators({ targets, changes }), { updated: 2, unchanged: 0 })
  assert.ok(
    (await check()).every(
      (r) =>
        r.isActive &&
        r.version === 2 &&
        r.primaryLanguage === 'zh' &&
        r.publicPriceUsd === 300 &&
        r.niches[0] === 'AI_AGENTS',
    ),
  )
  assert.deepEqual(
    await batchCreators({ targets: targets.map((t) => ({ ...t, expectedVersion: 2 })), changes }),
    { updated: 0, unchanged: 2 },
  )
  assert.equal(await client.auditEvent.count({ where: { action: 'batchUpdate' } }), 2)
})
test('Concurrent reservation cannot spend the same budget twice, ambiguous failure retains upper bound', async () => {
  Object.assign(process.env, { ENABLE_CLAUDE: 'true', CLAUDE_DAILY_CAP_MICROS: '100' })
  let calls = 0
  const task = () =>
    metered('CLAUDE', 70, async () => {
      calls++
      await delay(40)
      return { cost: 50, value: true }
    })
  const results = await Promise.allSettled([task(), task()])
  if (!calls && results[0].status === 'rejected') throw results[0].reason
  assert.equal(calls, 1)
  assert.equal(
    results.filter((r) => r.status === 'rejected' && r.reason.code === 'BUDGET_PAUSED').length,
    1,
  )
  await assert.rejects(
    metered('CLAUDE', 40, async () => {
      throw Error('unknown')
    }),
    /unknown/,
  )
  const row = (await status()).providers.find((p) => p.id === 'CLAUDE')!
  assert.equal(row.spent, 90)
  assert.equal(row.reserved, 0)
})
