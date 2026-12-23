export const channels = { stripe: 'Stripe', wise: 'Wise', usdt: 'USDT', alipay: '支付宝' } as const
export type Channel = keyof typeof channels
export const currencies = {
  stripe: ['USD'],
  wise: ['USD', 'EUR', 'GBP', 'CNY'],
  usdt: ['USDT'],
  alipay: ['CNY'],
} as const
export const directions = {
  fund: '品牌收款',
  payout: '达人付款',
  refund: '品牌退款',
  recovery: '追回超付',
} as const
export type Direction = keyof typeof directions
export const canInvoice = (channel: Channel) => ['stripe', 'wise', 'usdt'].includes(channel)
export const stages = ['待验收', '已定稿', '发布满 24 小时', '留存满 7 天'] as const
export const rates = [0, 30, 80, 100] as const
export const kinds = {
  fund: '核款锁价',
  accept: '节点验收',
  open: '纠纷立案',
  respond: '对方举证',
  propose: '处理建议',
  appeal: '申请复核',
  decide: '确认裁定',
  send: '登记流水',
  check: '核对流水',
  invoice: '生成 Invoice 样张',
  hold: '整单止付',
  release: '解除止付',
} as const
export const parties = { brand: '品牌', creator: '达人' }
export const reasons = {
  missing: '未交付或删帖',
  content: '内容或排期不符',
  cancel: '撤单或改稿',
  performance: '效果争议',
  other: '其他',
}
export type Transfer = {
  channel: Channel
  reference: string
  currency: string
  // Full face amount. Old entries can include a historical recipient fee.
  native: string
  network?: 'TRC20' | 'ERC20'
  fee: number
  bearer: 'platform' | 'creator'
  feeConsent?: string
  proof: string
}
export type Allocation = { itemId: string; gross: number; price: number; taxCents?: number }
export type Billing = {
  seller: string
  sellerRegistration?: string
  proposedCollector?: string
  sellerAddress: string
  sellerEmail: string
  buyer: string
  buyerAddress: string
  buyerTaxId?: string
  buyerRegion?: 'US' | 'outside_US' | 'unknown'
  service: string
  serviceZh?: string
  serviceDate: string
  taxBps: number | null
}
export type Payment = Transfer & { itemId: string; direction: Exclude<Direction, 'fund'>; cents: number }
export type Award = { rate: number; reason: string }
export type Action =
  | { kind: 'fund'; transfer: Transfer; lines: Allocation[]; agreement: string }
  | { kind: 'accept'; itemId: string; stage: number; proof: string; publishedAt?: string }
  | {
      kind: 'open'
      itemId: string
      party: keyof typeof parties
      category: keyof typeof reasons
      proof: string
    }
  | { kind: 'respond' | 'appeal' | 'decide'; itemId: string; proof: string }
  | ({ kind: 'propose'; itemId: string } & Award)
  | ({ kind: 'send' } & Payment)
  | { kind: 'check'; entry: string; success: boolean; proof: string }
  | { kind: 'invoice'; number: string; billing: Billing; source?: 'brand' }
  | { kind: 'hold' | 'release'; proof: string }
