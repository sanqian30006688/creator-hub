export const storeAlias = (id: string) => '达人 ' + id.slice(-6).toUpperCase()
export const storeAvatar = (id: string) =>
  String(1 + (Array.from(id).reduce((n, x) => n + x.charCodeAt(0), 0) % 9))
export const formats = { POST: '单帖', THREAD: '长帖', VIDEO: '视频' } as const
export const minimum = { CNY: 1900, USD: 300 } as const
export type Currency = keyof typeof minimum
export type Format = keyof typeof formats
export type Offer = { currency: Currency; format: Format; net: number }
export const labels = {
  pending: '待接单',
  accepted: '待交稿',
  draft: '待审稿',
  approved: '待发布',
  published: '待首验',
  retained: '待交报告',
  reported: '待终验',
  completed: '已结清',
  declined: '已拒单',
  cancelled: '已取消',
  expired: '已过期',
  disputed: '纠纷冻结',
  resolved: '已裁定',
}
export type Stage = keyof typeof labels
export const actors = { brand: '品牌', creator: '达人', operator: '运营', system: '系统' }
export type Role = keyof typeof actors
export const actionNames = {
  place: '下单并模拟付款',
  accept: '接单',
  decline: '拒绝邀请',
  cancel: '取消订单',
  expire: '邀请过期',
  submit: '提交稿件',
  revise: '要求修改',
  approve: '确认定稿',
  publish: '提交发布链接',
  first: '确认首验',
  report: '提交留存报告',
  finish: '确认尾款',
  open: '发起纠纷',
  reply: '提交答辩',
  propose: '提出裁定方案',
  appeal: '申请复核',
  resolve: '确认裁定',
}
export type Action = keyof typeof actionNames
export const day = 86_400_000
export const dateOf = (time: number | Date = Date.now()) => new Date(time).toISOString().slice(0, 10)
export const money = (n: number, c: Currency) =>
  (c === 'CNY' ? '¥' : '$') +
  (n / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
export function amount(text: string) {
  if (!/^(0|[1-9]\d{0,5})(\.\d{1,2})?$/.test(text)) return 0
  const [units, fraction = ''] = text.split('.')
  return Number(units) * 100 + Number(fraction.padEnd(2, '0'))
}
// Creator compensation is the only price input. All amounts are cents.
export const servicePercent = 20
export function quote(currency: Currency, net: number) {
  if (!Number.isSafeInteger(net) || net <= 0 || net > 99_999_999) return null
  const fee = Math.max(minimum[currency], Math.round((net * servicePercent) / 100))
  const gross = net + fee
  return gross <= 99_999_999 ? { net, fee, gross } : null
}
export function outcome(gross: number, fee: number, rate: number) {
  const kept = Math.round((gross * rate) / 100)
  const paid = Math.round(((gross - fee) * rate) / 100)
  return { paid, refunded: gross - kept, earned: kept - paid }
}
export const closed = ['completed', 'resolved', 'expired', 'declined', 'cancelled']
export type DealStatus = {
  stage: Stage
  caseBy: string | null
  openedAt: string | null
  reply: string | null
  rate: number | null
  challenged: boolean
  publishedAt: string | null
  updatedAt: string
  scheduled: string
}
export function actions(o: DealStatus, role: Role, now = Date.now()): Action[] {
  const stage = o.stage
  if (stage === 'disputed') {
    if (role === 'operator') {
      if (o.rate !== null) return ['resolve']
      return o.reply || now >= Date.parse(o.openedAt!) + 2 * day ? ['propose'] : []
    }
    if (o.rate !== null) return o.challenged ? [] : ['appeal']
    return !o.reply && o.caseBy !== role ? ['reply'] : []
  }
  if (role === 'operator') return []
  const buyer = role === 'brand'
  if (stage === 'pending') return buyer ? ['cancel'] : ['accept', 'decline']
  if (stage === 'completed' && now < Date.parse(o.updatedAt) + 7 * day) return ['open']
  if (closed.includes(stage)) return []
  const a: Action[] = []
  if (stage === 'accepted' && !buyer) a.push('submit')
  if (stage === 'draft' && buyer) a.push('approve', 'revise')
  if (stage === 'approved' && !buyer && dateOf(now) >= o.scheduled) a.push('publish')
  if (stage === 'published' && buyer && now >= Date.parse(o.publishedAt!) + day) a.push('first')
  if (stage === 'retained' && !buyer && now >= Date.parse(o.publishedAt!) + 7 * day) a.push('report')
  if (stage === 'reported' && buyer) a.push('finish')
  a.push('open')
  return a
}
