import {
  audit,
  day,
  estimate,
  type Sample,
  type Reply,
  type Niche,
  type Language,
} from '@/domain/metrics'
type Persona = {
  lang: Language
  tag: Niche
  style: string
  profile: string
  products: string[]
  works: string[]
  fixed?: number
  level: number
}
export const personas: Record<string, Persona> = {
  C01: {
    lang: 'en',
    tag: 'AI_CODING',
    style: '开发工具实测',
    profile: '习惯用真实的代码改动比较工具。读者多关注代码质量、部署成本和团队协作。',
    products: ['代码审查', 'IDE 插件', '开发者 API'],
    works: ['用同一段代码比较三种审查建议', '小型团队如何减少重复检查', '本地开发环境的配置演示'],
    level: 8,
  },
  C02: {
    lang: 'en',
    tag: 'OPEN_SOURCE_RESEARCH',
    style: '开源项目拆解',
    profile: '从安装到第一个可运行案例逐步演示，适合需要建立技术信任的开源产品。',
    products: ['开源工具', '自托管服务', '开发框架'],
    works: ['从零跑通一个开源项目', '三种自托管方案对比', '维护者的合并请求工作流'],
    fixed: 300,
    level: 9,
  },
  C03: {
    lang: 'en',
    tag: 'AI_AGENTS',
    style: '工作流演示',
    profile: '通过短视频展示多步任务，擅长把研发团队的工具链讲给非工程背景的用户。',
    products: ['智能体', '开发自动化'],
    works: ['自动分配代码审查任务', '让工具协助整理迭代记录', '从任务看板到发布通知'],
    fixed: 200,
    level: 7,
  },
  C04: {
    lang: 'zh',
    tag: 'AI_NEWS_TOOLS',
    style: '新工具速览',
    profile: '关注中文产品更新和轻量教程。近期可用样本有限，建议先了解发帖节奏。',
    products: ['中文应用', '效率插件'],
    works: ['本周新工具速览', '跨端阅读体验'],
    level: 6,
  },
  C05: {
    lang: 'ja',
    tag: 'AI_MEDIA',
    style: '创意影像制作',
    profile: '用分镜与灯光案例展示日语创意工作流，适合有视觉素材的产品。',
    products: ['视频工具', '图像生成'],
    works: ['分镜到短片的完整过程', '配色一致性实验', '创意人像布光'],
    level: 8,
  },
  C06: {
    lang: 'zh',
    tag: 'INDIE_HACKER',
    style: '独立开发日志',
    profile: '记录从想法到发布的产品实践，近期没有可用的曝光增长记录。',
    products: ['网站搭建', '支付工具'],
    works: ['首个原型的开发成本', '独立开发周报', '项目定价复盘'],
    level: 4,
  },
  C07: {
    lang: 'en',
    tag: 'AI_MEDIA',
    style: '视觉创意教程',
    profile: '通过前后效果对比讲清创作流程，读者关注素材质量、生成速度和可控性。',
    products: ['设计软件', '视频生成'],
    works: ['如何让同一个角色跨镜头保持一致', '后期合成中的自动化', '设计草图到产品海报'],
    level: 9,
  },
  C08: {
    lang: 'zh',
    tag: 'PRODUCTIVITY',
    style: '办公提效指南',
    profile: '把办公流程拆成可复现的步骤，擅长模板和轻量自动化。',
    products: ['知识库', '协作文档'],
    works: ['周报生成的准备工作', '知识库整理过程', '会议纪要自动归档'],
    level: 6,
    fixed: 450,
  },
  C09: {
    lang: 'en',
    tag: 'AI_NEWS_TOOLS',
    style: 'AI 产品评测',
    profile: '用日常应用场景比较同类产品，读者重视上手门槛和订阅价值。',
    products: ['AI 搜索', '个人助手'],
    works: ['搜索工具订阅成本对比', '三个个性化助手的体验', '信息整理工具周报'],
    level: 7,
  },
  C10: {
    lang: 'zh',
    tag: 'AI_CODING',
    style: '编程课堂',
    profile: '演示下架场景。',
    products: ['IDE'],
    works: [],
    level: 5,
  },
}
export function fixture(id: string, now: number) {
  const p = personas[id] ?? personas.C04
  // Imported D-prefixed hashes can have an all-digit suffix. They always use the fallback persona.
  const i = Object.hasOwn(personas, id) ? Number(id.slice(1)) : 4
  const length = id === 'C04' ? 4 : id === 'C05' ? 8 : 10
  const unit = [0, 10000, 8000, 15200, 3600, 9000, 0, 24800, 9200, 13400, 7100][i] ?? 5000
  const values = [4, 7, 6, 12, 8, 9, 14, 11, 16, 13]
    .map((mult, k) =>
      Math.round((unit * (i % 2 || k < 3 ? mult : [16, 9, 13, 8, 14, 11, 12, 4, 6, 7][k])) / 10),
    )
    .slice(0, length)
  if (i === 2) values.splice(0, 10, 9800, 6600, 7000, 10400, 7600, 4900, 10000, 8400, 11500, 5800)
  const count = length + (i === 1 ? 3 : i === 7 ? 2 : i % 3)
  const samples: Sample[] = Array.from({ length: count }, (_, k) => {
    const views = values[k] ?? 25000
    return {
      id: id + '-p' + k,
      date: now - day * (3 + 2 * k),
      metricsAt: now,
      original: true,
      visible: true,
      pinned: i === 7 && k === length + 1,
      bait: i === 7 ? k === length : i === 1 && k === length + 2,
      promo: k >= length && !(i === 1 && k === length + 2),
      views,
      likes: Math.round(views * 0.035),
      replies: Math.round(views * 0.003),
      shares: Math.round(views * 0.005),
      saves: Math.round(views * (i === 1 ? 0.01 : 0.006)),
    }
  })
  const replyCount = i === 5 ? 9 : i === 1 ? 10 : 20
  const replies: Reply[] = Array.from({ length: replyCount }, (_, k) => ({
    postId: samples[k % 2].id,
    quality: k < Math.floor((replyCount * p.level) / 10) ? 'H' : k % 2 && i !== 1 ? 'M' : 'L',
  }))
  const sampledAt = now - (i === 8 ? 15 : 1) * day
  const metrics = audit(samples, replies, now, sampledAt)
  return { p, samples, replies, metrics, sampledAt, estimated: estimate(metrics, [p.tag]) }
}
