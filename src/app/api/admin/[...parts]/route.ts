import { authorizeRequest, verifyRequest } from '@/server/managed-request'
import { administer, adminChange, xOverview } from '@/server/x-notices'
import { secureCookie } from '@/server/entry'
import { NextRequest, after } from 'next/server'
import { adminLogin } from '@/server/identity'
import { manage, consoleData } from '@/server/console'
import { z } from 'zod'
import { adminCookie, auth, body, digest, endpoint, guard, Problem, reply } from '@/server/http'
import { finance } from '@/server/finance'
import { batchCreators } from '@/server/batch'
import { rotateCode } from '@/server/access'
import { overview } from '@/server/operations'
import { changeOrder, readOrder, version } from '@/server/orders'
import { features, mode, scope, source } from '@/server/config'
import { status } from '@/server/budget'
import { expire, intake, register, listCreators, withdraw } from '@/server/creators'
import { replayJob, estimateJob, enqueue, execute } from '@/server/jobs'
import { db } from '@/server/db'
import { money } from '@/contracts/http'
import { niches } from '@/domain/metrics'
type Context = { params: Promise<{ parts: string[] }> }
const base = '/api/admin/'
async function handle(req: NextRequest, { params }: Context) {
  return endpoint(req, async () => {
    const { parts } = await params
    const [type, id, child, itemId] = parts
    const path = parts.join('/')
    const method = req.method,
      get = method === 'GET',
      post = method === 'POST'
    if (path === 'session' && post) return adminLogin(req)
    const { csrf, session } = await auth(req)
    if (path === 'session' && get) return reply({ csrf })
    if (path === 'session' && method === 'DELETE') {
      await db().adminSession.delete({ where: { tokenHash: session.tokenHash } })
      const res = reply({ ok: true })
      res.cookies.set(adminCookie(), '', {
        path: base,
        maxAge: 0,
        httpOnly: true,
        sameSite: 'strict',
        secure: secureCookie(req),
      })
      return res
    }
    if (path === 'notifications') {
      guard(mode() !== 'x_review', '核验环境不开放通知', 'SOURCE_NOT_ALLOWED', 403)
      if (get) {
        await expire()
        return reply(await xOverview())
      }
      if (post) return reply(await administer(await body(req, adminChange)))
    }
    if (path === 'console' && get) return reply(await consoleData())
    if (path === 'console' && post) return reply(await manage(await body(req, z.unknown())))
    if (path === 'status' && get) return reply(await status())
    if (path === 'overview' && get) return reply(await overview())
    if (type === 'campaigns') {
      guard(mode() !== 'x_review', '核验工作台没有投放权限', 'SOURCE_NOT_ALLOWED', 403)
      if (post && id && child === 'store' && parts.length === 3) {
        await authorizeRequest(
          id,
          await body(req, verifyRequest),
          'operator:' + digest(['store-review', session.tokenHash]).slice(0, 16),
        )
        return reply(await readOrder(id))
      }
      if (post && id && child === 'finance' && parts.length === 3) {
        await finance(id, await body(req, z.unknown()))
        return reply(await readOrder(id))
      }
      if (post && id && child === 'access' && parts.length === 3) {
        const { expectedVersion } = await body(req, z.strictObject({ expectedVersion: version }))
        return reply(await rotateCode(id, expectedVersion))
      }
      if (get && !id)
        return reply(
          await db().campaignOrder.findMany({
            orderBy: { createdAt: 'desc' },
            select: {
              orderNo: true,
              id: true,
              status: true,
              brandName: true,
              createdAt: true,
              quotedTotalUsd: true,
              targetBudgetUsd: true,
              holdReason: true,
            },
          }),
        )
      if (get && id && !child) return reply(await readOrder(id))
      if (id && method === 'PATCH' && (!child || (child === 'items' && itemId)))
        return reply(await changeOrder(id, itemId, await body(req, z.unknown())))
    }
    if (path === 'creators' && get) {
      await expire()
      return reply(await listCreators())
    }
    if (type === 'creators' && id && method === 'DELETE') {
      const { expectedVersion } = await body(req, z.strictObject({ expectedVersion: version }))
      await withdraw(id, expectedVersion)
      return reply({ ok: true })
    }
    if (path === 'creators/import' && post) {
      if (mode() !== 'demo') return reply(await register(await body(req, intake)), 201)
      const input = await body(
        req,
        z.strictObject({
          source: z.literal('DEMO'),
          usernames: z.array(z.string().trim().max(80)).min(1).max(100),
        }),
      )
      const result = []
      for (const raw of input.usernames) {
        const name = raw.replace(/^@/, '').toLowerCase()
        if (!/^[a-z0-9_]{1,15}$/.test(name)) {
          result.push({ name, status: '格式错误' })
          continue
        }
        const sourceRef = digest(['demo', name])
        const code = 'D' + sourceRef.slice(0, 7).toUpperCase()
        const item = await db().creator.upsert({
          where: { source_sourceRef: { source: 'DEMO', sourceRef } },
          create: {
            publicId: code,
            sourceRef,
            source: 'DEMO',
            rights: { scopes: ['display', 'model'] },
            name,
            username: name,
            niches: ['AI_CODING'],
          },
          update: {},
        })
        const created = await db().auditEvent.findFirst({
          where: { entityType: 'creator', entityId: item.id, action: 'import' },
        })
        if (!created)
          await db().auditEvent.create({
            data: {
              entityType: 'creator',
              entityId: item.id,
              actor: 'operator',
              action: 'import',
              details: {},
            },
          })
        result.push({ name, status: created ? '重复' : '已创建草稿', code })
      }
      return reply(result)
    }
    if (path === 'creators/batch' && post)
      return reply(await batchCreators(await body(req, z.unknown())))
    if (type === 'creators' && id && method === 'PATCH') {
      const { expectedVersion, priceValidUntil, ...changes } = await body(
        req,
        z.strictObject({
          expectedVersion: version,
          isActive: z.boolean().optional(),
          verifiedPriceUsd: money.nullable().optional(),
          publicPriceUsd: money.nullable().optional(),
          priceValidUntil: z.iso.date().optional(),
          primaryLanguage: z.enum(['en', 'zh', 'ja', 'other']).optional(),
          niches: z
            .array(z.enum(Object.keys(niches) as [keyof typeof niches, ...(keyof typeof niches)[]]))
            .min(1)
            .optional(),
        }),
      )
      guard(mode() !== 'x_review', '核验账号不能公开或报价', 'SOURCE_NOT_ALLOWED', 403)
      const current = await db().creator.findUnique({
        where: { id, source: source(), version: expectedVersion },
      })
      guard(current, '数据已更新，请刷新', 'VERSION_CONFLICT')
      if (changes.isActive)
        guard(
          scope(current, 'display') && (mode() === 'demo' || scope(current, 'commercial')),
          '请检查授权有效期和用途',
          'SOURCE_NOT_ALLOWED',
          403,
        )
      const valid = priceValidUntil
        ? new Date(priceValidUntil + 'T23:59:59.999Z')
        : current.priceValidUntil || current.rightsUntil
      if (priceValidUntil)
        guard(
          current.rightsUntil && valid && valid <= current.rightsUntil && +valid > Date.now(),
          '报价有效期须在授权有效期内',
          'INVALID_INPUT',
          422,
        )
      const result = await db().creator.updateMany({
        where: { id, source: source(), version: expectedVersion },
        data: {
          ...changes,
          ...((priceValidUntil || changes.publicPriceUsd !== undefined) && { priceValidUntil: valid }),
          version: { increment: 1 },
        },
      })
      guard(result.count, '数据已更新，请刷新', 'VERSION_CONFLICT')
      return reply({ ok: true })
    }
    if (
      post &&
      (path === 'sync/x' ||
        path === 'analyze/claude' ||
        (type === 'campaigns' && child === 'generate-assets'))
    ) {
      const input = await body(
        req,
        z.strictObject({
          creatorId: z.string().optional(),
          expectedVersion: version,
          overwriteEdited: z.boolean().optional(),
          dryRun: z.boolean().optional(),
          confirmCostMicros: z.number().int().nonnegative().optional(),
        }),
      )

      const kind = type === 'campaigns' ? 'assets' : type === 'sync' ? 'sync' : 'audit'
      const target = kind === 'assets' ? id : input.creatorId
      guard(target, '请选择对象')
      const job = {
        target,
        kind,
        version: input.expectedVersion,
        overwriteEdited: input.overwriteEdited,
      } as const
      const key = input.dryRun ? null : z.uuid().parse(req.headers.get('idempotency-key'))
      if (key) {
        const jobId = await replayJob({ ...job, allowCharge: !!input.confirmCostMicros }, key)
        if (jobId) return reply({ jobId }, 202)
      }
      const costMicros = await estimateJob(job)
      if (!key) return reply({ mode: features().mode, costMicros })
      guard(
        !costMicros || input.confirmCostMicros === costMicros,
        '需要确认预计费用上限',
        'COST_CONFIRMATION_REQUIRED',
      )
      const jobId = await enqueue({ ...job, allowCharge: !!costMicros }, key, costMicros)
      after(() => execute(jobId))
      return reply({ jobId }, 202)
    }
    if (type === 'jobs' && id && get) {
      const job = await db().job.findUnique({
        where: { id },
        select: { id: true, status: true, checkpoint: true, lastErrorCode: true },
      })
      guard(job, '任务不存在', 'NOT_FOUND', 404)
      return reply(job)
    }
    throw new Problem(404, 'NOT_FOUND', '资源不存在')
  })
}
export { handle as GET, handle as POST, handle as DELETE, handle as PATCH }
