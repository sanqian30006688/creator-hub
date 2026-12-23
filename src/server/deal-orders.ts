import { randomBytes } from 'node:crypto'
import type { Prisma, SmallOrder, SmallEvent } from '@/generated/prisma/client'
import { actions, dateOf, outcome, quote, type Stage, type Role, type Action } from '@/domain/deals'
import { storedOffers, type Placement, type OrderAction, type Deal } from '@/contracts/deals'
import { guard, digest, rate } from './http'
import { db } from './db'
import { mode } from './config'
import { schedule, catchUp } from './deal-timers'
import { controls } from './protection'

export type Tx = Prisma.TransactionClient
export const events = { orderBy: { version: 'asc' } } as const
export const noSlot = ['pending', 'cancelled', 'expired', 'declined']
export const conflict = '记录已更新，请刷新后重试'
export function describe(row: SmallOrder & { events: SmallEvent[] }): Deal {
  return {
    id: row.id,
    orderNo: row.orderNo,
    version: row.version,
    storeId: row.storeId,
    brand: row.brand,
    brief: row.brief,
    scheduled: dateOf(row.scheduled),
    format: row.format as Deal['format'],
    currency: row.currency as Deal['currency'],
    gross: row.gross,
    fee: row.fee,
    paid: row.paid,
    refunded: row.refunded,
    stage: row.stage as Stage,
    draft: row.draft,
    link: row.link,
    openedAt: row.openedAt?.toISOString() ?? null,
    publishedAt: row.publishedAt?.toISOString() ?? null,
    caseBy: row.caseBy,
    rate: row.rate,
    reply: row.reply,
    challenged: row.challenged,
    updatedAt: row.updatedAt.toISOString(),
    events: row.events.map((e) => ({
      action: e.action as Action,
      actor: e.actor as Role,
      note: e.note,
      paidDelta: e.paidDelta,
      refund: e.refund,
      at: e.createdAt.toISOString(),
    })),
  }
}

