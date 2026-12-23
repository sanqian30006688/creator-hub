import type { Admission } from '@/domain/admission'
import { niches } from '@/domain/metrics'
import { z } from 'zod'
import {
  dateOf,
  day,
  quote,
  minimum,
  type Offer,
  type Currency,
  type Stage,
  type Action,
  type Role,
} from '@/domain/deals'
export const focusOrder = z
  .string()
  .regex(/^XS-S[A-F0-9]{12}$/)
  .optional()
const id = z.string().min(1).max(80)
const version = z.number().int().positive()
const date = z.iso.date()
const denomination = {
  currency: z.enum(['CNY', 'USD']),
  format: z.enum(['POST', 'THREAD', 'VIDEO']),
}
const cents = z.number().int().min(1).max(99_999_999)
const preset = z
  .strictObject({ ...denomination, net: cents })
  .refine((o) => !!quote(o.currency, o.net), '请检查期望到手金额及品牌应付总额')
export const offers = z
  .array(preset)
  .min(1)
  .max(6)
  .refine(
    (rows) => new Set(rows.map((o) => o.currency + o.format)).size === rows.length,
    '同一币种和形式只能设一个报价',
  )
// Read-only compatibility for v1 listings. Keep the creator's original
// compensation when quoting a NEW booking. Existing orders use frozen amounts.
const legacyOffer = z
  .strictObject({ ...denomination, gross: cents })
  .transform(({ currency, format, gross }) => ({
    currency,
    format,
    net: gross - Math.max(minimum[currency], Math.round(gross / 5)),
  }))
