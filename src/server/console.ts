import { type Prisma } from '@/generated/prisma/client'
import { mailHealth } from './mail-delivery'
import { z } from 'zod'
import { controls, externalAllowed } from './protection'
import { providers, loginReadCap } from './oauth'
import { inviteHash } from './identity'
import { guard, random, rate, digest } from './http'
import { db } from './db'
import { source, mode, features } from './config'
import { intake, register } from './creators'
import { usageContext } from './budget'
import { complete } from '@/adapters/claude'

const id = z.string().max(90)
const commands = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('invite'),
    label: z.string().trim().min(1).max(48),
    days: z.number().int().min(1).max(30),
  }),
  z.strictObject({ kind: z.literal('revoke'), id }),
  z.strictObject({ kind: z.literal('disableMember'), id }),
  z.strictObject({
    kind: z.literal('feedback'),
    id,
    state: z.enum(['OPEN', 'WORKING', 'CLOSED']),
    response: z.string().trim().max(500),
  }),
  z.strictObject({
    kind: z.literal('control'),
    flag: z.enum(['pauseBilling', 'freeze', 'inviteOnly']),
    value: z.boolean(),
    version: z.number().int().nonnegative(),
  }),
  z.strictObject({
    kind: z.literal('import'),
    rows: z.array(intake).min(1).max(30),
    preview: z.boolean(),
    proof: z.string().optional(),
  }),
  z.strictObject({ kind: z.literal('probe'), confirmed: z.literal(true) }),
  // Monthly manual retention check (SPEC 4.5): how many records were reviewed and cleaned.
  z.strictObject({
    kind: z.literal('retention'),
    checked: z.number().int().min(0).max(1_000_000),
    cleaned: z.number().int().min(0).max(1_000_000),
  }),
])
const today = () => new Date(new Date().toISOString().slice(0, 10))
export async function consoleData() {
  const [settings, invites, feedback, security, audits, jobs, calls, costs, users, registrations] =
    await Promise.all([
      controls(),
      db().betaInvite.findMany({
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          label: true,
          claimedAt: true,
          revokedAt: true,
          expiresAt: true,
          member: { select: { provider: true } },
        },
      }),
      // Open data-rights requests (SPEC 4.5) stay listed even when older than the latest 100.
      Promise.all(
        (
          [
            {},
            { category: { in: ['ERASE', 'APPEAL'] }, state: { not: 'CLOSED' } },
          ] satisfies Prisma.FeedbackWhereInput[]
        ).map((where) =>
          db().feedback.findMany({
            where,
            take: 100,
            orderBy: { updatedAt: 'desc' },
            select: {
              id: true,
              message: true,
              state: true,
              category: true,
              response: true,
              createdAt: true,
              member: { select: { label: true } },
            },
          }),
        ),
      ).then(([latest, rights]) => [
        ...rights,
        ...latest.filter((f) => !rights.some((r) => r.id === f.id)),
      ]),
      db().securityCount.findMany({ where: { day: today() }, select: { code: true, count: true } }),
      db().auditEvent.findMany({
        where: { entityType: 'security' },
        take: 20,
        orderBy: { createdAt: 'desc' },
        select: { action: true, actor: true, createdAt: true },
      }),
      db().job.findMany({
        orderBy: { updatedAt: 'desc' },
        take: 25,
        select: {
          id: true,
          status: true,
          kind: true,
          targetId: true,
          spentMicros: true,
          maxCostMicros: true,
          lastErrorCode: true,
          updatedAt: true,
        },
      }),
      db().serviceCall.findMany({ take: 35, orderBy: { createdAt: 'desc' } }),
      db().serviceCall.groupBy({
        by: ['creatorId'],
        where: { creatorId: { not: null }, createdAt: { gte: today() } },
        _sum: { costMicros: true },
        _count: true,
      }),
      db().creator.findMany({
        where: { source: source() },
        select: { id: true, publicId: true, version: true },
      }),
      db().member.findMany({
        where: { inviteId: null, provider: { in: ['google', 'x'] } },
        select: { id: true, label: true, createdAt: true, disabledAt: true },
        orderBy: { createdAt: 'desc' },
        take: 100,
      }),
    ])
  const creators = new Map(users.map((u) => [u.id, u]))
  const reconcile = await db().auditEvent.findMany({
    where: { entityType: 'stripe-reconcile' },
    take: 7,
    orderBy: { createdAt: 'desc' },
    select: { entityId: true, action: true, details: true, createdAt: true },
  })
  return {
    reconcile: reconcile.map((r) => ({
      day: r.entityId,
      clean: r.action === 'clean',
      checked: (r.details as { checked?: number }).checked ?? 0,
      issues: ((r.details as { issues?: unknown[] }).issues ?? []).length,
    })),
    settings,
    mail: await mailHealth(),
    registrations,
    invites,
    feedback,
    security,
    audits,
    retention: await db()
      .auditEvent.findFirst({
        where: { entityType: 'retention', action: 'monthly.checked' },
        orderBy: { createdAt: 'desc' },
        select: { createdAt: true, details: true },
      })
      .then((r) => ({
        last: r && { at: r.createdAt, ...(r.details as { checked: number; cleaned: number }) },
        overdue: !r || Date.now() - r.createdAt.getTime() > 31 * 86_400_000,
      })),
    oauth: { ...providers(), loginReadCap },
    calls: calls.map((c) => ({
      id: c.id,
      kind: c.kind,
      provider: c.provider,
      status: c.status,
      cost: Number(c.costMicros),
      at: c.createdAt,
      ms: c.elapsedMs,
      alias: creators.get(c.creatorId ?? '')?.publicId,
    })),
    jobs: jobs.map((j) => ({
      id: j.id,
      kind: j.kind,
      at: j.updatedAt,
      status: j.status,
      error: j.lastErrorCode,
      creator: creators.get(j.targetId ?? ''),
      cost: Number(j.spentMicros),
      max: Number(j.maxCostMicros),
    })),
    costs: costs.map((c) => ({
      alias: creators.get(c.creatorId!)?.publicId ?? '已撤回',
      cost: Number(c._sum.costMicros),
      count: c._count,
    })),
  }
}
export async function manage(raw: unknown) {
  const a = commands.parse(raw)
  if (a.kind === 'import') {
    guard(mode() !== 'demo', '请使用演示导入')
    const keys = new Set<string>()
    const refs: string[] = []
    const names: string[] = []
    for (const r of a.rows) {
      guard(r.source === source(), '当前环境与导入来源不匹配')
      guard(!keys.has(r.reference), '表格内授权凭据重复')
      keys.add(r.reference)
      const end = new Date(r.rightsUntil + 'T23:59:59.999Z')
      guard(+end > Date.now(), '存在已到期授权')
      if (r.source === 'DIRECT' && r.priceValidUntil)
        guard(
          r.priceValidUntil <= r.rightsUntil &&
            +new Date(r.priceValidUntil + 'T23:59:59.999Z') > Date.now(),
          '报价有效期无效',
        )
      if (r.source === 'X_API') names.push(r.username.replace(/^@/, '').toLowerCase())
      refs.push(digest([r.source, r.reference]))
    }
    guard(names.length === new Set(names).size, '存在重复的 X 账号')
    const proof = digest(['import', a.rows])
    return db().$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(218736)`
        guard(
          !(await tx.creator.count({
            where: { source: source(), OR: [{ sourceRef: { in: refs } }, { username: { in: names } }] },
          })),
          '有已登记的授权编号或账号，请核对',
        )
        if (a.preview) return { proof, count: a.rows.length }
        guard(a.proof === proof, '请重新预览导入内容')
        const codes: string[] = []
        for (const row of a.rows) codes.push((await register(row, tx)).publicId)
        return { codes }
      },
      { timeout: 12000 },
    )
  }
  if (a.kind === 'retention') {
    guard(a.cleaned <= a.checked, '清理条数不能多于检查条数')
    await db().auditEvent.create({
      data: {
        entityType: 'retention',
        entityId: new Date().toISOString().slice(0, 7),
        actor: 'operator',
        action: 'monthly.checked',
        details: { checked: a.checked, cleaned: a.cleaned },
      },
    })
    return { ok: true }
  }
  if (a.kind === 'probe') {
    guard(features().claude, '尚未配置 Claude')
    await externalAllowed()
    await rate('diagnostic', 3, 60)
    await usageContext.run({ kind: 'probe' }, () =>
      complete('product', { text: '一款用于整理项目文档、归纳更新记录的示例应用' }),
    )
    return { ok: true }
  }
  return db().$transaction(async (tx) => {
    let action: string = a.kind
    let entityId = 'site'
    let token: string | undefined
    if (a.kind === 'control') {
      if (a.flag === 'inviteOnly') guard(mode() !== 'x_review', '核验环境不允许注册')
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(218737)`
      await tx.protection.upsert({
        where: { id: 'site' },
        create: { id: 'site', version: 0 },
        update: {},
      })
      const result = await tx.protection.updateMany({
        where: { id: 'site', version: a.version },
        data: { [a.flag]: a.value, version: { increment: 1 } },
      })
      guard(result.count, '保护设置已变化，请刷新', 'VERSION_CONFLICT')
      if (a.value && a.flag === 'freeze') {
        await tx.betaSession.deleteMany()
        await tx.loginFlow.deleteMany({ where: { provider: { not: 'admin' } } })
      }
      action = a.flag + (a.value ? '_on' : '_off')
    } else if (a.kind === 'invite') {
      guard(mode() !== 'x_review', '核验环境不允许邀请')
      token = random()
      entityId = (
        await tx.betaInvite.create({
          data: {
            label: a.label,
            tokenHash: inviteHash(token),
            expiresAt: new Date(Date.now() + 86400000 * a.days),
          },
        })
      ).id
    } else if (a.kind === 'disableMember') {
      const changed = await tx.member.updateMany({
        where: { id: a.id, inviteId: null, provider: { in: ['google', 'x'] }, disabledAt: null },
        data: { disabledAt: new Date() },
      })
      guard(changed.count, '未找到可停用的公开注册账号')
      await tx.betaSession.deleteMany({ where: { memberId: a.id } })
      await tx.mailSubscription.deleteMany({ where: { memberId: a.id } })
      await tx.xSubscription.deleteMany({ where: { campaign: { memberId: a.id } } })
      entityId = a.id
    } else if (a.kind === 'revoke') {
      const invitation = await tx.betaInvite.updateMany({
        where: { id: a.id, revokedAt: null },
        data: { revokedAt: new Date() },
      })
      guard(invitation.count, '邀请不存在或已撤销')
      await tx.member.updateMany({ where: { inviteId: a.id }, data: { disabledAt: new Date() } })
      await tx.betaSession.deleteMany({ where: { member: { inviteId: a.id } } })
      await tx.mailSubscription.deleteMany({ where: { member: { inviteId: a.id } } })
      const members = await tx.member.findMany({ where: { inviteId: a.id }, select: { id: true } })
      await tx.xSubscription.deleteMany({
        where: { campaign: { memberId: { in: members.map((m) => m.id) } } },
      })
      entityId = a.id
    } else {
      guard(
        (
          await tx.feedback.updateMany({
            where: { id: a.id },
            data: { state: a.state, response: a.response },
          })
        ).count,
        '反馈不存在',
      )
      entityId = a.id
    }
    await tx.auditEvent.create({
      data: { entityType: 'security', entityId, actor: 'operator', action, details: {} },
    })
    return { ok: true, token }
  })
}
