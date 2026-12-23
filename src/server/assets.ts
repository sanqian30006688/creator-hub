import { complete, redacted } from '@/adapters/claude'
import { draft } from '@/adapters/demo'
import { Assets } from '@/contracts/ai'
import type { Card } from '@/domain/catalog'
import { available } from '@/domain/orders'
import { db } from './db'
import { features, scope } from './config'
import { guard } from './http'
import { project } from './catalog'

export async function directDraft(c: Card, summary: string, modelAllowed: boolean, model = complete) {
  const zh = c.lang === 'zh'
  if (modelAllowed) {
    const result = await model('assets', {
      summary: redacted(summary),
      language: zh ? 'zh' : 'en',
      style: c.style,
      niches: c.niches,
      works: [],
    })
    const text = [result.dm, ...result.hooks, ...result.mustInclude].join(' ')
    guard(
      !result.referenceId &&
        redacted(text) === text &&
        !/[$￥]|https?:|www\.|{{/i.test(result.dm) &&
        new Set(result.hooks).size === 3 &&
        (zh
          ? [...result.dm].length <= 150 && /\p{Script=Han}/u.test(result.dm)
          : result.dm.split(/\s+/).length < 80 && /[A-Za-z]/.test(result.dm)),
      '邀约不符合要求',
      'INVALID_ASSETS',
    )
    return result
  }
  return Assets.parse({
    referenceId: null,
    dm: zh
      ? '你好，我们想邀请你试用一款产品，分享真实的使用体验。请问近期档期和合作报价如何？'
      : 'Hi! We’d love to invite you to try our product and share an independent review. Could you share your rates and availability?',
    hooks: [
      '以' + c.style + '展示首次使用过程',
      '用同一项任务对比两种工作方式',
      '分享适用场景和使用限制',
    ],
    mustInclude: [redacted(summary).slice(0, 180)],
    trackingLink: '{{TRACKING_URL}}',
  })
}
export async function prepareAssets(
  id: string,
  version: number,
  overwrite: boolean,
  allowCharge: boolean,
) {
  const order = await db().campaignOrder.findUniqueOrThrow({
    where: { id, version },
    include: { items: { include: { creator: true } } },
  })
  guard(
    available(order.status, !!order.holdReason).includes('generate') && order.productSummary,
    '请核对产品简介和订单状态',
  )
  const f = features()
  const drafts = new Map<string, { version: number; creatorVersion: number; dm: string; text: string }>()
  for (const item of order.items) {
    const c = project(item.creator)
    if (!c || item.deliveryStatus === 'DROPPED' || (item.editedAt && !overwrite)) continue
    const ai = f.claude && allowCharge && scope(item.creator, 'model')
    if (ai) {
      const row = await db().creator.findUnique({
        where: { id: item.creatorId, version: c.version, isActive: true },
      })
      guard(row && scope(row, 'model') && scope(row, 'commercial'), '授权发生变更')
    }
    const result =
      f.mode === 'demo'
        ? draft(c, order.brandName, order.productSummary)
        : await directDraft(c, order.productSummary, ai)
    const text =
      (f.mode === 'direct' ? (ai ? 'Claude 草稿' : '本地模板') + ' · 待人工核对\n\n' : '') +
      '选题方向\n' +
      result.hooks.map((t, i) => i + 1 + '. ' + t).join('\n') +
      '\n\n须包含\n' +
      result.mustInclude.join('\n') +
      '\n由创作者确认事实及体验，按适用要求披露付费合作。\n' +
      result.trackingLink
    drafts.set(item.id, { version: item.version, creatorVersion: c.version, dm: result.dm, text })
  }
  return drafts
}
