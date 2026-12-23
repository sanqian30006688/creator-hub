import { complete, redacted } from '@/adapters/claude'
import { readProduct } from '@/adapters/web'
import type { MatchInput } from '@/contracts/http'
import type { Features } from '@/domain/modes'
import { distinctCreators, suggest, type Card, type Ranked, type Match } from '@/domain/catalog'
import { niches, type Niche } from '@/domain/metrics'
import { catalog } from './catalog'
import { formats } from '@/domain/deals'
import { db } from './db'
import { scope } from './config'
import { guard, Problem } from './http'

const keywords: Partial<Record<Niche, RegExp>> = {
  TECH: /数码|硬件|耳机|手机|相机|gadgets?|hardware|smartphone/i,
  LIFESTYLE: /家居|生活方式|日用|收纳|lifestyle|home decor/i,
  GAMES: /电竞|游戏|主机|gaming|games?\b|esports?/i,
  BUSINESS: /商业|品牌营销|职场|人力资源|business|career|marketing/i,
  FASHION: /穿搭|潮流|美妆|美肤|护肤|时尚|beauty|fashion|skincare/i,
  FOOD: /美食|探店|餐饮|咖啡|菜谱|烘焙|food|restaurant|coffee|cooking/i,
  TRAVEL: /旅行|旅游|酒店|户外|露营|徒步|出行|travel|hiking|camping|hotels?/i,
  SPORTS: /健身|运动|足球|篮球|瑜伽|体育|sports?|fitness|workout|running/i,
  ART: /创意|设计|插画|绘画|艺术|design|illustration|\bart\b/i,
  CULTURE: /电影|影视|音乐|演出|娱乐|综艺|电影节|movies?|films?|music|entertainment/i,
  PHOTO: /摄影|影像|拍摄|剪辑|视频|照片|vlog|photo|video/i,
  LEARNING: /教育|学习|科普|课程|培训|英语|education|learn|teaching|science/i,
  FINANCE: /财经|金融|投资|理财|经济|finance|banking|investing/i,
  AUTO: /汽车|电动车|骑行|摩托|automotive|cycling|mobility/i,
  PETS: /宠物|猫粮|狗粮|养猫|养狗|pets?\b/i,
  FAMILY: /母婴|育儿|亲子|婴儿|baby|parenting|family/i,
  BOOKS: /阅读|读书|历史|写作|图书|文化|books?|history|reading|writing/i,
  WEB3: /区块链|链上|加密货币|web3|blockchain|crypto/i,
  AI_CODING: /开发工具|编程|代码|\b(ide|coding|code|developer)\b/i,
  OPEN_SOURCE_RESEARCH: /开源|科研|论文|open.source|research/i,
  AI_MEDIA:
    /文生图|文生视频|生成式影像|AI\s*(?:视频|图像|绘画|影像|音乐|image|video)|midjourney|stable diffusion/i,
  AI_AGENTS: /智能体|代理|agent/i,
  AI_NEWS_TOOLS: /AI\s*(?:资讯|工具|搜索|news|tools?)|人工智能/i,
  INDIE_HACKER: /独立开发|创业|出海|indie|startup/i,
  PRODUCTIVITY: /效率|文档|自动化|办公|会议|协作|productivity|automation/i,
}
export function candidates(input: MatchInput, cards: Card[], tags: Niche[]) {
  const hits = (c: Card) => c.niches.filter((n) => tags.includes(n))
  const topicsInIntro = (c: Card) =>
    c.store ? tags.filter((tag) => keywords[tag]?.test(c.profile)).length : 0
  return distinctCreators(
    cards.filter(
      (c) =>
        c.price &&
        c.price.minUsd <= input.budgetUsd &&
        (!input.lang || input.lang === c.lang) &&
        (!input.niches?.length || input.niches.some((n) => c.niches.includes(n))),
    ),
  )
    .sort(
      (a, b) =>
        hits(b).length - hits(a).length ||
        topicsInIntro(b) - topicsInIntro(a) ||
        (b.realEngagementScore ?? -1) - (a.realEngagementScore ?? -1) ||
        (b.trueMedianViews ?? -1) - (a.trueMedianViews ?? -1) ||
        a.publicId.localeCompare(b.publicId),
    )
    .slice(0, 40)
    .map((creator): Ranked => ({
      creator,
      format: creator.store
        ? creator.store.rates[0].format
        : creator.niches.some((n) => n === 'AI_MEDIA' || n === 'PHOTO')
          ? 'VIDEO'
          : 'POST',
      reason:
        (hits(creator).length
          ? '匹配' +
            hits(creator)
              .map((n) => niches[n])
              .join('、') +
            '赛道'
          : '单人报价在预算内') +
        '，可合作形式为' +
        (creator.store
          ? [
              ...new Set(
                creator.store.rates
                  .filter((r) => r.usd <= input.budgetUsd)
                  .map((r) => formats[r.format]),
              ),
            ].join('、')
          : creator.style) +
        '。',
    }))
}
export async function selectDirect(
  input: MatchInput,
  cards: Card[],
  f: Features,
  model = complete,
  viewerId?: string,
): Promise<Omit<Match, 'matchId'>> {
  let text = input.description
  if (!text && input.productUrl && f.web)
    text = await readProduct(input.productUrl).catch(() => undefined)
  guard(text, '请补充至少 10 个字的合作简介，当前无法从官网提取内容', 'DESCRIPTION_REQUIRED', 422)
  text = redacted(text)
  const warnings: string[] = []
  let product = {
    summary: text.slice(0, 600),
    sellingPoints: [] as string[],
    niches: (Object.keys(keywords) as Niche[]).filter((n) => keywords[n]?.test(text)).slice(0, 3),
  }
  let ranked = candidates(input, cards, product.niches),
    mode: Match['mode'] = 'rules'
  if (f.claude && ranked.length) {
    try {
      product = await model('product', { text })
      ranked = candidates(input, cards, product.niches)
      const grants = await db().creator.findMany({
        where: {
          publicId: { in: ranked.filter((r) => !r.creator.store).map((r) => r.creator.publicId) },
          source: 'DIRECT',
          isActive: true,
        },
      })
      const pool = ranked.filter(
        (r) =>
          !r.creator.store &&
          grants.some(
            (c) =>
              c.publicId === r.creator.publicId &&
              c.version === r.creator.version &&
              scope(c, 'model') &&
              scope(c, 'display'),
          ),
      )
      if (pool.length) {
        const options = pool.map(({ creator: c }, i) => ({
          id: 'k' + i,
          style: c.style,
          lang: c.lang,
          niches: c.niches,
        }))
        const result = await model('ranking', { product, options })
        const seen = new Set<string>()
        const ai = result.ranked.map(({ id, reason, format }) => {
          const row = pool[options.findIndex((o) => o.id === id)]
          if (!row || seen.has(id) || redacted(reason) !== reason || /[$￥]/.test(reason))
            throw Error('推荐依据无效')
          seen.add(id)
          return { creator: row.creator, reason, format }
        })
        if (ai.length) {
          // Keep creators who opted out of model processing in their original positions.
          const ordered = [...ai, ...pool.filter((_, i) => !seen.has('k' + i))]
          ranked = ranked.map((r) => (pool.includes(r) ? ordered.shift()! : r))
          mode = 'claude'
        }
      }
    } catch (error) {
      warnings.push(
        error instanceof Problem && error.code === 'BUDGET_PAUSED'
          ? '今日模型额度不足，已按筛选条件排序。'
          : '模型分析未完成，已按筛选条件排序。',
      )
    }
  }
  ranked = ranked.slice(0, 10)
  // Re-check consent, review state and availability after any external product call.
  const active = await catalog([...ranked.map((r) => r.creator.publicId), ...input.cartIds], viewerId)
  const current = (card: Card) =>
    active.some(
      (c) => c.version === card.version && c.publicId === card.publicId && !!c.own === !!card.own,
    )
  ranked = ranked.filter((r) => current(r.creator))
  const cart = cards.filter((c) => input.cartIds.includes(c.publicId))
  guard(cart.every(current), '选择已变化，请先更新投放车', 'CART_CHANGED')
  let emptyReason: Match['emptyReason']
  if (!cards.length) emptyReason = 'NO_CREATORS'
  else if (!cards.some((c) => c.price)) emptyReason = 'NO_PRICES'
  return {
    mode,
    emptyReason,
    warnings,
    product,
    ranked,
    ...suggest(
      input.budgetUsd,
      cart,
      ranked.map((r) => r.creator),
    ),
  }
}
