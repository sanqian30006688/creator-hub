export const statuses = {
  PENDING: '待接单',
  QUOTING: '核价中',
  PAID: '已核款',
  LIVE: '投放中',
  COMPLETED: '已完成',
  CANCELLED: '已取消',
}
export const steps = {
  SELECTED: '已选中',
  CONTACTED: '已联系',
  CONFIRMED: '已确认',
  PUBLISHED: '已发布',
  VERIFIED: '已核验',
  DROPPED: '已移除',
}
export const formats = { POST: '单帖', THREAD: '长帖', VIDEO: '录屏视频' }
export const operations = {
  finance: '结算记录',
  claim: '接单',
  quote: '记录报价',
  pay: '模拟核款',
  finish: '完成订单',
  cancel: '取消订单',
  pause: '暂停履约',
  resume: '恢复履约',
  refund: '模拟退款关闭',
  contact: '登记首次邀约',
  followUp: '记录跟进',
  schedule: '更新排期',
  confirm: '确认合作',
  drop: '移除合作',
  publish: '录入发布链接',
  verify: '核验完成',
  report: '更新投放报告',
  rotateCode: '补发查询码',
  edit: '保存素材',
  generate: '生成素材',
  PENDING: '提交需求',
}
export type OrderState = keyof typeof statuses
export type Step = keyof typeof steps
export function available(status: OrderState, hold: boolean) {
  if (hold) return ['resume', 'refund']
  switch (status) {
    case 'PENDING':
      return ['claim', 'cancel']
    case 'QUOTING':
      return ['quote', 'pay', 'cancel', 'generate']
    case 'PAID':
      return ['pause', 'generate']
    case 'LIVE':
      return ['finish', 'pause', 'generate']
    default:
      return []
  }
}
export function itemActions(s: OrderState, d: Step) {
  if ((s === 'LIVE' || s === 'COMPLETED') && d === 'VERIFIED') return ['report']
  if (s === 'QUOTING') {
    if (d === 'SELECTED') return ['contact', 'drop']
    if (d === 'CONTACTED') return ['followUp', 'confirm', 'drop']
    if (d === 'CONFIRMED') return ['schedule', 'drop']
  }
  if (s === 'PAID' || s === 'LIVE') {
    if (d === 'CONFIRMED') return ['schedule', 'publish']
    if (d === 'PUBLISHED') return ['verify']
  }
  return []
}
