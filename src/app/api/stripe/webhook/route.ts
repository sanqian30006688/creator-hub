import type Stripe from 'stripe'
import { db } from '@/server/db'
import { provider, liveEnabled, sandboxEnabled, connect } from '@/server/stripe/client'
import { syncPayment } from '@/server/stripe/checkout'
import { reconcileMove, recordDispute, verifyCharge } from '@/server/stripe/moves'
import { brand } from '@/domain/brand'
export const runtime = 'nodejs'

const disputeEvents = new Set([
  'charge.dispute.created',
  'charge.dispute.updated',
  'charge.dispute.closed',
  'charge.dispute.funds_withdrawn',
  'charge.dispute.funds_reinstated',
])

async function handle(event: Stripe.Event) {
  if (await db().stripeReceipt.findUnique({ where: { id: event.id } })) return
  // The account may be shared. Objects tagged for another business are not ours.
  const tag = (event.data.object as { metadata?: Record<string, string> | null }).metadata?.business
  if (tag && tag !== brand.stripeTag) return
  if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.expired') {
    const session = event.data.object
    let row = await db().stripeCheckout.findUnique({ where: { session: session.id } })
    // Recover a successful Checkout create if the HTTP response never reached the server.
    if (
      !row &&
      event.livemode &&
      session.metadata?.hub &&
      session.client_reference_id === session.metadata.hub
    ) {
      const pending = await db().stripeCheckout.findUnique({ where: { id: session.metadata.hub } })
      if (
        pending?.live &&
        pending.startedAt &&
        !pending.session &&
        pending.platform === process.env.STRIPE_LIVE_ACCOUNT &&
        session.amount_total === pending.grossUsd &&
        session.currency === 'usd' &&
        session.id.startsWith('cs_live_')
      ) {
        row = await db().stripeCheckout.update({
          where: { id: pending.id, AND: [{ session: null }] },
          data: { session: session.id },
        })
      }
    }
    if (!row || row.live !== event.livemode) return
    await syncPayment(await connect(), row)
  } else if (disputeEvents.has(event.type)) {
    const d = event.data.object as Stripe.Dispute
    const charge = typeof d.charge === 'string' ? d.charge : d.charge?.id
    if (!charge) return
    const row = await db().stripeCheckout.findUnique({ where: { charge } })
    if (!row || row.live !== event.livemode) return
    await recordDispute(await connect(), row, d)
  } else if (
    event.type === 'charge.refunded' ||
    event.type === 'refund.updated' ||
    event.type === 'refund.created' ||
    event.type === 'refund.failed' ||
    event.type === 'transfer.created' ||
    event.type === 'transfer.reversed'
  ) {
    const obj = event.data.object
    const charge =
      obj.object === 'charge' ? obj.id : obj.object === 'transfer' ? obj.source_transaction : obj.charge
    if (typeof charge !== 'string') return
    const row = await db().stripeCheckout.findUnique({ where: { charge } })
    if (!row || row.live !== event.livemode) return
    const c = await connect()
    if (obj.object === 'transfer' || obj.object === 'refund')
      await reconcileMove(c, row, obj.id, obj.object)
    else await verifyCharge(c, row)
  } else return
  await db().stripeReceipt.createMany({
    data: [{ id: event.id, type: event.type }],
    skipDuplicates: true,
  })
}

export async function POST(req: Request) {
  const live = liveEnabled()
  const secret = live
    ? process.env.STRIPE_LIVE_WEBHOOK_SECRET
    : process.env.STRIPE_SANDBOX_WEBHOOK_SECRET
  if ((!live && !sandboxEnabled()) || !secret?.startsWith('whsec_'))
    return new Response(null, { status: 404 })
  const sig = req.headers.get('stripe-signature')
  if (!sig || !req.body) return new Response(null, { status: 400 })
  let event: Stripe.Event
  try {
    const reader = req.body.getReader(),
      chunks: Uint8Array[] = []
    let size = 0
    while (true) {
      const part = await reader.read()
      if (part.done) break
      size += part.value.length
      if (size >= 64000) {
        await reader.cancel()
        return new Response(null, { status: 413 })
      }
      chunks.push(part.value)
    }
    event = provider().stripe.webhooks.constructEvent(Buffer.concat(chunks), sig, secret, 300)
    if (event.livemode !== live || event.account || !event.id.startsWith('evt_'))
      return new Response(null, { status: 400 })
  } catch {
    return new Response(null, { status: 400 })
  }
  try {
    await handle(event)
    return new Response(null, { status: 200 })
  } catch {
    return new Response(null, { status: 503 })
  }
}
