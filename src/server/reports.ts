import { managedSplit } from '@/domain/pricing'
import { ledger, logQuery } from './finance'
import { z } from 'zod'
import { acceptingPayments } from './stripe/client'
import { storeAlias } from '@/domain/deals'
import { mode, scope } from './config'
import { db } from './db'
import { digest, guard } from './http'
import type { ClientOrder, Performance } from '@/domain/report'

const count = z.number().int().min(0).max(1_000_000_000_000)
export const reportInput = z.strictObject({
  measuredOn: z.iso
    .date()
    .refine((v) => v <= new Date().toISOString().slice(0, 10), '统计日不能晚于今天（UTC）'),
  impressions: count,
  likes: count.nullable(),
  replies: count.nullable(),
  reposts: count.nullable(),
  bookmarks: count.nullable(),
  approved: z.literal(true),
  shareLink: z.boolean(),
})
const metricFields = {
  measuredOn: true,
  impressions: true,
  likes: true,
  replies: true,
  reposts: true,
  bookmarks: true,
} as const
type Recorded = {
  measuredOn: Date
  impressions: bigint
  likes: bigint | null
  replies: bigint | null
  reposts: bigint | null
  bookmarks: bigint | null
}
const day = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null
const number = (value: bigint | null) => (value === null ? null : Number(value))
export function performance(r: Recorded): Performance {
  return {
    measuredOn: day(r.measuredOn)!,
    impressions: Number(r.impressions),
    likes: number(r.likes),
    replies: number(r.replies),
    reposts: number(r.reposts),
    bookmarks: number(r.bookmarks),
  }
}

// Query and return only the fields needed for the advertiser view. Never reuse an admin response.
export async function clientOrders(
  cookie: string | null,
  memberId: string | null = null,
): Promise<ClientOrder[]> {
  guard(mode() !== 'x_review', '核验环境不开放投放', 'SOURCE_NOT_ALLOWED', 403)
  if (!cookie) return []
  const rows = await db().campaignOrder.findMany({
    where: {
      memberId,
      access: { grants: { some: { sessionHash: digest(cookie), expiresAt: { gt: new Date() } } } },
    },
    orderBy: { createdAt: 'desc' },
    select: {
      orderNo: true,
      request: { select: { storeId: true, format: true } },
      stripeLive: true,
      version: true,
      stripeCheckout: {
        select: { id: true, live: true, grossUsd: true, taxUsd: true, blocked: true, charge: true },
      },
      brandName: true,
      createdAt: true,
      status: true,
      holdReason: true,
      targetBudgetUsd: true,
      quotedTotalUsd: true,
      paidAmountUsd: true,
      financeEvents: logQuery,
      launchDate: true,
      items: {
        orderBy: { id: 'asc' },
        select: {
          creator: { select: { publicId: true, source: true, rights: true, rightsUntil: true } },
          collaborationForm: true,
          agreedPriceUsd: true,
          deliveryStatus: true,
          scheduledFor: true,
          publishedTweetUrl: true,
          reports: {
            orderBy: { itemVersion: 'desc' },
            take: 1,
            select: { ...metricFields, shareLink: true },
          },
        },
      },
    },
  })
  return rows.map((o) => {
    const book = ledger(o.financeEvents)
    const row = o.stripeCheckout
    const breakdown =
      row?.live && o.quotedTotalUsd && o.quotedTotalUsd * 100 === row.grossUsd
        ? managedSplit(row.grossUsd, row.taxUsd, o.items)
        : null
    return {
      ...(o.stripeLive
        ? {
            stripe: {
              version: o.version,
              id: row?.id ?? null,
              tax: row?.taxUsd ?? null,
              breakdown,
              ready:
                !!breakdown &&
                !!row?.live &&
                !row.blocked &&
                !o.holdReason &&
                !row.charge &&
                o.status === 'QUOTING' &&
                acceptingPayments(),
              paid: !!row?.charge,
              blocked: !!row?.blocked,
            },
          }
        : {}),
      ...(book
        ? {
            billing: {
              refunded: book.refunded,
              pending: book.lines.reduce((s, l) => s + l.refund + l.refunding, 0),
              disputes: book.lines.filter((l) => l.frozen).length,
              invoiceEligible: !o.stripeLive && book.channel === 'stripe',
              stopped: !!book.hold,
            },
          }
        : {}),
      orderNo: o.orderNo,
      brandName: o.brandName,
      createdOn: day(o.createdAt)!,
      launchDate: day(o.launchDate),
      status: o.status,
      paused: !!o.holdReason,
      targetBudgetUsd: o.targetBudgetUsd,
      quotedTotalUsd: o.quotedTotalUsd,
      paidAmountUsd: o.paidAmountUsd,
      items:
        o.request && !o.items.length
          ? [
              {
                publicId: storeAlias(o.request.storeId),
                deliveryStatus: 'SELECTED' as const,
                scheduledFor: null,
                format: o.request.format,
                report: null,
                link: null,
              },
            ]
          : o.items.map((i) => {
              const active =
                mode() === 'demo' || (scope(i.creator, 'commercial') && scope(i.creator, 'display'))
              const published =
                active &&
                !o.holdReason &&
                (o.status === 'LIVE' || o.status === 'COMPLETED') &&
                i.deliveryStatus === 'VERIFIED'
              const latest = published ? i.reports[0] : null
              const link =
                latest?.shareLink && i.publishedTweetUrl && postLink.test(i.publishedTweetUrl)
                  ? i.publishedTweetUrl
                  : null
              return {
                publicId: o.request ? storeAlias(o.request.storeId) : i.creator.publicId,
                deliveryStatus: i.deliveryStatus,
                scheduledFor: active && i.deliveryStatus !== 'DROPPED' ? day(i.scheduledFor) : null,
                format: ['CONFIRMED', 'PUBLISHED', 'VERIFIED'].includes(i.deliveryStatus)
                  ? i.collaborationForm
                  : null,
                link,
                report: latest ? performance(latest) : null,
              }
            }),
    }
  })
}
export const postLink = /^https:\/\/(?:www\.)?x\.com\/[A-Za-z0-9_]{1,15}\/status\/\d{1,20}$/
