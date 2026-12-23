// All amounts are minor units. Convert cumulative amounts so split instalments
// add up to the same allocation as a single transfer.
export function prorate(amount: number, total: number, share: number) {
  if (
    ![amount, total, share].every(Number.isSafeInteger) ||
    amount < 0 ||
    total <= 0 ||
    share < 0 ||
    share > total
  )
    throw new RangeError('分账金额超限')
  return Number((BigInt(amount) * BigInt(share) + BigInt(Math.floor(total / 2))) / BigInt(total))
}

type Move = {
  kind: string
  state: string
  reference: string | null
  destination: string
  usd: number
  amount: number
}
export function reversal(moves: Move[], recover: number) {
  // Reverse the most recent instalment first. Never use another creator's transfer.
  for (const transfer of moves) {
    if (transfer.kind !== 'payout' || transfer.state !== 'success' || !transfer.reference) continue
    const past = moves.filter(
      (m) => m.kind === 'recovery' && m.destination === transfer.reference && m.state !== 'failed',
    )
    const remaining = transfer.usd - past.reduce((s, m) => s + m.usd, 0)
    if (remaining <= 0) continue
    const usd = Math.min(remaining, recover)
    const amount =
      transfer.amount -
      past.reduce((s, m) => s + m.amount, 0) -
      prorate(transfer.amount, transfer.usd, remaining - usd)
    return { destination: transfer.reference, usd, amount }
  }
  return null
}

// The Stripe account may also take money for another business. That money stays on the
// balance for this long, which covers the 180-day refund window of WeChat Pay.
export const FLOOR_DAYS = 180

type BalanceTxn = {
  amount: number
  currency: string
  source: string | null
  type: string
  created: number
}
// Money another business on the same account collected recently, per currency. Anything
// that is not a known charge of this site counts, so it is protected rather than spent.
export function otherBusinessFloor(txns: BalanceTxn[], ours: ReadonlySet<string>, since: number) {
  const floor: Record<string, number> = {}
  for (const t of txns) {
    if (t.type !== 'charge' && t.type !== 'payment') continue
    if (t.created < since || !(t.amount > 0) || (t.source && ours.has(t.source))) continue
    floor[t.currency] = (floor[t.currency] ?? 0) + t.amount
  }
  return floor
}
export function keepsFloor(balance: number, amount: number, floor: number) {
  return (
    [balance, amount, floor].every(Number.isSafeInteger) &&
    amount > 0 &&
    floor >= 0 &&
    balance - amount >= floor
  )
}

const closed = new Set(['won', 'lost', 'warning_closed', 'prevented'])
// A frozen order may only be released after every dispute on the charge has
// closed without the brand keeping the money.
export function disputeOutcome(disputes: { status: string }[]) {
  if (!disputes.length) return 'none' as const
  if (disputes.some((d) => !closed.has(d.status))) return 'open' as const
  return disputes.some((d) => d.status === 'lost') ? ('lost' as const) : ('released' as const)
}
