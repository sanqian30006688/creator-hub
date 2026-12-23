import { z } from 'zod'
import { niches } from '@/domain/metrics'
import { db } from './db'
import { mode, scope, source } from './config'
import { guard } from './http'

const input = z.strictObject({
  targets: z
    .array(
      z.strictObject({ id: z.string().min(1).max(64), expectedVersion: z.number().int().positive() }),
    )
    .min(1)
    .max(100),
  changes: z
    .strictObject({
      isActive: z.boolean().optional(),
      niche: z.enum(Object.keys(niches) as (keyof typeof niches)[]).optional(),
      primaryLanguage: z.enum(['zh', 'en', 'ja', 'other']).optional(),
    })
    .refine((c) => Object.keys(c).length > 0, '请至少选择一项修改'),
})
export async function batchCreators(raw: unknown) {
  guard(mode() !== 'x_review', '核验环境不能批量修改上架资料', 'SOURCE_NOT_ALLOWED', 403)
  const { targets, changes } = input.parse(raw)
  const ids = targets.map((r) => r.id)
  guard(new Set(ids).size === ids.length, '同一创作者只能选择一次', 'INVALID_INPUT', 422)
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "Creator" WHERE id=ANY(${ids}::text[]) ORDER BY id FOR UPDATE`
    const rows = await tx.creator.findMany({
      where: { id: { in: ids }, source: source(), name: { not: null } },
      select: {
        id: true,
        version: true,
        source: true,
        rights: true,
        rightsUntil: true,
        isActive: true,
        niches: true,
        primaryLanguage: true,
      },
    })
    guard(
      rows.length === ids.length &&
        rows.every((r) => targets.some((t) => t.id === r.id && r.version === t.expectedVersion)),
      '资料已变更，本批未修改，请重新选择',
      'VERSION_CONFLICT',
    )
    const { niche, ...fields } = changes
    if (changes.isActive !== false || niche || changes.primaryLanguage)
      guard(
        rows.every((c) => scope(c, 'display') && (mode() === 'demo' || scope(c, 'commercial'))),
        '部分授权已失效，本批未修改',
        'SOURCE_NOT_ALLOWED',
        403,
      )
    const affected = rows.filter(
      (r) =>
        (changes.isActive !== undefined && changes.isActive !== r.isActive) ||
        (niche && (r.niches.length !== 1 || niche !== r.niches[0])) ||
        (changes.primaryLanguage && changes.primaryLanguage !== r.primaryLanguage),
    )
    if (affected.length) {
      await tx.creator.updateMany({
        where: { id: { in: affected.map((c) => c.id) } },
        data: { ...fields, ...(niche && { niches: [niche] }), version: { increment: 1 } },
      })
      await tx.auditEvent.createMany({
        data: affected.map((c) => ({
          entityType: 'creator',
          entityId: c.id,
          actor: 'operator',
          action: 'batchUpdate',
          details: {
            before: { isActive: c.isActive, niches: c.niches, primaryLanguage: c.primaryLanguage },
            changes,
          },
        })),
      })
    }
    return { updated: affected.length, unchanged: rows.length - affected.length }
  })
}
