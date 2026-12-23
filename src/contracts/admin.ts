import type { readOrder } from '@/server/orders'
export type Jsonify<T> = T extends Date
  ? string
  : T extends object
    ? { [K in keyof T]: Jsonify<T[K]> }
    : T
export type AdminOrder = Jsonify<Awaited<ReturnType<typeof readOrder>>>
export type Overview = Awaited<ReturnType<typeof import('@/server/operations').overview>>
export type AdminCreator = {
  id: string
  publicId: string
  name: string | null
  rightsUntil: string | null
  priceValidUntil: string | null
  allowModel: boolean
  morePages: boolean
  reference: string | null
  bio: string | null
  lastSyncedAt: string | null
  postCount: number
  trueMedianViews: number | null
  realEngagementScore: number | null
  contentStyle: string | null
  isActive: boolean
  version: number
  primaryLanguage: string
  verifiedPriceUsd: number | null
  publicPriceUsd: number | null
  niches: string[]
  lastAnalyzedAt: string | null
}
