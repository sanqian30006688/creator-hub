import type { OrderState, Step } from './orders'
import type { ContactChannel, OutreachKind } from '@/generated/prisma/enums'

export const channels = {
  X_DM: 'X 私信',
  EMAIL: '邮件',
  TELEGRAM: 'Telegram',
  OTHER: '其他渠道',
} satisfies Record<ContactChannel, string>
export const outcomes = {
  SENT: '已发出邀约',
  FOLLOW_UP: '已跟进，待回复',
  INTERESTED: '有合作意向',
  NEGOTIATING: '沟通报价中',
  DECLINED: '已婉拒',
} satisfies Record<OutreachKind, string>

export type OpsItem = {
  id: string
  publicId: string
  deliveryStatus: Step
  dispute?: 'open' | 'settled'
  permitted: boolean
  scheduledFor: string | null
  latest: {
    kind: OutreachKind
    channel: ContactChannel
    date: string
    followUpDate: string | null
  } | null
}
export type OpsOrder = {
  storePending?: boolean
  id: string
  orderNo: string
  brandName: string
  status: OrderState
  paused: boolean
  createdAt: string
  targetBudgetUsd: number
  quotedTotalUsd: number | null
  paidAmountUsd: number | null
  launchDate: string | null
  items: OpsItem[]
  firstQuoteMinutes: number | null
  refundedCents?: number
  settlement: { feeCents: number; profitCents: number } | null
}

export const milestones = ['SELECTED', 'CONTACTED', 'CONFIRMED', 'PUBLISHED', 'VERIFIED'] as const
export function progress(items: { deliveryStatus: Step }[]) {
  const active = items.filter((i) => i.deliveryStatus !== 'DROPPED')
  const count = (step: (typeof milestones)[number]) => {
    const reached = new Set<Step>(milestones.slice(milestones.indexOf(step)))
    return active.filter((i) => reached.has(i.deliveryStatus)).length
  }
  return {
    total: active.length,
    contacted: count('CONTACTED'),
    confirmed: count('CONFIRMED'),
    published: count('PUBLISHED'),
    verified: count('VERIFIED'),
  }
}

export const tasks = {
  CLAIM: '待接单',
  CONTACT: '待邀约',
  FOLLOW_UP: '待跟进',
  DECLINED: '处理婉拒',
  QUOTE: '待报价',
  PAYMENT: '待核款',
  PUBLISH: '待发布',
  VERIFY: '待核验',
  FINISH: '待结单',
  PAUSED: '履约暂停',
  CONSENT: '授权失效',
}
export type Task = {
  kind: keyof typeof tasks
  order: OpsOrder
  item?: OpsItem
  due: string | null
}
export function agenda(orders: OpsOrder[]) {
  const rows: Task[] = []
  for (const order of orders) {
    if (order.status === 'CANCELLED' || order.status === 'COMPLETED') continue
    const add = (kind: Task['kind'], item?: OpsItem, due: string | null = null) => {
      rows.push({ kind, order, item, due })
    }
    if (order.paused) {
      add('PAUSED')
      continue
    }
    const active = order.items.filter((i) => i.deliveryStatus !== 'DROPPED')
    const blocked = active.filter((i) => !i.permitted)
    if (blocked.length) {
      blocked.forEach((i) => add('CONSENT', i))
      continue
    }
    if (order.status === 'PENDING') {
      add('CLAIM', undefined, order.launchDate)
      continue
    }
    if (order.status === 'QUOTING') {
      for (const i of active) {
        if (i.deliveryStatus === 'SELECTED') add('CONTACT', i, order.launchDate)
        if (i.deliveryStatus === 'CONTACTED') {
          if (i.latest?.kind === 'DECLINED') add('DECLINED', i)
          else add('FOLLOW_UP', i, i.latest?.followUpDate ?? null)
        }
      }
      if (!order.quotedTotalUsd) add('QUOTE', undefined, order.launchDate)
      else if (active.length && active.every((i) => i.deliveryStatus === 'CONFIRMED')) {
        const dates = active
          .map((i) => i.scheduledFor ?? order.launchDate)
          .filter((d): d is string => !!d)
        add('PAYMENT', undefined, dates.sort()[0] ?? null)
      }
      continue
    }
    for (const i of active) {
      if (i.dispute) continue
      if (i.deliveryStatus === 'CONFIRMED') add('PUBLISH', i, i.scheduledFor ?? order.launchDate)
      if (i.deliveryStatus === 'PUBLISHED') add('VERIFY', i)
    }
    if (
      active.length &&
      active.every((i) => (i.dispute ? i.dispute === 'settled' : i.deliveryStatus === 'VERIFIED'))
    )
      add('FINISH')
  }
  return rows.sort(
    (a, b) =>
      (a.due ?? 'z').localeCompare(b.due ?? 'z') || a.order.createdAt.localeCompare(b.order.createdAt),
  )
}

// Each order is counted once, using its creation day in UTC and current state.
export function metrics(all: OpsOrder[], today: string, days: 7 | 30 | 0) {
  const first = days
    ? new Date(Date.parse(today) - (days - 1) * 86400000).toISOString().slice(0, 10)
    : ''
  const orders = all.filter(
    (o) => o.createdAt.slice(0, 10) >= first && o.createdAt.slice(0, 10) <= today,
  )
  const valid = orders.filter((o) => o.status !== 'CANCELLED')
  const paid = valid.filter((o) => o.paidAmountUsd !== null)
  const refunded = orders.filter((o) => o.status === 'CANCELLED' && o.paidAmountUsd !== null)
  const priced = paid.filter((o) => o.settlement !== null)
  const timings = orders
    .flatMap((o) => (o.firstQuoteMinutes === null ? [] : [o.firstQuoteMinutes]))
    .sort((a, b) => a - b)
  const n = timings.length
  const sumPaid = (rows: OpsOrder[]) => rows.reduce((n, o) => n + (o.paidAmountUsd ?? 0), 0)
  const partial = paid.filter((o) => o.refundedCents)
  const gross = sumPaid(priced) - priced.reduce((n, o) => n + (o.refundedCents ?? 0), 0) / 100
  const feeCents = priced.reduce((n, o) => n + o.settlement!.feeCents, 0)
  return {
    total: orders.length,
    cancelled: orders.length - valid.length,
    paused: valid.filter((o) => o.paused).length,
    completed: valid.filter((o) => o.status === 'COMPLETED').length,
    quoted: valid.filter((o) => o.quotedTotalUsd !== null).length,
    budgetUsd: valid.reduce((n, o) => n + o.targetBudgetUsd, 0),
    paidCount: paid.length,
    paidUsd: sumPaid(paid) - partial.reduce((n, o) => n + o.refundedCents!, 0) / 100,
    refundedCount: refunded.length + partial.length,
    refundedUsd: sumPaid(refunded) + partial.reduce((n, o) => n + o.refundedCents!, 0) / 100,
    samples: priced.length,
    feeCents: priced.length ? feeCents : null,
    profitCents: priced.length ? priced.reduce((n, o) => n + o.settlement!.profitCents, 0) : null,
    shareBps: gross ? Math.round((feeCents * 100) / gross) : null,
    quoteSamples: n,
    medianMinutes: n
      ? Math.round((timings[Math.floor((n - 1) / 2)] + timings[Math.floor(n / 2)]) / 2)
      : null,
    progress: progress(valid.flatMap((o) => o.items)),
  }
}
