import { storeBooking } from './deals'
import { z } from 'zod'
import { niches, languages } from '@/domain/metrics'
const tag = z.enum(Object.keys(niches) as [keyof typeof niches, ...(keyof typeof niches)[]])
const lang = z.enum(Object.keys(languages) as [string, ...string[]])
const id = z.string().regex(/^[a-zA-Z0-9_-]{1,50}$/)
export const money = z.number().int().min(1).max(1000000)
const product = {
  productUrl: z
    .string()
    .trim()
    .max(2048)
    .url()
    .refine((s) => {
      try {
        const u = new URL(s)
        return (
          u.protocol === 'https:' &&
          !u.port &&
          !u.username &&
          !u.password &&
          /^[a-z0-9.-]+\.[a-z]{2,}$/i.test(u.hostname) &&
          !/\.(local|localhost|internal|lan)$/i.test(u.hostname)
        )
      } catch {
        return false
      }
    }, '请使用公开 HTTPS 网址')
    .optional(),
  description: z.string().trim().min(10, '合作简介至少写 10 个字').max(2000).optional(),
}
const hasProduct = (s: { productUrl?: string; description?: string }) =>
  !!s.productUrl || !!s.description
export const matchRequest = z
  .strictObject({
    ...product,
    budgetUsd: money,
    cartIds: z.array(id).max(20).default([]),
    lang: lang.optional(),
    niches: z.array(tag).optional(),
  })
  .refine(hasProduct, '请填写简介或官网')
export const orderRequest = z
  .strictObject({
    ...product,
    booking: storeBooking.optional(),
    brandName: z.string().trim().min(1).max(80),
    targetBudgetUsd: money,
    contactEmail: z.string().trim().email().max(254),
    contactTwitter: z
      .string()
      .trim()
      .regex(/^@?\w{1,15}$/)
      .optional(),
    launchDate: z.iso
      .date()
      .refine((d) => d >= new Date().toISOString().slice(0, 10), '日期不能早于今天')
      .optional(),
    matchId: id.optional(),
    acceptManualQuote: z.boolean().default(false),
    items: z
      .array(z.strictObject({ publicId: id, version: z.number().int().positive() }))
      .min(1)
      .max(20)
      .refine((a) => new Set(a.map((i) => i.publicId)).size === a.length, '请移除重复创作者'),
  })
  .refine(hasProduct, '请填写简介或官网')
export const filters = z
  .strictObject({
    niche: z.array(tag).optional(),
    lang: lang.optional(),
    minViews: z.coerce.number().int().nonnegative().optional(),
    minScore: z.coerce.number().int().min(0).max(100).optional(),
    minPrice: z.coerce.number().int().positive().optional(),
    maxPrice: z.coerce.number().int().positive().optional(),
    sort: z.enum(['score', 'views', 'value']).default('score'),
    ids: z
      .string()
      .transform((s) => s.split(','))
      .pipe(z.array(id).max(20))
      .optional(),
    page: z.coerce.number().int().positive().default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(20),
  })
  .refine((q) => !q.minPrice || !q.maxPrice || q.minPrice <= q.maxPrice, '最低价不能超过最高价')
export type OrderInput = z.infer<typeof orderRequest>
export type MatchInput = z.infer<typeof matchRequest>
