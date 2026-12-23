import { totals as channelTotals, forecastProfit, type Entry } from '@/domain/finance'
import { orderReserve, reserveTotals, type OrderReserve } from '@/domain/stripe-reserve'
import { ledger, logQuery } from './finance'
import { mode, scope } from './config'
import { expire } from './creators'
import { db } from './db'
import { guard } from './http'
import { fromEvent } from './pricing'
import type { OpsOrder } from '@/domain/operations'

const day = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null
export async function overview() {
  guard(mode() !== 'x_review', '核验工作台没有投放权限', 'SOURCE_NOT_ALLOWED', 403)
  await expire()
  const [orders, quotes, payments] = await db().$transaction(
    [
      db().campaignOrder.findMany({
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          orderNo: true,
          brandName: true,
          request: { select: { storeId: true } },
          status: true,
          holdReason: true,
          createdAt: true,
          launchDate: true,
          targetBudgetUsd: true,
          quotedTotalUsd: true,
          paidAmountUsd: true,
          financeEvents: logQuery,
          stripeLive: true,
          stripeCheckout: {
            select: {
              live: true,
              charge: true,
              grossUsd: true,
              settlementCurrency: true,
              settledMinor: true,
              grossGbp: true,
              blocked: true,
            },
          },
          items: {
            orderBy: { id: 'asc' },
            select: {
              id: true,
              deliveryStatus: true,
              scheduledFor: true,
              creator: { select: { publicId: true, source: true, rights: true, rightsUntil: true } },
              outreach: {
                take: 1,
                orderBy: { itemVersion: 'desc' },
                select: { channel: true, kind: true, createdAt: true, followUpDate: true },
              },
            },
          },
        },
      }),
      db().auditEvent.groupBy({
        by: ['entityId'],
        orderBy: { entityId: 'asc' },
        where: { entityType: 'order', action: 'quote' },
        _min: { createdAt: true },
      }),
      db().auditEvent.findMany({
        where: { entityType: 'order', action: 'pay' },
        select: { entityId: true, details: true },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      }),
    ],
    { isolationLevel: 'RepeatableRead' },
  )
  const firstQuote = new Map(quotes.map((q) => [q.entityId, q._min?.createdAt]))
  const paid = new Map(payments.map((e) => [e.entityId, fromEvent(e.details)?.result]))
  const reserves: OrderReserve[] = []
  const movements: Entry[] = []
  const outstanding: { id: string; orderNo: string; frozen: number; pending: number; held: boolean }[] =
    []
  const rows: OpsOrder[] = orders.map(
    ({
      items,
      request,
      createdAt,
      holdReason,
      launchDate,
      financeEvents,
      stripeCheckout: co,
      stripeLive,
      ...order
    }) => {
      const book = ledger(financeEvents)
      if ((stripeLive && order.paidAmountUsd) || (co?.live && co.charge)) {
        reserves.push(
          stripeLive &&
            co?.live &&
            co.charge &&
            order.paidAmountUsd &&
            order.paidAmountUsd * 100 === co.grossUsd
            ? orderReserve(book, co, !!holdReason)
            : null,
        )
      }
      if (book) {
        movements.push(...book.entries)
        if (!book.settled)
          outstanding.push({
            id: order.id,
            orderNo: order.orderNo,
            frozen: book.lines.filter((l) => l.frozen).length,
            pending: book.entries.filter((e) => e.state === 'pending').length,
            held: !!(book.hold || holdReason),
          })
      }
      const first = firstQuote.get(order.id)
      const result = paid.get(order.id)
      const totals = result?.costs?.grossUsd === order.paidAmountUsd ? result?.totals : null
      return {
        ...order,
        ...(request && !items.length && { storePending: true }),
        createdAt: createdAt.toISOString(),
        paused: !!holdReason,
        launchDate: day(launchDate),
        firstQuoteMinutes: first ? Math.max(0, (+first - +createdAt) / 60000) : null,
        refundedCents: book?.refunded ?? 0,
        settlement:
          book && result?.costs && totals
            ? {
                feeCents: book.fee,
                profitCents: forecastProfit(book, result.costs),
              }
            : totals
              ? { feeCents: totals.feeCents, profitCents: totals.profitCents }
              : null,
        items: items.map(({ id, creator, deliveryStatus, scheduledFor, outreach }) => {
          const line = book?.lines.find((l) => l.itemId === id)
          const last = outreach[0]
          const permitted = mode() === 'demo' || scope(creator, 'commercial')
          return {
            id,
            deliveryStatus,
            dispute: line?.dispute ? (line.settled ? 'settled' : 'open') : undefined,
            publicId: creator.publicId,
            permitted,
            scheduledFor: day(scheduledFor),
            latest:
              permitted && last
                ? {
                    kind: last.kind,
                    channel: last.channel,
                    date: day(last.createdAt)!,
                    followUpDate: day(last.followUpDate),
                  }
                : null,
          }
        }),
      }
    },
  )
  return {
    today: day(new Date())!,
    orders: rows,
    stripeReserve: reserveTotals(reserves),
    channels: channelTotals(movements),
    outstanding,
  }
}
