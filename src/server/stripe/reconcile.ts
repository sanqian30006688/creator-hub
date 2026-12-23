import { db } from '@/server/db'
import { brand } from '@/domain/brand'
import { connect, liveEnabled } from '@/server/stripe/client'
import { verifyCharge } from '@/server/stripe/moves'

const LOOKBACK_DAYS = 120
const NEW_DAYS = 2

type Issue = { order?: string; object?: string; kind: string }

// Read-only daily check of this site's own records against Stripe. It never
// creates, confirms or cancels money movement. A mismatch freezes the order
// through the existing verifyCharge rule and is listed for the operator.
export async function dailyReconcile(now = new Date()) {
  if (!liveEnabled()) return null
  const day = now.toISOString().slice(0, 10)
  if (await db().auditEvent.findFirst({ where: { entityType: 'stripe-reconcile', entityId: day } }))
    return null
  const c = await connect()
  const since = new Date(+now - LOOKBACK_DAYS * 86400000)
  const rows = await db().stripeCheckout.findMany({
    where: { live: true, platform: c.platform, charge: { not: null }, createdAt: { gte: since } },
    include: { moves: true },
  })
  const issues: Issue[] = []
  for (const row of rows) {
    try {
      await verifyCharge(c, row)
      for (const m of row.moves) {
        if (m.kind !== 'payout' || m.state !== 'success' || !m.reference || m.globalCountry) continue
        const tr = await c.stripe.transfers.retrieve(m.reference)
        const recovered = row.moves
          .filter((r) => r.kind === 'recovery' && r.state === 'success' && r.destination === m.reference)
          .reduce((s, r) => s + r.amount, 0)
        if (
          tr.amount !== m.amount ||
          tr.destination !== m.destination ||
          tr.amount_reversed !== recovered
        ) {
          issues.push({ order: row.campaignId, object: tr.id, kind: 'transfer_mismatch' })
          await db().stripeCheckout.update({ where: { id: row.id }, data: { blocked: true } })
        }
      }
      const after = await db().stripeCheckout.findUnique({
        where: { id: row.id },
        select: { blocked: true },
      })
      if (after?.blocked && !row.blocked) issues.push({ order: row.campaignId, kind: 'frozen' })
    } catch {
      issues.push({ order: row.campaignId, kind: 'read_failed' })
    }
  }
  // Charges of this site that Stripe knows about but this database does not.
  const known = new Set(
    (
      await db().stripeCheckout.findMany({
        where: { live: true, platform: c.platform, charge: { not: null } },
        select: { charge: true },
      })
    ).map((r) => r.charge!),
  )
  let scanned = 0
  try {
    for await (const ch of c.stripe.charges.list({
      created: { gte: Math.floor(+now / 1000) - NEW_DAYS * 86400 },
      limit: 100,
    })) {
      if (++scanned > 2000) break
      const ours = ch.metadata?.business === brand.stripeTag || !!ch.metadata?.hub
      if (ours && ch.paid && !known.has(ch.id)) issues.push({ object: ch.id, kind: 'untracked_charge' })
    }
  } catch {
    issues.push({ kind: 'charges_read_failed' })
  }
  const summary = { checked: rows.length, scanned, issues }
  await db().auditEvent.create({
    data: {
      actor: 'worker',
      entityType: 'stripe-reconcile',
      entityId: day,
      action: issues.length ? 'mismatch' : 'clean',
      details: summary,
    },
  })
  if (issues.length) console.error('STRIPE_RECONCILE_MISMATCH', issues.length)
  return summary
}