export type RecordRow = { id: string; at: string; action: Action }
export type Entry = (Payment | (Transfer & { direction: 'fund'; itemId: null; cents: number })) & {
  id: string
  at: string
  state: 'pending' | 'failed' | 'success'
  checkedAt?: string
  confirmation?: string
}
type Case = {
  party: keyof typeof parties
  category: keyof typeof reasons
  claim: string
  response?: string
  proposal?: Award
  appealed: boolean
  decided: boolean
}
export type Line = Allocation & {
  stage: number
  dispute: Case | null
  paid: number
  refunded: number
  reserved: number
  recovering: number
  refunding: number
}
export function splitGross(
  gross: number,
  items: { id: string; agreedPriceUsd: number | null }[],
): Allocation[] {
  const total = items.reduce((s, i) => s + BigInt(i.agreedPriceUsd ?? 0), 0n)
  if (!total) return []
  const shares = items
    .map((i) => {
      const n = BigInt(gross) * BigInt(i.agreedPriceUsd ?? 0)
      return {
        itemId: i.id,
        price: (i.agreedPriceUsd ?? 0) * 100,
        gross: Number(n / total),
        remainder: n % total,
      }
    })
    .sort((a, b) => Number(b.remainder - a.remainder) || a.itemId.localeCompare(b.itemId))
  const spare = gross - shares.reduce((s, i) => s + i.gross, 0)
  return shares.map(({ itemId, price, gross }, i) => ({
    itemId,
    price,
    gross: gross + Number(i < spare),
  }))
}
export function calculateLine(line: Line) {
  const { dispute: d, price, gross } = line
  const frozen = !!d && !d.decided
  const rate = d?.decided ? d.proposal!.rate : 100
  const earned = Math.round((price * rate) / 100)
  const retained = Math.round((gross * rate) / 100)
  const retainedTax = Math.round(((line.taxCents ?? 0) * rate) / 100)
  const unlocked = d?.decided
    ? earned
    : line.stage >= 2
      ? Math.round((price * rates[line.stage]) / 100)
      : 0
  const due = Math.max(0, unlocked - line.paid - line.reserved)
  const refund = gross - retained - line.refunded - line.refunding
  const recover = Math.max(0, line.paid - earned - line.recovering)
  const finished = !!d?.decided || line.stage === 3
  return {
    ...line,
    frozen,
    rate,
    earned,
    retained,
    due,
    refund,
    recover,
    retainedTax,
    fee: retained - earned - retainedTax,
    settled:
      finished && !due && !refund && !recover && !line.reserved && !line.refunding && !line.recovering,
  }
}
export function totals(entries: Entry[]) {
  return (Object.keys(channels) as Channel[]).map((channel) => {
    const row = {
      channel,
      fund: 0,
      payout: 0,
      refund: 0,
      recovery: 0,
      platformFee: 0,
      creatorFee: 0,
      pending: 0,
      failed: 0,
    }
    for (const e of entries.filter((e) => e.channel === channel)) {
      if (e.state !== 'success') {
        row[e.state]++
        continue
      }
      row[e.direction] += e.cents
      if (e.bearer === 'creator') row.creatorFee += e.fee
      else row.platformFee += e.fee
    }
    return { ...row, net: row.fund - row.payout - row.refund + row.recovery - row.platformFee }
  })
}
// Native currency values are decimal strings. Keep conversions exact until the final minor unit.
export function nativeShare(native: string, currency: string, cents: number, total: number, prior = 0) {
  const digits = currency === 'USDT' ? 6 : 2
  const [whole, frac = ''] = native.split('.')
  const units = BigInt(whole + frac.padEnd(digits, '0'))
  const prorate = (n: number) => (units * BigInt(n) + BigInt(Math.floor(total / 2))) / BigInt(total)
  const value = prorate(prior + cents) - prorate(prior)
  const str = value.toString().padStart(digits + 1, '0')
  return str.slice(0, -digits) + '.' + str.slice(-digits)
}
export function project(history: RecordRow[]) {
  const first = history[0]
  if (first?.action.kind !== 'fund') return null
  const { lines, transfer, agreement } = first.action
  const gross = lines.reduce((s, i) => s + i.gross, 0)
  const byId = new Map<string, Line>(
    lines.map((l) => [
      l.itemId,
      { ...l, stage: 0, dispute: null, paid: 0, refunded: 0, reserved: 0, recovering: 0, refunding: 0 },
    ]),
  )
  const entries: Entry[] = [
    {
      ...transfer,
      direction: 'fund',
      at: first.at,
      id: first.id,
      itemId: null,
      cents: gross,
      state: 'success',
    },
  ]
  let hold: string | null = null
  let invoice: { number: string; billing: Billing; date: string } | null = null
  for (const { id, at, action: a } of history.slice(1)) {
    if ('itemId' in a) {
      const line = byId.get(a.itemId)!
      switch (a.kind) {
        case 'accept':
          line.stage = a.stage
          break
        case 'open':
          line.dispute = {
            party: a.party,
            category: a.category,
            claim: a.proof,
            appealed: false,
            decided: false,
          }
          break
        case 'respond':
          line.dispute!.response = a.proof
          break
        case 'propose':
          line.dispute!.proposal = { rate: a.rate, reason: a.reason }
          break
        case 'appeal':
          line.dispute!.appealed = true
          delete line.dispute!.proposal
          break
        case 'decide':
          line.dispute!.decided = true
          break
        case 'send':
          entries.push({ ...a, at, id, state: 'pending' })
          break
      }
    } else if (a.kind === 'check') {
      const e = entries.find((e) => e.id === a.entry)!
      e.state = a.success ? 'success' : 'failed'
      e.confirmation = a.proof
      e.checkedAt = at
    } else if (a.kind === 'hold') hold = a.proof
    else if (a.kind === 'release') hold = null
    else if (a.kind === 'invoice')
      invoice = { billing: a.billing, number: a.number, date: at.slice(0, 10) }
  }
  for (const e of entries) {
    if (e.state === 'failed' || e.direction === 'fund') continue
    const l = byId.get(e.itemId)!
    const pending = e.state === 'pending'
    if (e.direction === 'payout') l[pending ? 'reserved' : 'paid'] += e.cents
    if (e.direction === 'refund') l[pending ? 'refunding' : 'refunded'] += e.cents
    if (e.direction === 'recovery') {
      if (pending) l.recovering += e.cents
      else l.paid -= e.cents
    }
  }
  const balances = Array.from(byId.values(), calculateLine)
  const summary = totals(entries)
  const platformFees = summary.reduce((s, r) => s + r.platformFee, 0)
  const refunded = summary.reduce((s, r) => s + r.refund, 0)
  const fee = balances.reduce((s, l) => s + l.fee, 0)
  const overdue = balances.reduce((s, l) => s + l.recover + l.recovering, 0)
  return {
    history,
    lines: balances,
    hold,
    invoice,
    entries,
    summary,
    platformFees,
    retainedTax: balances.reduce((n, l) => n + l.retainedTax, 0),
    refunded,
    fee,
    overdue,
    agreement,
    channel: transfer.channel,
    gross,
    settled: !hold && balances.every((l) => l.settled),
  }
}
export type Book = NonNullable<ReturnType<typeof project>>

export function forecastProfit(book: Book, costs: { operatingCents: number; processingCents: number }) {
  return book.fee - book.platformFees - book.overdue - (costs.operatingCents - costs.processingCents)
}

export function documents(book: Book) {
  if (!book.invoice || !canInvoice(book.channel)) return []
  const { billing, date, number } = book.invoice
  const tax = (cents: number) =>
    billing.taxBps === null ? null : Math.round((cents * billing.taxBps) / (10000 + billing.taxBps))
  const docs = [
    { number, date, amount: book.gross, tax: tax(book.gross), original: null as string | null },
  ]
  let balance = book.gross
  // Compute credit tax by differences. Multiple credits must exactly reverse the original.
  for (const row of book.history) {
    const a = row.action
    if (a.kind !== 'check' || !a.success) continue
    const e = book.entries.find((e) => e.id === a.entry)
    if (e?.direction !== 'refund') continue
    const remaining = balance - e.cents
    docs.push({
      number: `CN-${number}-${docs.length}`,
      date: row.at.slice(0, 10) > date ? row.at.slice(0, 10) : date,
      amount: e.cents,
      tax: billing.taxBps === null ? null : tax(balance)! - tax(remaining)!,
      original: number,
    })
    balance = remaining
  }
  return docs
}
