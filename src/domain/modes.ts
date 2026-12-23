export type Mode = 'demo' | 'direct' | 'x_review'
export const modeTitle = { demo: '演示模式', direct: '授权资料', x_review: 'X 数据核验' }
export const sourceFor = { demo: 'DEMO', direct: 'DIRECT', x_review: 'X_API' } as const
export type Features = { mode: Mode; web: boolean; claude: boolean; x: boolean; liveOrders: boolean }
export type Provider = 'X' | 'CLAUDE'
export type Status = Features & {
  managedStripe?: boolean
  providers: {
    id: Provider
    configured: boolean
    enabled: boolean
    cap: number
    spent: number
    reserved: number
  }[]
}
export const demo: Features = { mode: 'demo', web: false, claude: false, x: false, liveOrders: false }
export const styles = [
  '实操教程',
  '深度测评',
  '技术拆解',
  '视频演示',
  '行业观察',
  '产品推荐',
  '开发日志',
  '生活记录',
  '探店体验',
  '剧情短片',
  '知识科普',
  '赛事解说',
  '穿搭分享',
  '旅行攻略',
  '摄影作品',
  '创意图文',
  '其他形式',
] as const
