export const niches = {
  TECH: '科技数码',
  LIFESTYLE: '家居生活',
  GAMES: '游戏电竞',
  BUSINESS: '商业职场',
  FASHION: '时尚美妆',
  FOOD: '美食餐饮',
  TRAVEL: '旅行户外',
  SPORTS: '运动健身',
  ART: '艺术设计',
  CULTURE: '影视音乐',
  PHOTO: '摄影视频',
  LEARNING: '教育科普',
  FINANCE: '财经金融',
  AUTO: '汽车出行',
  PETS: '宠物生活',
  FAMILY: '母婴亲子',
  BOOKS: '人文阅读',
  WEB3: '区块链',
  AI_CODING: 'AI 编程',
  OPEN_SOURCE_RESEARCH: '开源研究',
  AI_MEDIA: 'AI 影像',
  AI_AGENTS: 'AI 智能体',
  AI_NEWS_TOOLS: 'AI 资讯',
  INDIE_HACKER: '独立开发',
  PRODUCTIVITY: '效率工具',
  OTHER: '其他领域',
}
export type Niche = keyof typeof niches
export const languages = { en: '英文', zh: '中文', ja: '日文', other: '其他' }
export type Language = keyof typeof languages
export const day = 86400000
export type Sample = {
  id: string
  date: number
  metricsAt: number | null
  original: boolean
  visible: boolean
  pinned: boolean
  bait: boolean | null
  promo: boolean | null
  views: number | null
  likes: number | null
  replies: number | null
  shares: number | null
  saves: number | null
}
export type Reply = { postId: string; quality: 'H' | 'M' | 'L' }
export function median(input: number[]) {
  const values = [...input].sort((a, b) => a - b)
  if (values.length < 5) return null
  const i = Math.floor(values.length / 2)
  return values.length % 2 ? values[i] : Math.round((values[i - 1] + values[i]) / 2)
}
export function score(replies: Reply[]) {
  if (replies.length < 10) return null
  return Math.round(
    (50 * replies.reduce((n, r) => n + { H: 2, M: 1, L: 0 }[r.quality], 0)) / replies.length,
  )
}
export function audit(samples: Sample[], replies: Reply[], asOf: number, sampledAt: number | null) {
  const observed = samples
    .filter(
      (p) =>
        p.visible &&
        p.original &&
        !p.pinned &&
        p.date >= asOf - 90 * day &&
        p.date <= asOf - 2 * day &&
        p.metricsAt !== null &&
        p.metricsAt >= p.date + 2 * day &&
        p.metricsAt <= asOf &&
        p.bait !== null &&
        p.promo !== null,
    )
    .sort((a, b) => b.date - a.date)
    .slice(0, 30)
  const regular = observed.filter((p) => !p.bait && !p.promo && p.views !== null)
  const views = regular.map((p) => p.views!)
  const density = (key: 'promo' | 'bait') =>
    observed.length ? observed.filter((p) => p[key]).length / observed.length : null
  function ratio(keys: ('saves' | 'likes' | 'shares' | 'replies')[]) {
    const rows = regular.filter((p) => keys.every((k) => p[k] !== null))
    const divisor = rows.reduce((v, p) => v + p.views!, 0)
    return {
      count: rows.length,
      value: divisor
        ? rows.reduce((v, p) => v + keys.reduce((n, k) => n + p[k]!, 0), 0) / divisor
        : null,
    }
  }
  const saves = ratio(['saves']),
    actions = ratio(['likes', 'shares', 'saves', 'replies'])
  const fresh = sampledAt !== null && sampledAt <= asOf && asOf - sampledAt <= 14 * day
  const usable = fresh ? replies.filter((r) => regular.some((p) => p.id === r.postId)) : []
  return {
    trueMedianViews: median(views),
    viewSampleSize: views.length,
    observedCount: observed.length,
    bookmarkRate: saves.value,
    bookmarkCount: saves.count,
    engagementRate: actions.value,
    engagementCount: actions.count,
    adDensityRatio: density('promo'),
    baitTweetRatio: density('bait'),
    realEngagementScore: score(usable),
    replySampleSize: usable.length,
    high: usable.filter((r) => r.quality === 'H').length,
    low: usable.filter((r) => r.quality === 'L').length,
    trend: views
      .slice(0, 12)
      .reverse()
      .map((n) => Math.round(n / 500) * 500),
  }
}
export type Metrics = ReturnType<typeof audit>
export const pricePolicy = 'price-v2'
export type Price = { source: 'ESTIMATED' | 'PUBLIC'; minUsd: number; maxUsd: number }
export function estimate(
  m: Pick<
    Metrics,
    'trueMedianViews' | 'viewSampleSize' | 'realEngagementScore' | 'bookmarkRate' | 'bookmarkCount'
  >,
  tags: Niche[],
): Price | null {
  if (m.trueMedianViews === null || m.trueMedianViews <= 0 || m.viewSampleSize < 10 || !tags.length)
    return null
  const cpm = tags.some((t) => t === 'AI_CODING' || t === 'OPEN_SOURCE_RESEARCH') ? 35 : 18
  const s = m.realEngagementScore
  let tenths = s === null ? 10 : s > 75 ? 12 : s < 45 ? 7 : 10
  if (m.bookmarkRate !== null && m.bookmarkCount >= 10)
    tenths += m.bookmarkRate >= 0.01 ? 1 : m.bookmarkRate < 0.002 ? -1 : 0
  const base = m.trueMedianViews * cpm * Math.min(15, Math.max(6, tenths))
  const minUsd = Math.round((base * 85) / 1000000)
  if (minUsd < 1) return null
  return {
    source: 'ESTIMATED',
    minUsd,
    maxUsd: Math.round((base * 125) / 1000000),
  }
}
export function quote(
  fixed: number | null,
  until: number | null,
  asOf: number,
  estimated: Price | null,
): Price | null {
  return fixed && (!until || until > asOf)
    ? { source: 'PUBLIC', minUsd: fixed, maxUsd: fixed }
    : estimated
}
export function formatMoney(n: number) {
  return '$' + n.toLocaleString('en-US')
}
export function range(p: Pick<Price, 'minUsd' | 'maxUsd'> | null) {
  return !p
    ? '待询价'
    : p.minUsd === p.maxUsd
      ? formatMoney(p.minUsd)
      : formatMoney(p.minUsd) + ' – ' + formatMoney(p.maxUsd)
}
export function percent(value: number | null) {
  return value === null ? '—' : (value * 100).toFixed(2) + '%'
}