export const storedOffers = z.union([offers, z.array(legacyOffer).pipe(offers)])
// Store profiles historically used the shorter label for AI agents.
export const topics = Object.values(niches).map((name) => (name === 'AI 智能体' ? '智能体' : name))
export const storeTopic = z.enum(topics)
export const discovery = z.strictObject({
  store: z
    .string()
    .regex(/^[a-z0-9_-]{1,40}$/i)
    .optional(),
  topic: storeTopic.optional(),
  keyword: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[\p{L}\p{N}\p{M} .+&-]+$/u, '请输入领域或简介中的关键词')
    .optional(),
})
export type Discovery = z.infer<typeof discovery>
const note = z.string().trim().min(3).max(1500)
const order = { id, version }
export const platformTerms = 'platform-v2' as const
const terms = z.literal(platformTerms, { error: '请先确认平台交易规则' })
const sampleUrl = z
  .string()
  .trim()
  .max(512)
  .transform((value, ctx) => {
    const match =
      /^https:\/\/(?:www\.)?x\.com\/([a-z0-9_]{1,15})\/status\/([1-9]\d{0,19})\/?(?:\?[^#\s]*)?$/i.exec(
        value,
      )
    if (!match) {
      ctx.addIssue({ code: 'custom', message: '请提交本人公开 X 帖子链接' })
      return z.NEVER
    }
    return 'https://x.com/' + match[1].toLowerCase() + '/status/' + match[2]
  })
export const profile = z
  .strictObject({
    action: z.literal('list'),
    terms,
    version: z.number().int().nonnegative(),
    handle: z
      .string()
      .trim()
      .regex(/^@?[a-zA-Z0-9_]{1,15}$/, '请填写有效的 X 用户名')
      .transform((v) => v.replace(/^@/, '').toLowerCase()),
    sampleUrl,
    intro: z
      .string()
      .trim()
      .min(6)
      .max(180)
      .refine((v) => !/@|https?:|www\.|\d{7,}/i.test(v), '简介请勿包含账号、联系方式或外链'),
    topics: storeTopic,
    availableOn: date,
    through: date,
    offers,
    consent: z.literal(true),
  })
  .refine(
    (p) => p.sampleUrl.startsWith('https://x.com/' + p.handle + '/status/'),
    '代表作必须来自本人 X 账号',
  )
  .refine(
    (p) =>
      p.availableOn <= p.through && p.through >= dateOf() && p.through <= dateOf(Date.now() + 90 * day),
    '档期需包含有效日期，并在未来 90 天内结束',
  )
export const storeBooking = z.strictObject({
  storeId: id,
  offer: preset,
  expectedGross: cents,
  terms: z.literal('managed-v1'),
})
export const placement = z.strictObject({
  action: z.literal('place'),
  terms,
  requestKey: z.uuid(),
  storeId: id,
  version,
  offer: preset,
  expectedGross: cents,
  brand: z.string().trim().min(1).max(80),
  brief: z.string().trim().min(10).max(1800),
  scheduled: date,
  simulation: z.literal(true),
})
export const userAction = z.discriminatedUnion('action', [
  profile,
  placement,
  z.strictObject({ action: z.literal('pause'), version }),
  z.strictObject({ ...order, action: z.literal('accept'), terms }),
  z.strictObject({ ...order, action: z.enum(['approve', 'cancel']) }),
  z.strictObject({
    ...order,
    action: z.enum(['decline', 'revise', 'first', 'report', 'finish', 'open', 'reply', 'appeal']),
    note,
  }),
  z.strictObject({ ...order, action: z.literal('submit'), note: z.string().trim().min(5).max(4000) }),
  z.strictObject({
    ...order,
    action: z.literal('publish'),
    note: z
      .string()
      .trim()
      .regex(
        /^https:\/\/(?:www\.)?x\.com\/[a-zA-Z0-9_]{1,15}\/status\/[1-9]\d{0,19}$/i,
        '请提交本人 X 帖子链接，不含查询参数',
      ),
  }),
])
export const reviewAction = z.discriminatedUnion('action', [
  z.strictObject({
    ...order,
    action: z.literal('approveStore'),
    checked: z.literal(true),
    recentOriginal: z.literal(true).optional(),
  }),
  z.strictObject({
    ...order,
    action: z.literal('returnStore'),
    note: z.string().trim().min(4).max(300),
  }),
])
export type ReviewAction = z.infer<typeof reviewAction>
export const adminAction = z.discriminatedUnion('action', [
  z.strictObject({
    ...order,
    action: z.literal('propose'),
    rate: z.union([z.literal(0), z.literal(30), z.literal(80), z.literal(100)]),
    note,
  }),
  z.strictObject({ ...order, action: z.literal('resolve'), note }),
])
export type Profile = z.infer<typeof profile>
export type Placement = z.infer<typeof placement>
export type OrderAction =
  | Exclude<z.infer<typeof userAction>, Profile | Placement | { action: 'pause' }>
  | z.infer<typeof adminAction>
export type Listing = {
  own?: boolean
  id: string
  version: number
  intro: string
  topics: string
  offers: Offer[]
  availableOn: string
  through: string
  booked: string[]
}
export const reviewStatus = z.enum(['pending', 'approved', 'returned'])
export type Store = Listing & {
  handle: string
  listed: boolean
  sampleUrl: string | null
  reviewStatus: z.infer<typeof reviewStatus>
  reviewNote: string | null
  appliedOn: string
  screening?: 'verified' | 'existing' | 'missing'
}
export type ReviewPage = { items: Store[]; total: number; pages: number; page: number; pending: number }
export type Deal = {
  id: string
  orderNo: string
  version: number
  storeId: string
  brand: string
  brief: string
  scheduled: string
  format: Offer['format']
  currency: Currency
  gross: number
  fee: number
  paid: number
  refunded: number
  stage: Stage
  publishedAt: string | null
  draft: string | null
  link: string | null
  updatedAt: string
  openedAt: string | null
  rate: number | null
  caseBy: string | null
  reply: string | null
  challenged: boolean
  events: { action: Action; actor: Role; note: string; paidDelta: number; refund: number; at: string }[]
}
export type Desk = {
  liveRequests?: boolean
  collaborations?: {
    payout?: { sentUsd: number; pending: boolean; blocked: boolean }
    brand: string
    when: string
    format: string
    status: string
    step: string
    short: string
  }[]
  stripeRecipient?: {
    publicId: string
    profile: string
    started: boolean
    ready: boolean
    globalCountry?: string | null
  }
  csrf: string
  demo: boolean
  canList: boolean
  admission?: Admission
  pricingTier?: number
  verifiedHandle?: string | null
  store: Store | null
  listings: Listing[]
  marketMessage?: string
  orders: Deal[]
  totals: { currency: Currency; paid: number; due: number; frozen: number }[]
  page: number
  pages: number
  orderPage: number
  orderPages: number
}