export async function verifyOwner(tx: Tx, memberId: string, proof: string | undefined, handle: string) {
  const member = await tx.member.findUnique({ where: { id: memberId } })
  guard(member && !member.disabledAt, '登录失效', 'AUTH_REQUIRED', 401)
  guard(
    (mode() === 'demo' && member.provider === 'local') ||
      (mode() === 'direct' &&
        member.provider === 'x' &&
        proof === digest(['creator', member.identityHash, handle])),
    '请使用同一个 X 账号重新登录，检查用户名',
    'X_IDENTITY',
    403,
  )
  return member.identityHash
}
export async function place(memberId: string, a: Placement) {
  guard(process.env.ENABLE_HTTPS_BETA !== 'true', '此站点不支持模拟下单', 'SIMULATION_DISABLED', 410)
  const hash = digest(a)
  return db().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${memberId},32))`
    const prior = await tx.smallOrder.findUnique({
      where: { buyerId_requestKey: { buyerId: memberId, requestKey: a.requestKey } },
    })
    if (prior) {
      guard(prior.requestHash === hash, '下单请求与原记录不匹配', 'IDEMPOTENCY_CONFLICT')
      return prior.id
    }
    await rate('small-order:' + memberId, 12, 60, tx)
    await tx.$queryRaw`SELECT id FROM "CreatorStore" WHERE id=${a.storeId} FOR UPDATE`
    const store = await tx.creatorStore.findFirst({
      where: { id: a.storeId, listed: true, reviewStatus: 'approved', member: { disabledAt: null } },
    })
    guard(store, '未找到可用的达人', 'NOT_FOUND', 404)
    guard(store.memberId !== memberId, '不能给自己下单', 'SELF_ORDER', 409)
    guard(store.version === a.version, conflict, 'VERSION_CONFLICT')
    const scheduled = new Date(a.scheduled)
    guard(
      a.scheduled >= dateOf() && scheduled >= store.availableOn && scheduled <= store.through,
      '请选择有效档期',
    )
    const option = storedOffers
      .parse(store.offers)
      .find((x) => x.currency === a.offer.currency && x.format === a.offer.format)
    guard(option && option.net === a.offer.net, '报价不匹配，请重新选择')
    const q = quote(option.currency, option.net)!
    guard(a.expectedGross === q.gross, '应付总额已变化，请刷新并重新确认')
    const blocked = await tx.smallOrder.count({
      where: {
        storeId: store.id,
        scheduled,
        OR: [{ stage: { notIn: noSlot } }, { stage: 'pending', buyerId: memberId }],
      },
    })
    guard(!blocked, '此日期已有预约或待处理邀请')
    const row = await tx.smallOrder.create({
      data: {
        buyerId: memberId,
        storeId: store.id,
        handle: store.handle,
        requestHash: hash,
        requestKey: a.requestKey,
        orderNo: 'XS-S' + randomBytes(6).toString('hex').toUpperCase(),
        brand: a.brand,
        brief: a.brief,
        format: option.format,
        currency: option.currency,
        gross: q.gross,
        fee: q.fee,
        scheduled,
        events: {
          create: {
            actor: 'brand',
            action: 'place',
            note: '品牌已确认达人报酬及另付服务费，已模拟付款并确认平台交易规则 v2',
            version: 1,
          },
        },
      },
    })
    await schedule(tx, row, 'place', 'brand')
    return row.id
  })
}

type Patch = Partial<
  Pick<
    SmallOrder,
    | 'paid'
    | 'refunded'
    | 'draft'
    | 'publishedAt'
    | 'link'
    | 'caseBy'
    | 'openedAt'
    | 'reply'
    | 'rate'
    | 'challenged'
  >
> & { stage: Stage }
async function record(tx: Tx, o: SmallOrder, actor: Role, action: Action, note: string, p: Patch) {
  const version = o.version + 1
  const updated = await tx.smallOrder.update({
    where: { id: o.id, version: o.version },
    data: {
      ...p,
      version,
      events: {
        create: {
          version,
          actor,
          action,
          note,
          paidDelta: (p.paid ?? o.paid) - o.paid,
          refund: (p.refunded ?? o.refunded) - o.refunded,
        },
      },
    },
  })
  await schedule(tx, updated, action, actor)
}
export async function expireInvites(where: Prisma.SmallOrderWhereInput) {
  const date = new Date(dateOf())
  const rows = await db().smallOrder.findMany({
    where: { ...where, stage: 'pending', scheduled: { lt: date } },
    select: { id: true },
    orderBy: { id: 'asc' },
    take: 100,
  })
  if (!rows.length) return
  await db().$transaction(
    async (tx) => {
      for (const { id } of rows) {
        await tx.$queryRaw`SELECT id FROM "SmallOrder" WHERE id=${id} FOR UPDATE`
        const o = await tx.smallOrder.findUnique({ where: { id } })
        if (o?.stage === 'pending' && o.scheduled < date)
          await record(tx, o, 'system', 'expire', '超过约定日期未接单，已模拟全额退款', {
            stage: 'expired',
            refunded: o.gross,
          })
      }
    },
    { timeout: 15000 },
  )
}

// The worker covers all orders. An inbox read only catches up orders owned by its viewer.
export async function maintainDeals(memberId?: string) {
  if (mode() === 'x_review' || (await controls()).freeze) return
  const filter = memberId ? { OR: [{ buyerId: memberId }, { store: { memberId } }] } : {}
  await expireInvites(filter)
  await catchUp(filter)
}

type Principal = { role: 'operator' } | { role: 'member'; id: string; proof?: string }
export async function advance(viewer: Principal, a: OrderAction) {
  await db().$transaction(async (tx) => {
    const allowed =
      viewer.role === 'operator'
        ? {}
        : { OR: [{ buyerId: viewer.id }, { store: { memberId: viewer.id } }] }
    const owned = await tx.smallOrder.findFirst({
      where: { id: a.id, ...allowed },
      select: { storeId: true },
    })
    guard(owned, '未找到订单', 'NOT_FOUND', 404)
    if (a.action === 'accept')
      await tx.$queryRaw`SELECT id FROM "CreatorStore" WHERE id=${owned.storeId} FOR UPDATE`
    await tx.$queryRaw`SELECT id FROM "SmallOrder" WHERE id=${a.id} FOR UPDATE`
    const o = await tx.smallOrder.findUniqueOrThrow({
      where: { id: a.id },
      include: { store: true, events, buyer: { select: { disabledAt: true } } },
    })
    const actor = viewer.role === 'operator' ? 'operator' : viewer.id === o.buyerId ? 'brand' : 'creator'
    guard(o.version === a.version, conflict, 'VERSION_CONFLICT')
    const now = new Date()
    guard(actions(describe(o), actor, +now).includes(a.action), '当前身份、时间或订单状态不允许该操作')
    const note = 'note' in a ? a.note : a.action === 'accept' ? '已确认平台交易规则 v2' : ''
    let patch: Patch
    switch (a.action) {
      case 'accept': {
        guard(
          o.store.listed &&
            o.store.reviewStatus === 'approved' &&
            !o.buyer.disabledAt &&
            o.handle === o.store.handle &&
            dateOf(o.scheduled) >= dateOf(now) &&
            o.scheduled >= o.store.availableOn &&
            o.scheduled <= o.store.through,
          '档期或账号已失效',
        )
        if (viewer.role === 'member') await verifyOwner(tx, viewer.id, viewer.proof, o.handle)
        guard(
          !(await tx.smallOrder.count({
            where: { storeId: o.storeId, scheduled: o.scheduled, stage: { notIn: noSlot } },
          })),
          '当天已有合作',
        )
        patch = { stage: 'accepted' }
        break
      }
      case 'cancel':
      case 'decline':
        patch = { stage: a.action === 'cancel' ? 'cancelled' : 'declined', refunded: o.gross }
        break
      case 'submit':
        patch = { stage: 'draft', draft: note }
        break
      case 'revise':
        patch = { stage: 'accepted' }
        break
      case 'approve':
        patch = { stage: 'approved' }
        break
      case 'publish': {
        const path = new URL(note).pathname.split('/')
        guard(path[1].toLowerCase() === o.handle, '请提交下单时绑定的 X 账号发布的链接')
        if (viewer.role === 'member') await verifyOwner(tx, viewer.id, viewer.proof, o.handle)
        patch = {
          stage: 'published',
          publishedAt: now,
          link: 'https://x.com/' + o.handle + '/status/' + path[3],
        }
        break
      }
      case 'first':
        patch = { stage: 'retained', paid: outcome(o.gross, o.fee, 80).paid }
        break
      case 'report':
        patch = { stage: 'reported' }
        break
      case 'finish':
        patch = { stage: 'completed', paid: o.gross - o.fee }
        break
      case 'open':
        patch = { stage: 'disputed', caseBy: actor, openedAt: now }
        break
      case 'reply':
        patch = { stage: 'disputed', reply: note }
        break
      case 'propose':
        patch = { stage: 'disputed', rate: a.rate }
        break
      case 'appeal':
        patch = { stage: 'disputed', challenged: true, rate: null }
        break
      case 'resolve': {
        const { paid, refunded } = outcome(o.gross, o.fee, o.rate!)
        patch = { stage: 'resolved', paid, refunded }
        break
      }
    }
    await record(tx, o, actor, a.action, a.action === 'propose' ? a.rate + '% · ' + note : note, patch)
    if (a.action === 'accept') {
      // The store lock also serialises new invitations for this date.
      const others = await tx.$queryRaw<
        SmallOrder[]
      >`SELECT * FROM "SmallOrder" WHERE "storeId"=${o.storeId} AND scheduled=${o.scheduled} AND stage='pending' AND id<>${o.id} ORDER BY id FOR UPDATE`
      for (const other of others)
        await record(tx, other, 'system', 'decline', '该日已被预约，已模拟全额退款', {
          stage: 'declined',
          refunded: other.gross,
        })
    }
  })
}
