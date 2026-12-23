import { type Card, type Ranked, suggest } from '@/domain/catalog'
import { niches } from '@/domain/metrics'
import type { MatchInput } from '@/contracts/http'
import { Assets, Ranking } from '@/contracts/ai'
export function mockMatch(input: MatchInput, cards: Card[]) {
  const summary = input.description || '演示用 AI 开发工具（没有读取外部网页）'
  const cart = cards.filter((c) => input.cartIds.includes(c.publicId))
  const groups: [RegExp, string[]][] = [
    [/代码|开源|代码审查|coding|developer|IDE|git|code/i, ['C01', 'C02', 'C03']],
    [/视频|设计|影像|画|图像|video|image|design/i, ['C07', 'C05', 'C09']],
    [/办公|效率|知识|协作|文档|会议|自动化|效率|office/i, ['C08', 'C03', 'C09']],
    [/智能体|agent/i, ['C03', 'C01', 'C09']],
    [/资讯|搜索|search/i, ['C09', 'C04', 'C08']],
  ]
  const order = groups.find(([r]) => r.test(summary))?.[1]
  const pool = cards.filter(
    (c) =>
      c.price &&
      c.price.minUsd <= input.budgetUsd &&
      (!input.lang || input.lang === c.lang) &&
      (!input.niches?.length || input.niches.some((n) => c.niches.includes(n))),
  )
  const candidates = order
    ? [...order.flatMap((id) => pool.filter((c) => c.publicId === id)), ...pool.filter((c) => c.store)]
    : [...pool].sort((a, b) => Number(!!b.store) - Number(!!a.store))
  const ranked: Ranked[] = candidates.slice(0, 10).map((creator) => ({
    creator,
    reason:
      creator.publicId === 'C01'
        ? '擅长在真实合并请求中对比审查结果，能直观展示开发工具如何减少重复检查。'
        : creator.publicId === 'C02'
          ? '可以用开源项目的安装与首次运行教程，帮助维护者评估接入成本。'
          : '擅长' +
            creator.style +
            '，可通过「' +
            (creator.works[0] || creator.style) +
            '」类选题展示产品的实际用途。',
    format: creator.store
      ? creator.store.rates[0].format
      : creator.publicId === 'C03' || creator.niches.includes('AI_MEDIA')
        ? 'VIDEO'
        : creator.publicId === 'C02'
          ? 'THREAD'
          : 'POST',
  }))
  Ranking.parse({
    ranked: ranked.map(({ creator, reason, format }) => ({ id: creator.publicId, reason, format })),
  })
  return {
    product: {
      summary,
      sellingPoints: [...new Set(ranked.flatMap((r) => r.creator.niches.map((n) => niches[n])))],
    },
    ranked,
    ...suggest(
      input.budgetUsd,
      cart,
      ranked.map((r) => r.creator),
    ),
    mode: 'demo' as const,
    warnings: input.productUrl ? ['演示模式不会打开网址，填写简介可让推荐更贴近产品。'] : [],
  }
}
export function draft(c: Card, brand: string, summary: string) {
  const topic = c.works[0] || c.style
  const text =
    c.lang === 'zh'
      ? `你好，我们是 ${brand}。你对「${topic}」的讲解很适合这个产品，想邀请你试用后分享自己的体验。请问近期档期和合作报价如何？`
      : `Hi! I’m with ${brand}. Your ${c.niches.includes('AI_MEDIA') ? 'visual walkthroughs' : 'practical guides'} look like a good fit for our new product. Would you be open to trying it and sharing an independent review? What are your rates and availability?`
  return Assets.parse({
    dm: text,
    referenceId: null,
    hooks: [
      '用「' + topic + '」的场景展示实际使用过程',
      '从' + (c.products[0] || '首次使用') + '入手，对比使用前后的步骤',
      '演示一个常见问题和解决方法',
    ],
    mustInclude: [summary.slice(0, 180), '说明商业合作关系并开启适用的付费合作披露。'],
    trackingLink: '{{TRACKING_URL}}',
  })
}
