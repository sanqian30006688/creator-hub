import { niches, type Niche } from '@/domain/metrics'
import { z } from 'zod'

const ref = z.string().min(1).max(40)
const line = z.string().trim().min(1).max(200)
const niche = z.enum(Object.keys(niches) as [Niche, ...Niche[]])
const form = z.enum(['POST', 'THREAD', 'VIDEO'])
export const ContentAudit = z.strictObject({
  posts: z
    .array(
      z.strictObject({
        id: ref,
        baitQuote: line.nullable(),
        promoQuote: line.nullable(),
      }),
    )
    .max(30),
  niches: z.array(niche).max(3),
  contentStyle: line.nullable(),
  bestForProducts: z.array(line).max(4),
  audienceSummary: line.nullable(),
})
export const ReplyAudit = z.strictObject({
  replies: z
    .array(
      z.strictObject({
        id: ref,
        evidence: line,
        quality: z.enum(['H', 'M', 'L']),
      }),
    )
    .max(50),
})
export const Product = z.strictObject({
  summary: z.string().trim().min(1).max(600),
  sellingPoints: z.array(line).min(1).max(5),
  niches: z.array(niche).max(3),
})
export const Ranking = z.strictObject({
  ranked: z
    .array(
      z.strictObject({
        id: ref,
        reason: line,
        format: form,
      }),
    )
    .max(10),
})
export const Assets = z.strictObject({
  referenceId: ref.nullable(),
  dm: z.string().trim().min(1).max(600),
  hooks: z.array(line).length(3),
  mustInclude: z.array(line).min(1).max(5),
  trackingLink: z.literal('{{TRACKING_URL}}'),
})
