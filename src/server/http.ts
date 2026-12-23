import { appEntry, allowedHost } from './entry'
import type { Prisma } from '@/generated/prisma/client'
import { NextRequest, NextResponse } from 'next/server'
import { randomBytes, createHmac } from 'node:crypto'
import { z } from 'zod'
import { db } from './db'
import { checkConfig, mode } from './config'
export class Problem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly fields?: unknown,
  ) {
    super(message)
  }
}
export function guard(
  ok: unknown,
  message = '请刷新重试',
  code = 'INVALID_TRANSITION',
  status = 409,
  fields?: unknown,
): asserts ok {
  if (!ok) throw new Problem(status, code, message, fields)
}
export function digest(data: unknown) {
  return createHmac('sha256', process.env.SESSION_SECRET!).update(JSON.stringify(data)).digest('hex')
}
export const random = () => randomBytes(32).toString('base64url')
export function productHash(p: { description?: string; productUrl?: string }) {
  return digest([p.description || '', p.productUrl || ''])
}
export function reply(data: unknown, status = 200, meta?: unknown) {
  return NextResponse.json({ data, meta }, { status, headers: { 'Cache-Control': 'private, no-store' } })
}
export async function body<T>(req: NextRequest, schema: z.ZodType<T>) {
  guard(
    req.headers.get('content-type')?.includes('application/json'),
    '请提交 JSON',
    'INVALID_INPUT',
    400,
  )
  guard(Number(req.headers.get('content-length')) < 64000, '请求过大', 'INVALID_INPUT', 400)
  let value: unknown
  const reader = req.body?.getReader()
  guard(reader, '无法读取请求', 'INVALID_INPUT', 400)
  try {
    const chunks: Uint8Array[] = []
    let length = 0
    while (true) {
      const part = await reader.read()
      if (part.done) break
      length += part.value.byteLength
      if (length >= 64000) {
        await reader.cancel()
        throw new Problem(413, 'INVALID_INPUT', '请求过大')
      }
      chunks.push(part.value)
    }
    value = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch (e) {
    if (e instanceof Problem) throw e
    throw new Problem(400, 'INVALID_INPUT', '无法读取请求')
  }
  return schema.parse(value)
}
export const adminCookie = () => (mode() === 'demo' ? 'hub_admin' : 'hub_admin_' + mode())
export async function auth(req: NextRequest) {
  const raw = req.cookies.get(adminCookie())?.value
  const session = raw && (await db().adminSession.findUnique({ where: { tokenHash: digest(raw) } }))
  guard(
    session && session.actor === 'operator:mfa' && session.expiresAt > new Date(),
    '请先登录运营后台',
    'AUTH_REQUIRED',
    401,
  )
  if (req.method !== 'GET')
    guard(req.headers.get('x-csrf') === digest(['csrf', raw]), '请刷新后台后重试', 'CSRF', 403)
  return { session, csrf: digest(['csrf', raw]) }
}
export async function endpoint(req: NextRequest, fn: () => Promise<NextResponse>) {
  try {
    checkConfig()
    guard(allowedHost(req.headers), '访问地址不匹配', 'ORIGIN', 403)
    guard(req.nextUrl.search.length < 5000, '参数过长', 'INVALID_INPUT', 400)
    if (req.method !== 'GET') {
      const origin = req.headers.get('origin')
      guard(origin && appEntry()?.origins.includes(origin), '请求来源无效', 'ORIGIN', 403)
    }
    return await fn()
  } catch (e) {
    const error =
      e instanceof Problem
        ? e
        : e instanceof z.ZodError
          ? new Problem(
              422,
              'INVALID_INPUT',
              e.issues[0].message.match(/[\u4e00-\u9fa5]/)
                ? e.issues[0].message
                : '请检查输入格式与必填项',
              e.issues.map((i) => i.path.join('.')),
            )
          : new Problem(500, 'INTERNAL_ERROR', '暂时无法处理，请稍后重试')
    const requestId = random().slice(0, 10)
    if (error.status === 500)
      console.error('request', requestId, (e as Error)?.name, (e as { code?: string })?.code)
    const res = NextResponse.json(
      { error: { requestId, code: error.code, message: error.message, fields: error.fields } },
      { status: error.status, headers: { 'Cache-Control': 'no-store' } },
    )
    if (error.status === 429)
      res.headers.set('Retry-After', String((error.fields as { retryAfter?: number })?.retryAfter ?? 60))
    if (
      [401, 403, 429].includes(error.status) &&
      !(error.code === 'AUTH_REQUIRED' && req.method === 'GET')
    ) {
      const where = { day: new Date(new Date().toISOString().slice(0, 10)), code: error.code }
      await db()
        .securityCount.upsert({
          where: { day_code: where },
          update: { count: { increment: 1 } },
          create: { ...where, count: 1 },
        })
        .catch(() => {})
    }
    return res
  }
}
export async function rate(
  key: string,
  max: number,
  minutes: number,
  client: Pick<Prisma.TransactionClient, 'rateCounter'> = db(),
) {
  const bucket = Math.floor(Date.now() / (60000 * minutes))
  const id = digest([key, bucket])
  const row = await client.rateCounter.upsert({
    where: { id },
    create: { id, count: 1, expiresAt: new Date((bucket + 1) * 60000 * minutes) },
    update: { count: { increment: 1 } },
  })
  guard(row.count <= max, '操作过于频繁，请稍后重试', 'RATE_LIMITED', 429, {
    retryAfter: Math.max(1, Math.ceil((+row.expiresAt - Date.now()) / 1000)),
  })
}
