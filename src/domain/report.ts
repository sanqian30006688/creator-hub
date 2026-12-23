import type { managedSplit } from './pricing'
import type { OrderState, Step } from './orders'

export const interactions = { likes: '点赞', replies: '回复', reposts: '转发', bookmarks: '收藏' }
export type Interaction = keyof typeof interactions
export type Performance = { measuredOn: string; impressions: number } & Record<
  Interaction,
  number | null
>
export type Delivery = {
  publicId: string
  deliveryStatus: Step
  scheduledFor: string | null
  format: string | null
  link: string | null
  report: Performance | null
}
export type ClientOrder = {
  stripe?: {
    version: number
    id: string | null
    tax: number | null
    breakdown: ReturnType<typeof managedSplit>
    ready: boolean
    paid: boolean
    blocked: boolean
  }
  orderNo: string
  brandName: string
  createdOn: string
  launchDate: string | null
  targetBudgetUsd: number
  quotedTotalUsd: number | null
  paidAmountUsd: number | null
  billing?: {
    refunded: number
    pending: number
    disputes: number
    invoiceEligible: boolean
    stopped: boolean
  }
  paused: boolean
  status: OrderState
  items: Delivery[]
}

export function summarize(order: ClientOrder) {
  const active = order.items.filter((i) => i.deliveryStatus !== 'DROPPED')
  const verified = active.filter((i) => i.deliveryStatus === 'VERIFIED')
  const reports = verified.flatMap((i) => (i.report ? [i.report] : []))
  const impressions = reports.length ? reports.reduce((sum, r) => sum + r.impressions, 0) : null
  const complete = reports.filter(
    (r) => r.likes !== null && r.replies !== null && r.reposts !== null && r.bookmarks !== null,
  )
  const views = complete.reduce((sum, r) => sum + r.impressions, 0)
  const actions = complete.length
    ? complete.reduce((sum, r) => sum + r.likes! + r.replies! + r.reposts! + r.bookmarks!, 0)
    : null
  const cpm =
    impressions &&
    order.paidAmountUsd !== null &&
    order.status !== 'CANCELLED' &&
    !order.paused &&
    !order.billing?.disputes &&
    !order.billing?.pending &&
    !order.billing?.stopped &&
    order.paidAmountUsd * 100 > (order.billing?.refunded ?? 0) &&
    reports.length === active.length
      ? ((order.paidAmountUsd - (order.billing?.refunded ?? 0) / 100) * 1000) / impressions
      : null
  return {
    total: active.length,
    verified: verified.length,
    published: active.filter((i) => i.deliveryStatus === 'PUBLISHED').length + verified.length,
    coverage: reports.length,
    impressions,
    actions,
    interactionCoverage: complete.length,
    engagement: actions !== null && views > 0 ? actions / views : null,
    cpm,
  }
}
