import { listedStores } from './market'
import { queueReview } from './mail-queue'
import { Prisma, type CreatorStore } from '@/generated/prisma/client'
import { dateOf, closed, storeAlias, type Currency } from '@/domain/deals'
import { storeKey } from '@/domain/catalog'
import {
  storedOffers,
  reviewStatus,
  type ReviewAction,
  type ReviewPage,
  type Discovery,
  type Store,
  type Desk,
  type Listing,
  type Profile,
} from '@/contracts/deals'
import { db } from './db'
import { liveEnabled, acceptingPayments } from './stripe/client'
import { mode, admissionEnabled } from './config'
import { admissionHint, assessAdmission } from '@/domain/admission'
import { creatorTier } from '@/domain/creator-pricing'
import { unseal } from './identity'
import { disclose, controls } from './protection'
import { digest, guard, Problem, rate } from './http'
import { conflict, verifyOwner, describe, events, noSlot, expireInvites } from './deal-orders'

// X admission data is short-lived and authenticated separately from ownership.
// An old session may still fulfill orders even when its admission check is missing.
function checkAdmission(identityHash: string, handle: string, token?: string) {
  if (!token || token.length > 512) return assessAdmission(null)
  const owner = digest(['creator', identityHash, handle])
  try {
    return assessAdmission(JSON.parse(unseal(token, 'admission:' + owner)))
  } catch {
    return assessAdmission(null)
  }
}

async function previouslyApproved(
  client: Pick<Prisma.TransactionClient, 'auditEvent'>,
  memberId: string,
  store: Pick<CreatorStore, 'reviewStatus'> | null,
) {
  if (!store) return false
  if (store.reviewStatus === 'approved') return true
  return !!(await client.auditEvent.findFirst({
    where: {
      entityType: 'creator_store',
      entityId: memberId,
      actor: 'operator',
      action: 'approveStore',
    },
    select: { id: true },
  }))
}

