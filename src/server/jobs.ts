import { deliverMail } from './mail-delivery'
import { maintainDeals } from './deal-orders'
import { usageContext } from './budget'
import { db } from './db'
import { guard, digest, Problem } from './http'
import { project } from './catalog'
import { prepareAssets } from './assets'
import { prepareReview, reviewTarget } from './x-review'
import { syncDemo, recompute } from './analysis'
import { features, source, scope, mode } from './config'
import { expire } from './creators'
import { available } from '@/domain/orders'
import { z } from 'zod'
import { dailyReconcile } from './stripe/reconcile'
const request = z.strictObject({
  target: z.string(),
  kind: z.enum(['assets', 'sync', 'audit']),
  version: z.number().int(),
  overwriteEdited: z.boolean().default(false),
  allowCharge: z.boolean().default(false),
})
export async function estimateJob(input: z.input<typeof request>) {
  const f = features(),
    job = request.parse(input)
  if (f.mode === 'demo') return 0
  if (job.kind === 'assets') {
    guard(f.mode === 'direct', '核验环境禁止投放', 'SOURCE_NOT_ALLOWED', 403)
    const order = await db().campaignOrder.findUnique({
      where: { id: job.target, version: job.version },
      include: { items: { include: { creator: true } } },
    })
    guard(
      order && available(order.status, !!order.holdReason).includes('generate') && order.productSummary,
      '请核对状态和产品简介',
    )
    return f.claude
      ? 210000 *
          order.items.filter(
            (i) =>
              i.deliveryStatus !== 'DROPPED' &&
              (!i.editedAt || job.overwriteEdited) &&
              scope(i.creator, 'model') &&
              project(i.creator),
          ).length
      : 0
  }
  const audit = job.kind === 'audit'
  guard(f.x && (!audit || f.claude), '请在核验环境配置相应服务、授权和预算', 'SOURCE_NOT_ALLOWED', 403)
  const c = await reviewTarget(job.target, job.version, audit)
  if (audit) guard(c.lastSyncedAt, '请先同步')
  return audit ? 284000 : c.lastSyncedAt ? 610000 : 160000
}
export async function replayJob(input: z.input<typeof request>, key: string) {
  const previous = await db().job.findUnique({ where: { idempotencyKey: key } })
  if (!previous) return null
  guard(
    previous.requestHash === digest(request.parse(input)),
    '相同请求编号已被使用',
    'IDEMPOTENCY_CONFLICT',
  )
  return previous.id
}
export async function enqueue(input: z.input<typeof request>, key: string, maxCostMicros: number) {
  const job = request.parse(input),
    hash = digest(job)
  return db().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${job.target}, 2))`
    const existing = await tx.job.findUnique({ where: { idempotencyKey: key } })
    if (existing) {
      guard(existing.requestHash === hash, '相同请求编号已被使用', 'IDEMPOTENCY_CONFLICT')
      return existing.id
    }
    const running = await tx.job.findFirst({
      where: { targetId: job.target, status: { in: ['QUEUED', 'RUNNING'] } },
    })
    guard(!running, '已有任务正在处理，请稍后刷新', 'JOB_RUNNING')
    const row = await tx.job.create({
      data: {
        kind: job.kind,
        targetId: job.target,
        checkpoint: job,
        idempotencyKey: key,
        requestHash: hash,
        maxCostMicros,
      },
    })
    return row.id
  })
}
export async function execute(jobId: string) {
  const meta = await db().job.findUnique({
    where: { id: jobId },
    select: { kind: true, targetId: true },
  })
  if (!meta) return
  return usageContext.run(
    {
      jobId,
      kind: meta.kind,
      creatorId: meta.kind === 'assets' ? undefined : (meta.targetId ?? undefined),
    },
    () => executeLocked(jobId),
  )
}
async function executeLocked(jobId: string) {
  const now = new Date()
  const lock = await db().job.updateMany({
    where: { id: jobId, status: 'QUEUED' },
    data: { status: 'RUNNING', attempts: { increment: 1 }, leaseUntil: new Date(+now + 900000) },
  })
  if (!lock.count) return
  try {
    const row = await db().job.findUniqueOrThrow({ where: { id: jobId } })
    const job = request.parse(row.checkpoint)
    const price = await estimateJob(job)
    guard(!price || (job.allowCharge && price <= row.maxCostMicros), '请重新确认费用', 'COST_CHANGED')
    // Do not keep a database transaction open while waiting on remote services.
    const drafts =
      job.kind === 'assets'
        ? await prepareAssets(job.target, job.version, job.overwriteEdited, job.allowCharge)
        : null
    const review =
      mode() === 'x_review' ? await prepareReview(job.target, job.version, job.kind === 'audit') : null
    await db().$transaction(
      async (tx) => {
        let completed = 0,
          skipped = 0
        if (drafts) {
          await tx.$queryRaw`SELECT id FROM "CampaignOrder" WHERE id=${job.target} FOR UPDATE`
          const order = await tx.campaignOrder.findUniqueOrThrow({
            where: { id: job.target, version: job.version },
            include: { items: { include: { creator: true } } },
          })
          guard(available(order.status, !!order.holdReason).includes('generate'), '订单状态改变')
          for (const item of order.items) {
            const result = drafts.get(item.id)
            if (!result || item.deliveryStatus === 'DROPPED' || !project(item.creator)) {
              skipped++
              continue
            }
            guard(
              result.creatorVersion === item.creator.version && result.version === item.version,
              '资料已变更',
            )
            await tx.campaignItem.update({
              where: { id: item.id, version: item.version },
              data: {
                generatedDm: result.dm,
                generatedBrief: { text: result.text },
                editedAt: null,
                version: { increment: 1 },
              },
            })
            completed++
          }
          await tx.campaignOrder.update({
            where: { id: job.target },
            data: { version: { increment: 1 } },
          })
          await tx.auditEvent.create({
            data: {
              entityType: 'order',
              entityId: job.target,
              actor: 'operator',
              action: 'generate',
              details: { completed, skipped },
            },
          })
        } else {
          const c = await tx.creator.findUniqueOrThrow({
            where: { id: job.target, source: source(), version: job.version },
          })
          if (review) guard(scope(c, 'read') && (job.kind === 'sync' || scope(c, 'model')), '授权已变更')
          const update = review
            ? await review(tx)
            : job.kind === 'sync'
              ? await syncDemo(tx, c, now)
              : await recompute(tx, c, now)
          await tx.creator.update({
            where: { id: c.id, version: job.version },
            data: { ...update, version: { increment: 1 } },
          })
          completed++
        }
        await tx.job.update({
          where: { id: jobId, status: 'RUNNING' },
          data: { status: 'SUCCEEDED', checkpoint: { ...job, completed, skipped }, leaseUntil: null },
        })
      },
      { timeout: 15000 },
    )
  } catch (error) {
    await db().job.updateMany({
      where: { id: jobId, status: 'RUNNING' },
      data: {
        status: 'FAILED',
        lastErrorCode: error instanceof Problem ? error.code : 'INPUT_OR_PROVIDER_ERROR',
        leaseUntil: null,
      },
    })
  }
}
export async function work() {
  await maintainDeals()
  await deliverMail().catch(() => console.error('MAIL_WORKER_ERROR'))
  await dailyReconcile().catch(() => console.error('STRIPE_RECONCILE_ERROR'))
  const now = new Date()
  await expire()
  // An expired paid task can have an unknown provider bill. Never resubmit it automatically.
  await db().job.updateMany({
    where: { status: 'RUNNING', leaseUntil: { lt: now } },
    data: { status: 'FAILED', lastErrorCode: 'LEASE_EXPIRED', leaseUntil: null },
  })
  const list = await db().job.findMany({
    where: { status: 'QUEUED' },
    take: 20,
    orderBy: { createdAt: 'asc' },
  })
  for (const j of list) await execute(j.id)
  await db().xSubscription.deleteMany({ where: { confirmedAt: null, expiresAt: { lte: now } } })
  await db().xNotice.updateMany({
    where: { state: 'sending', updatedAt: { lt: new Date(+now - 600000) } },
    data: { state: 'review' },
  })
  await db().loginFlow.deleteMany({ where: { expiresAt: { lte: now } } })
  await db().betaSession.deleteMany({ where: { expiresAt: { lte: now } } })
  await db().exposure.deleteMany({ where: { day: { lt: new Date(now.toISOString().slice(0, 10)) } } })
  await db().orderGrant.deleteMany({ where: { expiresAt: { lte: now } } })
  await db().adminSession.deleteMany({ where: { expiresAt: { lte: now } } })
  await db().matchRun.deleteMany({ where: { expiresAt: { lte: now } } })
  await db().rateCounter.deleteMany({ where: { expiresAt: { lte: now } } })
}
