import { config } from 'dotenv'
config({ path: ['.env.local', '.env'], quiet: true })
import { randomUUID } from 'node:crypto'
import { pricePolicy } from '../src/domain/metrics'
import { checkDemo, db } from '../src/server/db'
import { changeOrder } from '../src/server/orders'
import { sandboxEnabled } from '../src/server/stripe/client'
checkDemo()
if (!sandboxEnabled()) throw Error('仅在本地 Stripe 沙盒模式创建演示订单')
const client = db()
try {
  const creators = await client.creator.findMany({
    where: { source: 'DEMO', publicId: { in: ['C01', 'C02'] } },
    orderBy: { publicId: 'asc' },
  })
  if (creators.length !== 2) throw Error('请先执行 db:prepare')
  const seed = randomUUID()
  const order = await client.campaignOrder.create({
    data: {
      idempotencyKey: seed,
      requestHash: seed,
      orderNo: 'XS-' + seed.replaceAll('-', '').slice(0, 12).toUpperCase(),
      brandName: '示例品牌 · Stripe 沙盒',
      productSummary: 'Stripe Connect checkout and settlement test',
      contactEmail: 'brand@example.com',
      targetBudgetUsd: 1000,
      items: {
        create: creators.map((c) => ({
          creatorId: c.id,
          selectionSnapshot: {
            publicId: c.publicId,
            creatorVersion: c.version,
            priceSource: 'UNKNOWN',
            minUsd: null,
            maxUsd: null,
            policyVersion: pricePolicy,
          },
        })),
      },
    },
  })
  let current = await changeOrder(order.id, undefined, { expectedVersion: 1, action: 'claim' })
  for (const item of current.items) {
    await changeOrder(order.id, item.id, { action: 'contact', expectedVersion: 1 })
    current = await changeOrder(order.id, item.id, {
      action: 'confirm',
      expectedVersion: 2,
      amount: 400,
      form: 'POST',
    })
  }
  await changeOrder(order.id, undefined, {
    action: 'quote',
    amount: 1000,
    expectedVersion: current.version,
  })
  console.log(process.env.APP_ORIGIN + '/admin/campaigns/' + order.id)
} finally {
  await client.$disconnect()
}
