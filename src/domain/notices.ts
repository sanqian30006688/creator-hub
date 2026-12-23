import { day, type Action, type Role } from './deals'

export type Audience = Exclude<Role, 'system'>
export const messages = {
  invite: '收到合作邀请，查看报价与档期',
  lastCall: '邀请即将到期，请在约定日结束前处理',
  accepted: '达人已接单，等待交稿',
  draftDue: '请提交稿件，给品牌留出审稿时间',
  cancelled: '品牌已取消邀请，档期未被占用',
  declined: '邀请未被接受，已模拟全额退款',
  expired: '邀请已过期，已向品牌模拟全额退款',
  review: '达人已交稿，请审阅并反馈',
  reviewDue: '稿件已等待 24 小时，请处理',
  changes: '品牌提出修改意见，请查看并重新交稿',
  approved: '品牌已定稿，请按期发布',
  publishDue: '已到约定发布日期，请发布并提交链接',
  late: '约定日已过，尚未提交链接，请跟进',
  published: '达人已提交链接，请核对交付内容',
  firstDue: '发布满 24 小时，可核验首笔 80% 结算',
  first: '首笔 80% 已模拟结算',
  reportDue: '已到留存报告提交时间，请补充投放数据',
  report: '留存报告已提交，请完成终验',
  finishDue: '报告已等待 24 小时，请核对尾款',
  settled: '品牌已确认尾款，本单已模拟结清',
  stalled: '验收或报告已等待 48 小时，请跟进',
  disputed: '订单因纠纷冻结，请提交答辩',
  investigate: '收到新纠纷，请核实双方材料',
  replyDue: '纠纷仍待答辩，请尽快补充证据',
  noReply: '纠纷已满 48 小时未答辩，可人工提出方案',
  replied: '答辩已提交，等待运营提出方案',
  assess: '已收到答辩，请核对证据并提出方案',
  verdict: '运营已提出方案，请核对处理依据和金额',
  appeal: '收到复核申请，请查看补充材料',
  reconsider: '对方已申请复核，等待运营处理',
  rulingDue: '方案已提出 48 小时，请核实双方意见',
  resolved: '纠纷已裁定，请核对模拟结算与退款',
} as const
export type Kind = keyof typeof messages
export type Notice = {
  id: string
  role: Audience
  kind: Kind
  orderNo: string
  at: string
  read: boolean
  current: boolean
  task: boolean
}
export type Inbox = {
  unread: number
  through: string
  csrf: string
  items: Notice[]
  more: boolean
}
export function inboxLink(role: Audience, orderNo?: string) {
  const path = { brand: '/deals', creator: '/creator', operator: '/admin/deals' }[role]
  return (
    path + (orderNo ? '?order=' + encodeURIComponent(orderNo) : '') + (role === 'brand' ? '#orders' : '')
  )
}

type Timing = { updatedAt: Date; scheduled: Date; publishedAt: Date | null; openedAt: Date | null }
type Delivery = { role: Audience; kind: Kind; availableAt: Date; task: boolean }
// Plan the complete current step at write time. Reading never advances an approval or a payout.
export function plan(o: Timing, action: Action, actor: Role): Delivery[] {
  const now = +o.updatedAt,
    date = +o.scheduled,
    end = date + day
  const other = actor === 'brand' ? 'creator' : 'brand'
  const list: Delivery[] = []
  function send(role: Audience, kind: Kind, at = now, task = true) {
    list.push({ role, kind, availableAt: new Date(Math.max(now, at)), task })
  }
  function info(role: Audience, kind: Kind) {
    send(role, kind, now, false)
  }
  function late() {
    send('operator', 'late', end)
  }
  switch (action) {
    case 'place':
      send('creator', 'invite')
      if (now < end - day / 4) send('creator', 'lastCall', end - day / 4)
      break
    case 'accept':
    case 'revise':
      if (action === 'accept') info('brand', 'accepted')
      else send('creator', 'changes')
      if (date > now) send('creator', 'draftDue', Math.min(date, now + day))
      else if (action === 'accept') send('creator', 'draftDue')
      late()
      break
    case 'cancel':
      info('creator', 'cancelled')
      break
    case 'decline':
      info('brand', 'declined')
      break
    case 'expire':
      info('brand', 'expired')
      info('creator', 'expired')
      break
    case 'submit':
      send('brand', 'review')
      send('brand', 'reviewDue', now + day)
      late()
      break
    case 'approve':
      if (date > now) send('creator', 'approved')
      send('creator', 'publishDue', date)
      late()
      break
    case 'publish': {
      const due = +o.publishedAt! + day
      info('brand', 'published')
      send('brand', 'firstDue', due)
      send('operator', 'stalled', due + 2 * day)
      break
    }
    case 'first': {
      const due = Math.max(now, +o.publishedAt! + 7 * day)
      info('creator', 'first')
      send('creator', 'reportDue', due)
      send('operator', 'stalled', due + 2 * day)
      break
    }
    case 'report':
      send('brand', 'report')
      send('brand', 'finishDue', now + day)
      send('operator', 'stalled', now + 2 * day)
      break
    case 'finish':
      info('creator', 'settled')
      break
    case 'open':
      send(other, 'disputed')
      send(other, 'replyDue', +o.openedAt! + day)
      send('operator', 'investigate')
      send('operator', 'noReply', +o.openedAt! + 2 * day)
      break
    case 'reply':
      info(other, 'replied')
      send('operator', 'assess')
      break
    case 'propose':
      send('brand', 'verdict')
      send('creator', 'verdict')
      send('operator', 'rulingDue', now + 2 * day)
      break
    case 'appeal':
      send('operator', 'appeal')
      info(other, 'reconsider')
      break
    case 'resolve':
      info('brand', 'resolved')
      info('creator', 'resolved')
      break
  }
  return list
}
