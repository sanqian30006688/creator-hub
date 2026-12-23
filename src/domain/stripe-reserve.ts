import type { Book } from './finance'
import { prorate } from './stripe'

type Charge = {
  grossUsd: number
  settledMinor: number | null
  grossGbp: number | null
  settlementCurrency: string
  blocked: boolean
}

// These are order liabilities, not a Stripe balance or a withdrawal limit.
// A pending entry is already part of the outstanding amount. Subtract it
// only once the provider confirms success. Keep the full service fee back
// while delivery, a recovery, a refund or a dispute is outstanding.
export function orderReserve(book: Book | null, charge: Charge, paused: boolean) {
  const gross = charge.settledMinor ?? charge.grossGbp
  if (
    !book ||
    book.channel !== 'stripe' ||
    book.gross !== charge.grossUsd ||
    !book.gross ||
    !gross ||
    gross < 0 ||
    !['gbp', 'eur', 'usd', 'hkd'].includes(charge.settlementCurrency)
  )
    return null
  const review = !!(
    paused ||
    charge.blocked ||
    book.hold ||
    book.overdue ||
    book.lines.some((l) => l.frozen)
  )
  const settled = book.settled && !review
  const heldService = settled ? 0 : Math.max(book.fee, 0)
  let creators = 0,
    refunds = 0,
    due = 0,
    inFlight = 0,
    creatorMinor = 0
  for (const l of book.lines) {
    creators += Math.max(0, l.earned - l.paid)
    refunds += Math.max(0, l.refund + l.refunding)
    if (!review) due += l.due
    inFlight += l.reserved + l.refunding
    // Match the cumulative per-item rounding of the actual Connect transfers.
    creatorMinor += Math.max(
      0,
      prorate(gross, book.gross, l.earned) - prorate(gross, book.gross, l.paid),
    )
  }
  const tax = book.retainedTax
  const reserveUsd = creators + refunds + tax + heldService
  const other = refunds + tax + heldService
  // Round other obligations up by at most one minor unit. A refund uses
  // the original charge currency and is subject to the actual reversal FX.
  const otherMinor = Number(
    (BigInt(gross) * BigInt(other) + BigInt(book.gross) - 1n) / BigInt(book.gross),
  )
  return {
    creators,
    refunds,
    tax,
    heldService,
    due,
    inFlight,
    reserveUsd,
    settled,
    review,
    settledService: settled ? Math.max(book.fee, 0) : 0,
    currency: charge.settlementCurrency,
    estimate: creatorMinor + otherMinor,
  }
}

export type OrderReserve = ReturnType<typeof orderReserve>

export function reserveTotals(orders: OrderReserve[]) {
  const result = {
    orders: orders.length,
    unknown: 0,
    review: 0,
    creators: 0,
    refunds: 0,
    tax: 0,
    heldService: 0,
    settledService: 0,
    due: 0,
    inFlight: 0,
    reserveUsd: 0,
    byCurrency: {} as Record<string, number>,
  }
  for (const r of orders) {
    if (!r) {
      result.unknown++
      continue
    }
    if (r.review) result.review++
    for (const key of [
      'creators',
      'refunds',
      'tax',
      'heldService',
      'settledService',
      'due',
      'inFlight',
      'reserveUsd',
    ] as const)
      result[key] += r[key]
    if (r.estimate) result.byCurrency[r.currency] = (result.byCurrency[r.currency] ?? 0) + r.estimate
  }
  return result
}