export async function editStore(
  memberId: string,
  proof: string | undefined,
  a: Profile | { action: 'pause'; version: number },
  admissionToken?: string,
) {
  await db().$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${memberId},33))`
    await tx.$queryRaw`SELECT id FROM "CreatorStore" WHERE "memberId"=${memberId} FOR UPDATE`
    const old = await tx.creatorStore.findUnique({ where: { memberId } })
    guard((old?.version ?? 0) === a.version, conflict, 'VERSION_CONFLICT')
    let admission: 'verified' | 'existing' | undefined
    if (a.action === 'pause') {
      guard(old?.listed, '当前未上架')
      await tx.creatorStore.update({
        where: { memberId },
        data: { listed: false, version: { increment: 1 } },
      })
    } else {
      const identity = await verifyOwner(tx, memberId, proof, a.handle)
      guard(!old || old.handle === a.handle, '请使用原绑定的 X 账号')
      guard(a.sampleUrl.startsWith('https://x.com/' + a.handle + '/status/'), '代表作账号不一致')
      if (admissionEnabled()) {
        if (await previouslyApproved(tx, memberId, old)) admission = 'existing'
        else {
          const state = checkAdmission(identity, a.handle, admissionToken)
          guard(state.status === 'eligible', admissionHint(state), 'CREATOR_ADMISSION', 403)
          admission = 'verified'
        }
      }
      const keepApproval =
        old?.reviewStatus === 'approved' &&
        old.sampleUrl === a.sampleUrl &&
        old.topics === a.topics &&
        old.intro === a.intro &&
        JSON.stringify(storedOffers.parse(old.offers)) === JSON.stringify(a.offers)
      if (!keepApproval) await rate('store-review:' + memberId, 6, 60, tx)
      const data = {
        handle: a.handle,
        sampleUrl: a.sampleUrl,
        reviewStatus: keepApproval ? 'approved' : 'pending',
        reviewNote: null,
        reviewedAt: keepApproval ? old.reviewedAt : null,
        topics: a.topics,
        intro: a.intro,
        availableOn: new Date(a.availableOn),
        through: new Date(a.through),
        offers: a.offers,
        listed: keepApproval,
        consentAt: new Date(),
      }
      if (old)
        await tx.creatorStore.update({
          where: { memberId },
          data: { ...data, version: { increment: 1 } },
        })
      else await tx.creatorStore.create({ data: { ...data, memberId } })
    }
    await tx.auditEvent.create({
      data: {
        entityType: 'creator_store',
        entityId: memberId,
        actor: 'member',
        action: a.action,
        details: {
          version: a.version + 1,
          scope: 'self_service',
          ...(admission ? { admission } : {}),
          ...(a.action === 'list' ? { terms: a.terms } : {}),
          through: a.action === 'list' ? a.through : null,
        },
      },
    })
  })
}
const listingFields = {
  id: true,
  version: true,
  topics: true,
  intro: true,
  availableOn: true,
  through: true,
  offers: true,
} as const
type Shelf = Pick<CreatorStore, keyof typeof listingFields> & { orders: { scheduled: Date }[] }
function listing(s: Shelf): Listing {
  return {
    id: s.id,
    version: s.version,
    intro: s.intro,
    topics: s.topics,
    availableOn: dateOf(s.availableOn),
    through: dateOf(s.through),
    offers: storedOffers.parse(s.offers),
    booked: s.orders.map((o) => dateOf(o.scheduled)),
  }
}
const privateFields = {
  ...listingFields,
  listed: true,
  handle: true,
  sampleUrl: true,
  reviewStatus: true,
  reviewNote: true,
  consentAt: true,
} as const
function privateStore(s: Shelf & Pick<CreatorStore, keyof typeof privateFields>): Store {
  return {
    ...listing(s),
    handle: s.handle,
    listed: s.listed,
    sampleUrl: s.sampleUrl,
    reviewStatus: reviewStatus.parse(s.reviewStatus),
    reviewNote: s.reviewNote,
    appliedOn: dateOf(s.consentAt),
  }
}

async function screeningForReview(
  client: Pick<Prisma.TransactionClient, 'auditEvent'>,
  row: Pick<CreatorStore, 'memberId' | 'version' | 'reviewStatus'>,
): Promise<Store['screening']> {
  if (!admissionEnabled() || row.reviewStatus !== 'pending') return undefined
  const entry = await client.auditEvent.findFirst({
    where: { entityType: 'creator_store', entityId: row.memberId, actor: 'member', action: 'list' },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { details: true },
  })
  const meta = entry?.details as { version?: number; admission?: string } | null
  if (meta?.version === row.version && (meta.admission === 'verified' || meta.admission === 'existing'))
    return meta.admission
  return (await previouslyApproved(client, row.memberId, row)) ? 'existing' : 'missing'
}

export async function reviewQueue(status: Store['reviewStatus'], page: number): Promise<ReviewPage> {
  const active = { member: { disabledAt: null } }
  const where = { ...active, reviewStatus: status }
  const [pending, total, items] = await db().$transaction([
    db().creatorStore.count({ where: { ...active, reviewStatus: 'pending' } }),
    db().creatorStore.count({ where }),
    db().creatorStore.findMany({
      where,
      select: { ...privateFields, memberId: true },
      orderBy: [{ updatedAt: status === 'pending' ? 'asc' : 'desc' }, { id: 'asc' }],
      skip: (page - 1) * 10,
      take: 10,
    }),
  ])
  return {
    pending,
    total,
    page,
    pages: Math.max(1, Math.ceil(total / 10)),
    items: await Promise.all(
      items.map(async (s) => ({
        ...privateStore({ ...s, orders: [] }),
        screening: await screeningForReview(db(), s),
      })),
    ),
  }
}

export async function reviewStore(a: ReviewAction) {
  const approve = a.action === 'approveStore'
  await db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CreatorStore" WHERE id=${a.id} FOR UPDATE`
    const row = await tx.creatorStore.findUnique({
      where: { id: a.id },
      include: { member: { select: { provider: true, disabledAt: true } } },
    })
    guard(
      row && !row.member.disabledAt && row.member.provider === (mode() === 'direct' ? 'x' : 'local'),
      '账号不可用',
    )
    guard(row.version === a.version, conflict, 'VERSION_CONFLICT')
    guard(
      row.reviewStatus === 'pending' || (!approve && row.reviewStatus === 'approved'),
      '此申请已处理',
    )
    const screening = approve ? await screeningForReview(tx, row) : undefined
    if (approve) {
      guard(screening !== 'missing', '旧申请缺少准入核验，请退回并请申请人重新登录 X 提交')
      guard(screening !== 'verified' || a.recentOriginal, '请确认已核对申请日前 30 天内的本人原创内容')
      guard(
        row.sampleUrl?.startsWith('https://x.com/' + row.handle + '/status/') &&
          dateOf(row.through) >= dateOf(),
        '请退回并要求补交代表作或更新档期',
      )
    }
    const note = approve ? null : a.note
    await tx.creatorStore.update({
      where: { id: row.id, version: row.version },
      data: {
        listed: approve,
        reviewStatus: approve ? 'approved' : 'returned',
        reviewNote: note,
        reviewedAt: new Date(),
        version: { increment: 1 },
      },
    })
    await queueReview(tx, row.memberId, approve, row.version + 1)
    await tx.auditEvent.create({
      data: {
        entityType: 'creator_store',
        entityId: row.memberId,
        actor: 'operator',
        action: a.action,
        details: {
          storeId: row.id,
          version: row.version + 1,
          previous: row.reviewStatus,
          note,
          ...(screening === 'verified' ? { recentOriginal: true } : {}),
        },
      },
    })
  })
}

