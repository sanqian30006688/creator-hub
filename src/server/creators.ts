import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import { Prisma } from '@/generated/prisma/client'
import { styles } from '@/domain/modes'
import { niches } from '@/domain/metrics'
import { money } from '@/contracts/http'
import { db } from './db'
import { digest, guard, Problem } from './http'
import { mode, source, scope } from './config'
const grant = {
  reference: z.string().trim().min(3).max(120),
  rightsUntil: z.iso.date(),
  approved: z.literal(true),
  allowModel: z.boolean().default(false),
}
export const intake = z.discriminatedUnion('source', [
  z.strictObject({
    ...grant,
    source: z.literal('DIRECT'),
    name: z.string().trim().min(1).max(80),
    lang: z.enum(['en', 'zh', 'ja', 'other']),
    niche: z.enum(Object.keys(niches) as (keyof typeof niches)[]),
    style: z.enum(styles),
    publicPriceUsd: money.optional(),
    priceValidUntil: z.iso.date().optional(),
    bio: z.string().trim().max(600).optional(),
  }),
  z.strictObject({
    ...grant,
    source: z.literal('X_API'),
    username: z
      .string()
      .trim()
      .regex(/^@?[a-zA-Z0-9_]{1,15}$/),
  }),
])
export async function register(
  input: z.infer<typeof intake>,
  client?: Prisma.TransactionClient,
  reservedId?: string,
) {
  guard(input.source === source(), '资料来源与当前环境不符', 'SOURCE_NOT_ALLOWED', 403)
  const direct = input.source === 'DIRECT'
  const scopes = direct ? ['display', 'commercial'] : ['read', 'analyze']
  if (input.allowModel) scopes.push('model')
  const until = new Date(input.rightsUntil + 'T23:59:59.999Z')
  guard(+until > Date.now(), '授权已经到期', 'INVALID_INPUT', 422)
  const priceUntil =
    direct && input.priceValidUntil ? new Date(input.priceValidUntil + 'T23:59:59.999Z') : until
  guard(
    priceUntil <= until && +priceUntil > Date.now(),
    '报价有效期须在授权有效期内',
    'INVALID_INPUT',
    422,
  )
  const username = direct ? null : input.username.replace(/^@/, '').toLowerCase()
  try {
    const write = async (tx: Prisma.TransactionClient) => {
      const row = await tx.creator.create({
        data: {
          ...(reservedId ? { id: reservedId } : {}),
          source: input.source,
          sourceRef: digest([input.source, input.reference]),
          publicId: (direct ? 'D' : 'X') + randomBytes(5).toString('hex').toUpperCase(),
          rights: {
            reference: input.reference,
            scopes,
            reviewedAt: new Date().toISOString(),
            reviewedBy: 'operator',
          },
          rightsUntil: until,
          name: direct ? input.name : username,
          username,
          ...(direct && {
            primaryLanguage: input.lang,
            niches: [input.niche],
            contentStyle: input.style,
            bio: input.bio,
            publicPriceUsd: input.publicPriceUsd,
            priceValidUntil: priceUntil,
          }),
        },
        select: { id: true, publicId: true },
      })
      await tx.auditEvent.create({
        data: {
          entityType: 'creator',
          entityId: row.id,
          actor: 'operator',
          action: 'import',
          details: { scopes },
        },
      })
      return row
    }
    return await (client ? write(client) : db().$transaction(write))
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')
      throw new Problem(409, 'DUPLICATE', '此授权编号已经录入')
    throw e
  }
}
export async function listCreators() {
  const rows = await db().creator.findMany({
    where: { source: source(), NOT: { name: null } },
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      publicId: true,
      name: true,
      isActive: true,
      niches: true,
      primaryLanguage: true,
      verifiedPriceUsd: true,
      publicPriceUsd: true,
      lastAnalyzedAt: true,
      version: true,
      rightsUntil: true,
      source: true,
      rights: true,
      bio: true,
      audit: true,
      priceValidUntil: true,
      lastSyncedAt: true,
      contentStyle: true,
      trueMedianViews: true,
      realEngagementScore: true,
      _count: { select: { posts: true } },
    },
  })
  return rows.map(({ rights, source, _count, trueMedianViews, audit, ...row }) => ({
    ...row,
    reference: (rights as { reference?: string })?.reference ?? null,
    morePages: !!(audit as { cursor?: { next?: string } } | null)?.cursor?.next,
    allowModel: scope({ ...row, rights, source }, 'model'),
    postCount: _count.posts,
    trueMedianViews: trueMedianViews === null ? null : Number(trueMedianViews),
  }))
}
export async function withdraw(id: string, version: number, action = 'withdraw') {
  guard(mode() !== 'demo', '演示模式请使用下架功能')
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Creator" WHERE id=${id} FOR UPDATE`
    const c = await tx.creator.findUnique({
      where: { id, source: source(), version },
      include: { _count: { select: { items: true } } },
    })
    guard(c, '授权记录已变更，请刷新', 'VERSION_CONFLICT')
    await tx.matchRun.deleteMany({ where: { ranked: { array_contains: [{ id: c.publicId }] } } })
    await tx.xSubscription.deleteMany({ where: { creatorId: id } })
    if (!c._count.items) await tx.creator.delete({ where: { id } })
    else {
      await tx.tweet.deleteMany({ where: { creatorId: id } })
      await tx.deliveryReport.deleteMany({ where: { item: { creatorId: id } } })
      await tx.outreach.deleteMany({ where: { item: { creatorId: id } } })
      await tx.campaignItem.updateMany({
        where: { creatorId: id },
        data: {
          scheduledFor: null,
          generatedDm: null,
          generatedBrief: Prisma.DbNull,
          editedAt: null,
          aiMatchReason: null,
          publishedTweetUrl: null,
          version: { increment: 1 },
        },
      })
      await tx.creator.update({
        where: { id },
        data: {
          isActive: false,
          sourceRef: randomBytes(24).toString('hex'),
          rights: { scopes: [] },
          rightsUntil: null,
          version: { increment: 1 },
          name: null,
          bio: null,
          username: null,
          contentStyle: null,
          niches: [],
          primaryLanguage: 'other',
          publicPriceUsd: null,
          verifiedPriceUsd: null,
          priceValidUntil: null,
          contactEmail: null,
          contactTelegram: null,
        },
      })
    }
    await tx.auditEvent.create({
      data: { entityType: 'creator', entityId: id, actor: 'operator', action, details: {} },
    })
  })
}
export async function expire() {
  if (mode() === 'demo') return
  const rows = await db().creator.findMany({
    where: { source: source(), rightsUntil: { lte: new Date() } },
    select: { id: true, version: true },
  })
  for (const row of rows)
    await withdraw(row.id, row.version, 'expired').catch((e) => {
      if (e.code !== 'VERSION_CONFLICT') throw e
    })
}
