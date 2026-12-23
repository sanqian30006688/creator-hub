import { config } from 'dotenv'
import assert from 'node:assert/strict'
import { checkDemo, db } from '../src/server/db'
import { connect } from '../src/server/stripe/client'
import { group } from '../src/server/stripe/checkout'
import { ledger, logQuery } from '../src/server/finance'

config({ path: ['.env.local', '.env'], quiet: true })
checkDemo()
const client = db()
const id = process.argv[2]
async function verify() {
  assert(id && /^[a-z0-9]+$/i.test(id), '请提供本地订单 ID')
  const row = await client.stripeCheckout.findUniqueOrThrow({
    where: { campaignId: id },
    include: { moves: true, campaign: { select: { financeEvents: logQuery, orderNo: true } } },
  })
  const book = ledger(row.campaign.financeEvents)
  assert(
    row.charge && !row.blocked && book?.settled && !row.moves.some((m) => m.state === 'pending'),
    '请先同步收款、完成分账并处理在途或冻结状态',
  )
  const { stripe, platform } = await connect()
  assert(row.platform === platform, '平台不符')
  const ch = await stripe.charges.retrieve(row.charge, { expand: ['balance_transaction'] })
  assert(
    !ch.livemode &&
      ch.paid &&
      !ch.disputed &&
      ch.currency === 'usd' &&
      ch.amount_captured === book.gross &&
      ch.amount_refunded === book.refunded &&
      ch.payment_intent === row.intent,
    '扣款核对失败',
  )
  const b = ch.balance_transaction
  assert(
    b &&
      typeof b !== 'string' &&
      b.currency === 'gbp' &&
      b.amount === row.grossGbp &&
      b.fee === row.feeGbp,
    '入账核对失败',
  )
  const outstanding = new Set(row.moves.filter((m) => m.state === 'success').map((m) => m.id))
  function match(kind: string, ref: string, amount: number, destination: string) {
    const move = row.moves.find((m) => m.reference === ref)
    assert(
      move &&
        move.kind === kind &&
        move.destination === destination &&
        move.amount === amount &&
        outstanding.delete(move.id),
      '发现不匹配的 Stripe 流水',
    )
    assert(
      book?.entries.some(
        (e) =>
          e.id === move.id && e.state === 'success' && e.cents === move.usd && e.confirmation === ref,
      ),
      '本地流水不匹配',
    )
  }
  let transferred = 0,
    refundNet = 0
  for await (const t of stripe.transfers.list({ transfer_group: group(row), limit: 100 })) {
    assert(
      !t.livemode &&
        t.currency === 'gbp' &&
        t.source_transaction === ch.id &&
        typeof t.destination === 'string',
      '分账来源或币种不符',
    )
    match('payout', t.id, t.amount, t.destination)
    let reversed = 0
    if (t.amount_reversed) {
      for await (const rev of stripe.transfers.listReversals(t.id, { limit: 100 })) {
        assert(rev.currency === 'gbp', '冲回币种不符')
        match('recovery', rev.id, rev.amount, t.id)
        reversed += rev.amount
      }
    }
    assert(reversed === t.amount_reversed, '冲回金额不符')
    transferred += t.amount - reversed
  }
  for await (const r of stripe.refunds.list({
    charge: ch.id,
    expand: ['data.balance_transaction'],
    limit: 100,
  })) {
    if (r.status === 'failed' || r.status === 'canceled') continue
    const tx = r.balance_transaction
    assert(
      r.status === 'succeeded' &&
        r.currency === 'usd' &&
        tx &&
        typeof tx !== 'string' &&
        tx.currency === 'gbp',
      '退款未完成或币种异常',
    )
    match('refund', r.id, r.amount, ch.id)
    refundNet += tx.net
  }
  assert(!outstanding.size, 'Stripe 未找到本地成功流水')
  console.log('Stripe 沙盒核对通过', row.campaign.orderNo)
  console.table({
    品牌支付USD: ch.amount / 100,
    品牌退款USD: ch.amount_refunded / 100,
    服务费USD: book.fee / 100,
    入账毛额GBP: b.amount / 100,
    收款手续费GBP: b.fee / 100,
    达人净分账GBP: transferred / 100,
    退款净扣款GBP: -refundNet / 100,
    扣除收款手续费后留存GBP: (b.net + refundNet - transferred) / 100,
  })
}
try {
  await verify()
} catch (e) {
  console.error(
    e instanceof assert.AssertionError ? e.message : '核对未完成，请检查本地配置、订单 ID 和沙盒连接',
  )
  process.exitCode = 1
} finally {
  await client.$disconnect()
}
