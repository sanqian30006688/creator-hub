import { type Provider, type Status } from '@/domain/modes'
import { db } from './db'
import { cap, features, configured, enabled } from './config'
import { Problem } from './http'
import { AsyncLocalStorage } from 'node:async_hooks'
import { acceptingPayments } from './stripe/client'
import { externalAllowed } from './protection'
export const usageContext = new AsyncLocalStorage<{ jobId?: string; creatorId?: string; kind: string }>()
const utcDay = () => new Date(new Date().toISOString().slice(0, 10))
export async function status(): Promise<Status> {
  const rows = await db().budgetDay.findMany({ where: { day: utcDay() } })
  return {
    ...features(),
    managedStripe: acceptingPayments(),
    providers: (['X', 'CLAUDE'] as const).map((id) => {
      const row = rows.find((r) => r.provider === id)
      return {
        id,
        configured: configured(id),
        enabled: enabled(id),
        cap: cap(id),
        spent: Number(row?.spentMicros || 0),
        reserved: Number(row?.reservedMicros || 0),
      }
    }),
  }
}
export type Meter = <T>(
  provider: Provider,
  limit: number,
  perform: () => Promise<{ value: T; cost: number }>,
) => Promise<T>
// Reserve the full request before sending any data. An interrupted request keeps the conservative charge.
export const metered: Meter = (provider, limit, perform) => reserve(provider, limit, perform)
export function meterChat<T>(limit: number, perform: () => Promise<{ value: T; cost: number }>) {
  return usageContext.run({ kind: 'x-chat' }, () => reserve('X_CHAT', limit, perform))
}
async function reserve<T>(
  provider: Provider | 'X_CHAT',
  limit: number,
  perform: () => Promise<{ value: T; cost: number }>,
) {
  const amount = BigInt(limit),
    day = utcDay(),
    maximum = BigInt(cap(provider)),
    f = features()
  const allowed =
    provider === 'X_CHAT'
      ? f.mode === 'direct' &&
        process.env.ENABLE_X_CHAT === 'true' &&
        !!process.env.X_CHAT_APPROVAL_REFERENCE?.trim()
      : provider === 'X'
        ? f.x
        : f.claude
  if (!allowed || amount <= 0n) throw new Problem(403, 'SOURCE_NOT_ALLOWED', '当前服务尚未启用')
  await externalAllowed()
  const affected = await db().$executeRaw`
 INSERT INTO "BudgetDay" ("day","provider","capMicros","reservedMicros","spentMicros")
 SELECT ${day}::date, ${provider}, ${maximum}, ${amount}, 0 WHERE ${amount}::bigint <= ${maximum}::bigint
 ON CONFLICT ("day","provider") DO UPDATE SET "reservedMicros"="BudgetDay"."reservedMicros"+${amount},"capMicros"=${maximum}
 WHERE "BudgetDay"."reservedMicros"+"BudgetDay"."spentMicros"+${amount}::bigint<=${maximum}::bigint`
  if (!affected) throw new Problem(503, 'BUDGET_PAUSED', '今日可用额度不足，本次请求已暂停')
  const context = usageContext.getStore() ?? { kind: 'match' }
  const start = Date.now()
  let status = 'FAILED'
  let cost = amount
  try {
    const result = await perform()
    if (Number.isSafeInteger(result.cost) && result.cost >= 0) cost = BigInt(result.cost)
    status = 'SUCCESS'
    return result.value
  } finally {
    await db().$transaction([
      db().budgetDay.update({
        where: { day_provider: { day, provider } },
        data: { reservedMicros: { decrement: amount }, spentMicros: { increment: cost } },
      }),
      db().serviceCall.create({
        data: { ...context, provider, status, elapsedMs: Date.now() - start, costMicros: cost },
      }),
      ...(context.jobId
        ? [db().job.update({ where: { id: context.jobId }, data: { spentMicros: { increment: cost } } })]
        : []),
    ])
  }
}
