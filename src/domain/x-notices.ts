import { brand as site } from './brand'

export const xHandle = /^@?[A-Za-z0-9_]{1,15}$/
export const normalizeHandle = (v: string) => v.trim().replace(/^@/, '').toLowerCase()
export const subscriptionText = (creator: boolean, code: string, automatic: boolean) =>
  (creator ? '订阅合作邀请和进度' : '订阅本单投放进度') +
  (automatic ? `，接收 ${site.name} 自动私信 ` : `，接收 ${site.name} 私信 `) +
  code

const brand: Record<string, string> = {
  claim: '运营已接单，正在确认档期和报价。',
  quote: '投放报价已更新，请查看并确认。',
  confirm: '有创作者确认了合作。',
  schedule: '合作排期有更新。',
  pay: '订单已核款。',
  publish: '有新的发布记录，正在等待核验。',
  verify: '有新的交付通过核验。',
  report: '投放效果报告已更新。',
  finish: '本次投放已完成。',
  pause: '投放已暂停，请联系运营。',
  resume: '投放已恢复。',
  cancel: '订单已关闭。',
  refund: '订单退款状态已更新。',
  refundCheck: '退款核对结果已更新。',
}
const creator: Record<string, string> = {
  contact: '你有一份新的合作邀请，请在本对话中联系我确认意向。',
  confirm: '合作已确认，请核对约定档期。',
  schedule: '约定发布日期有变动，请在本对话中确认。',
  verify: '本次交付已通过核验。',
  payout: '本次合作的结算进度有更新。',
  pause: '本次合作已暂停，请联系我确认。',
  resume: '本次合作已恢复。',
  cancel: '本次合作已关闭。',
  finish: '本次合作已完成。',
}
export function noticeText(event: string, isCreator: boolean, orderNo: string) {
  const templates = isCreator ? creator : brand
  if (!Object.hasOwn(templates, event)) return null
  return [
    site.name + ' · ' + (isCreator ? '合作' : '投放') + '提醒 · 尾号 ' + orderNo.slice(-4),
    templates[event],
    isCreator ? '' : '请登录网站，在「我的投放」中查看详情。',
    `回复「退订」可停止全部 ${site.name} 私信提醒。`,
  ]
    .filter(Boolean)
    .join('\n')
}
export type XBinding = {
  id: string
  handle: string
  active: boolean
  automatic: boolean
  expires: string
  checking: boolean
}
export type XStatus = {
  owner: string
  demo: boolean
  automatic: boolean
}
export type XOrderStatus = XStatus & { binding: XBinding | null; phrase?: string }
export type XAdminStatus = XStatus & {
  bindings: (XBinding & { label: string })[]
  notices: {
    id: string
    label: string
    handle: string
    text: string
    state: string
    time: string
    automatic: boolean
  }[]
}