type Viewer =
  | { role: 'operator' }
  | {
      role: 'brand' | 'creator'
      id: string
      provider: string
      xHandle?: string | null
      admission?: string
    }
export async function desk(
  who: Viewer,
  csrf: string,
  page = 1,
  orderPage = 1,
  focus?: string,
  discovery: Discovery = {},
): Promise<Desk> {
  const today = new Date(dateOf())
  const demo = mode() === 'demo'
  const result: Desk = {
    csrf,
    demo,
    liveRequests: acceptingPayments(),
    canList: false,
    store: null,
    listings: [],
    orders: [],
    totals: [],
    page,
    pages: 1,
    orderPage,
    orderPages: 1,
  }
  const appointments = {
    where: { scheduled: { gte: today }, stage: { notIn: noSlot } },
    select: { scheduled: true },
  }
  let filter: Prisma.SmallOrderWhereInput
  if (focus) {
    filter = {
      orderNo: focus,
      ...(who.role === 'brand'
        ? { buyerId: who.id }
        : who.role === 'creator'
          ? { store: { memberId: who.id } }
          : {}),
    }
    orderPage = result.orderPage = 1
  } else if (who.role === 'brand') {
    const where: Prisma.CreatorStoreWhereInput = {
      ...listedStores(today),
      id: discovery.store,
      topics: discovery.topic,
      ...(discovery.keyword && {
        OR: [
          { intro: { contains: discovery.keyword, mode: 'insensitive' } },
          { topics: { contains: discovery.keyword, mode: 'insensitive' } },
        ],
      }),
    }
    const [count, stores] = await Promise.all([
      db().creatorStore.count({ where }),
      db().creatorStore.findMany({
        where,
        select: { ...listingFields, memberId: true, orders: appointments },
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        take: 12,
        skip: (page - 1) * 12,
      }),
    ])
    try {
      await disclose(
        who.id,
        stores.filter((s) => s.memberId !== who.id).map((s) => 'store:' + s.id),
      )
      result.listings = stores.map((s) => ({ ...listing(s), own: s.memberId === who.id }))
      result.pages = Math.max(1, Math.ceil(count / 12))
    } catch (e) {
      // The daily discovery cap must never block an existing order or dispute.
      if (!(e instanceof Problem && e.code === 'VIEW_LIMIT')) throw e
      result.marketMessage = e.message + '。你仍可处理已有订单。'
      result.page = 1
    }
    filter = { buyerId: who.id }
  } else if (who.role === 'creator') {
    if (!demo && who.provider === 'x') result.verifiedHandle = who.xHandle ?? null
    result.canList = demo ? who.provider === 'local' : who.provider === 'x'
    const store = await db().creatorStore.findUnique({
      where: { memberId: who.id },
      select: { ...privateFields, orders: appointments },
    })
    if (
      admissionEnabled() &&
      who.provider === 'x' &&
      who.xHandle &&
      (!store || store.handle === who.xHandle)
    ) {
      const member = await db().member.findUniqueOrThrow({
        where: { id: who.id },
        select: { identityHash: true },
      })
      const state = checkAdmission(member.identityHash, who.xHandle, who.admission)
      // Guidance is private to the owner. Returning creators never need a new admission check to edit.
      if (!(await previouslyApproved(db(), who.id, store))) result.admission = state
      const tier = creatorTier(state.followers)
      if (tier) result.pricingTier = tier.from
    }
    if (!store) return result
    result.store = privateStore(store)
    let payee: string | undefined
    if (
      liveEnabled() &&
      who.provider === 'x' &&
      who.xHandle &&
      who.xHandle === store.handle &&
      store.reviewStatus === 'approved'
    ) {
      const r = await db().stripeRecipient.findUnique({ where: { memberId: who.id } })
      if (r && !r.prebound && r.handle === who.xHandle && r.platform === process.env.STRIPE_LIVE_ACCOUNT)
        payee = r.creatorId
      const profile =
        r && !r.prebound
          ? await db().creator.findUnique({
              where: { id: r.creatorId },
              select: { publicId: true, name: true },
            })
          : { publicId: storeKey(store.id), name: storeAlias(store.id) }
      if (
        profile &&
        (!r || (r.handle === who.xHandle && r.platform === process.env.STRIPE_LIVE_ACCOUNT))
      )
        result.stripeRecipient = {
          publicId: profile.publicId,
          profile: profile.name ?? '',
          started: !!r?.account,
          ready: !!r?.ready,
          globalCountry: r?.globalCountry,
        }
    }
    if (!demo && who.provider === 'x' && who.xHandle === store.handle) {
      const rows = await db().storeRequest.findMany({
        where: { storeId: store.id, campaign: { stripeLive: true } },
        orderBy: { createdAt: 'desc' },
        take: 30,
        select: {
          format: true,
          campaign: {
            select: {
              brandName: true,
              orderNo: true,
              status: true,
              launchDate: true,
              items: { select: { id: true, creatorId: true, scheduledFor: true, deliveryStatus: true } },
              stripeCheckout: {
                select: {
                  blocked: true,
                  moves: {
                    where: { kind: { in: ['payout', 'recovery'] }, state: { not: 'failed' } },
                    select: { itemId: true, kind: true, state: true, usd: true },
                  },
                },
              },
            },
          },
        },
      })
      result.collaborations = rows.map(({ format, campaign: c }) => {
        const ownItem = payee && c.items.find((i) => i.creatorId === payee)
        const moves = ownItem
          ? c.stripeCheckout?.moves.filter((m) => m.itemId === ownItem.id)
          : undefined
        return {
          ...(moves?.length
            ? {
                payout: {
                  blocked: !!c.stripeCheckout?.blocked,
                  pending: moves.some((m) => m.state === 'pending'),
                  sentUsd: moves
                    .filter((m) => m.state === 'success')
                    .reduce((v, m) => v + (m.kind === 'payout' ? m.usd : -m.usd), 0),
                },
              }
            : {}),
          brand: c.brandName,
          short: c.orderNo.slice(-6),
          format,
          when: dateOf(c.items[0]?.scheduledFor ?? c.launchDate!),
          status: c.status,
          step: c.items[0]?.deliveryStatus ?? 'SELECTED',
        }
      })
    }
    filter = { storeId: store.id }
  } else filter = {}
  if (who.role !== 'operator' || !(await controls()).freeze) await expireInvites(filter)
  const [orders, count] = await Promise.all([
    db().smallOrder.findMany({
      where: filter,
      orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
      include: { events },
      take: 12,
      skip: (orderPage - 1) * 12,
    }),
    db().smallOrder.count({ where: filter }),
  ])
  result.orderPages = Math.max(1, Math.ceil(count / 12))
  result.orders = orders.map(describe)
  if (!focus && who.role === 'creator') {
    const groups = await db().smallOrder.groupBy({
      by: ['currency', 'stage'],
      where: filter,
      _sum: { paid: true, gross: true, fee: true },
    })
    for (const currency of ['CNY', 'USD'] as Currency[]) {
      const total = { currency, paid: 0, due: 0, frozen: 0 }
      for (const g of groups.filter((g) => g.currency === currency && g.stage !== 'pending')) {
        const net = g._sum.gross! - g._sum.fee!
        if (g.stage === 'disputed') total.frozen += net
        else {
          total.paid += g._sum.paid!
          if (!closed.includes(g.stage)) total.due += net - g._sum.paid!
        }
      }
      if (
        (demo && result.store?.offers.some((x) => x.currency === currency)) ||
        total.paid ||
        total.due ||
        total.frozen
      )
        result.totals.push(total)
    }
  }
  return result
}

export function dbConflict(e: unknown): never {
  if (e instanceof Prisma.PrismaClientKnownRequestError) {
    if (e.code === 'P2002') throw new Problem(409, 'CONFLICT', '账号、档期或发布链接已被占用')
    if (e.code === 'P2025' || e.code === 'P2034') throw new Problem(409, 'VERSION_CONFLICT', conflict)
  }
  throw e
}
