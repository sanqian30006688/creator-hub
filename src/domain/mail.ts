import { brand } from './brand'
import { mailLayout, type MailContent } from './mail-layout'
import { inboxLink, messages, type Kind } from './notices'

export const endpoint = brand.origin + '/_notify/v1'
export const mailCaps = { day: 100, month: 2000 }
export type Template =
  | { kind: 'verify'; code: string }
  | { kind: 'storeApproved' | 'storeReturned' }
  | { kind: 'order'; event: Kind; role: 'brand' | 'creator'; orderNo: string }
export type Envelope = { id: string; time: number; to: string; template: Template }
export function renderMail({ template: t, to }: Envelope) {
  if (
    typeof to !== 'string' ||
    !/^[^\s<>,;:"()[\]\\@]+@[a-z0-9.-]+\.[a-z]{2,}$/i.test(to) ||
    to.length > 254
  )
    throw Error('address')
  const settings = brand.origin + '/beta'
  let content: MailContent
  if (t.kind === 'verify' && typeof t.code === 'string' && /^\d{6}$/.test(t.code)) {
    content = {
      settings,
      code: t.code,
      title: '验证你的通知邮箱',
      category: '邮箱验证',
      intro: `请在 ${brand.name} 账号页输入下方验证码，确认订阅入驻审核、订单、交付、纠纷和模拟结算提醒。`,
      href: settings,
      action: '返回账号页',
      preheader: '验证码 10 分钟内有效，请勿转发。',
      note: '验证码仅用于订阅。请勿向任何人提供，包括平台工作人员。',
    }
  } else if (t.kind === 'storeApproved' || t.kind === 'storeReturned') {
    const ok = t.kind === 'storeApproved'
    content = {
      settings,
      category: '达人入驻',
      title: ok ? '入驻审核已通过' : '请补充入驻资料',
      intro: ok
        ? '你的达人主页已通过审核。请核对可约日期和报价，及时回复品牌邀请。'
        : '本次申请已退回。请到达人工作台查看审核意见，更新资料后重新提交。',
      preheader: ok ? '前往工作台查看档期和报价。' : '可以在工作台查看退回原因并重新提交。',
      href: brand.origin + '/creator',
      action: ok ? '查看达人工作台' : '查看审核意见',
      note: '公测订单使用模拟结算，无需转账。请在平台内沟通与交付。',
    }
  } else if (
    t.kind === 'order' &&
    typeof t.event === 'string' &&
    typeof t.orderNo === 'string' &&
    Object.hasOwn(messages, t.event) &&
    (t.role === 'brand' || t.role === 'creator') &&
    /^XS-S[A-F0-9]{12}$/.test(t.orderNo)
  ) {
    const dispute = [
      'disputed',
      'replyDue',
      'replied',
      'verdict',
      'appeal',
      'resolved',
      'investigate',
      'noReply',
      'assess',
      'reconsider',
      'rulingDue',
    ].includes(t.event)
    const category = dispute
      ? '纠纷进度'
      : ['firstDue', 'first', 'settled', 'finishDue'].includes(t.event)
        ? '结算进度'
        : '合作进度'
    const role = t.role === 'brand' ? '品牌' : '达人'
    content = {
      settings,
      title: messages[t.event],
      category: role + ' · ' + category,
      orderNo: t.orderNo,
      href: brand.origin + inboxLink(t.role, t.orderNo),
      action: dispute ? '查看处理进度' : '查看订单',
      preheader: role + '工作台有一条新的' + category + '提醒。',
      intro: dispute
        ? '请登录后查看双方记录和处理期限，涉及证据的材料请通过订单页提交。'
        : '请登录后查看订单进度。如已处理，可以忽略这封提醒。',
      note: '公测订单使用模拟结算，无需转账。请在平台内沟通与交付。',
    }
  } else throw Error('template')
  const text = [
    content.title,
    content.intro,
    content.code && '验证码 ' + content.code + '（申请后 10 分钟内有效）',
    content.orderNo && '订单号 ' + content.orderNo,
    content.action + '\n' + content.href,
    content.note,
    content.code ? '若非本人申请，请忽略此邮件。' : '管理或关闭邮件通知\n' + settings,
  ]
    .filter(Boolean)
    .join('\n\n')
  return {
    from: brand.mailFrom,
    to,
    subject: brand.name + ' · ' + content.title,
    text,
    html: mailLayout(content),
  }
}
