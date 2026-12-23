import { secureCookie } from '@/server/entry'
import type { NextRequest, NextResponse } from 'next/server'
import type { Prisma } from '@/generated/prisma/client'
import { db } from './db'
import { digest, guard, random } from './http'
import { mode } from './config'

const keyName = () => 'hub_orders_' + mode()
const lifetime = 30 * 86400
export const codeHash = (orderNo: string, code: string) => digest(['receipt', orderNo, code])

// A visitor cookie for matching or an administrator session never confers receipt access.
export function reader(req: NextRequest) {
  const cookie = req.cookies.get(keyName())?.value
  if (!cookie || !/^[\w-]{43}\.[a-f0-9]{64}$/.test(cookie)) return null
  const [token, mac] = cookie.split('.')
  return digest(['browser', mode(), token]) === mac ? cookie : null
}

export function setReader(res: NextResponse, req: NextRequest, cookie: string | null) {
  res.cookies.set(keyName(), cookie ?? '', {
    httpOnly: true,
    sameSite: 'strict',
    secure: secureCookie(req),
    path: '/api/',
    maxAge: cookie ? lifetime : 0,
  })
  return res
}

export async function grant(tx: Prisma.TransactionClient, req: NextRequest, campaignId: string) {
  const token = random()
  const cookie = reader(req) ?? token + '.' + digest(['browser', mode(), token])
  const id = { campaignId, sessionHash: digest(cookie) }
  const expiresAt = new Date(Date.now() + lifetime * 1000)
  await tx.orderGrant.upsert({
    where: { sessionHash_campaignId: id },
    create: { ...id, expiresAt },
    update: { expiresAt },
  })
  return cookie
}

export async function restore(
  req: NextRequest,
  orderNo: string,
  code: string,
  memberId: string | null = null,
) {
  return db().$transaction(async (tx) => {
    // Use the same order lock as rotation, so an old code cannot regrant a revoked session.
    await tx.$queryRaw`SELECT id FROM "CampaignOrder" WHERE "orderNo"=${orderNo} FOR UPDATE`
    const record = await tx.orderAccess.findFirst({
      where: { campaign: { orderNo, memberId }, codeHash: codeHash(orderNo, code) },
      select: { campaignId: true },
    })
    guard(record, '订单号或查询码不正确，请核对最新回执', 'INVALID_RECEIPT', 403)
    return grant(tx, req, record.campaignId)
  })
}

export async function rotateCode(id: string, expectedVersion: number) {
  guard(mode() !== 'x_review', '核验环境不开放投放', 'SOURCE_NOT_ALLOWED', 403)
  return db().$transaction(async (tx) => {
    await tx.$queryRaw`SELECT id FROM "CampaignOrder" WHERE id=${id} FOR UPDATE`
    const order = await tx.campaignOrder.findUnique({
      where: { id, version: expectedVersion },
      select: { orderNo: true },
    })
    guard(order, '订单已变更，请刷新后重试', 'VERSION_CONFLICT')
    const code = random()
    const hash = codeHash(order.orderNo, code)
    await tx.orderAccess.upsert({
      where: { campaignId: id },
      create: { campaignId: id, codeHash: hash },
      update: { codeHash: hash },
    })
    await tx.orderGrant.deleteMany({ where: { campaignId: id } })
    await tx.xSubscription.deleteMany({ where: { campaignId: id } })
    const updated = await tx.campaignOrder.update({
      where: { id },
      data: { version: { increment: 1 } },
      select: { version: true },
    })
    await tx.auditEvent.create({
      data: { actor: 'operator', entityType: 'order', entityId: id, action: 'rotateCode', details: {} },
    })
    return { ...updated, orderNo: order.orderNo, code }
  })
}
