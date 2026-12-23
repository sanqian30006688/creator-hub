import { allowedHost } from './server/entry'
import { NextRequest, NextResponse } from 'next/server'
import { randomBytes } from 'node:crypto'

import { allowSource, requestSource, windowLimiter } from './server/request-limits'

const allowed = windowLimiter()
export function proxy(req: NextRequest) {
  const path = req.nextUrl.pathname
  const api = path.startsWith('/api/')
  const deny = (status: number, code: string, message: string) =>
    NextResponse.json(
      { error: { code, message } },
      {
        status,
        headers: { 'Cache-Control': 'no-store', ...(status === 429 ? { 'Retry-After': '60' } : {}) },
      },
    )
  if (!allowedHost(req.headers)) return deny(403, 'ORIGIN', '访问地址不匹配')
  if (
    api &&
    req.headers.get('sec-fetch-site') === 'cross-site' &&
    !path.startsWith('/api/login/callback/')
  )
    return deny(403, 'ORIGIN', '请求来源无效')
  if (api && Number(req.headers.get('content-length')) >= 64000)
    return deny(413, 'INVALID_INPUT', '请求过大')
  if (req.nextUrl.search.length >= 5000 || path.length > 1024)
    return deny(414, 'INVALID_INPUT', '请求地址过长')
  if (api && !['GET', 'HEAD', 'POST', 'PATCH', 'DELETE', 'OPTIONS'].includes(req.method))
    return deny(405, 'METHOD', '不支持的请求方式')
  const source = requestSource(req.headers)
  if (source && !allowSource(source, path, req.method))
    return deny(429, 'RATE_LIMITED', '当前网络请求过于频繁，请稍后再试')
  const login = path.startsWith('/api/login/') || path === '/api/admin/session'
  if (
    !allowed(
      path === '/api/admin/session'
        ? 'operator'
        : path === '/api/login/session'
          ? 'session'
          : login
            ? 'login'
            : path.startsWith('/api/admin/')
              ? 'admin'
              : api
                ? 'public'
                : 'html',
      login ? 160 : api ? 900 : 300,
    )
  ) {
    return deny(429, 'RATE_LIMITED', '请求过于频繁，请稍后重试')
  }
  if (api) return NextResponse.next()
  const nonce = randomBytes(18).toString('base64')
  const dev = process.env.NODE_ENV === 'development'
  const policy = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${dev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "object-src 'none'",
    "form-action 'self'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    dev ? "connect-src 'self' ws:" : "connect-src 'self'",
  ].join('; ')
  const headers = new Headers(req.headers)
  headers.set('Content-Security-Policy', policy)
  const response = NextResponse.next({ request: { headers } })
  response.headers.set('Content-Security-Policy', policy)
  response.headers.set('Cache-Control', 'private, no-store')
  return response
}
export const config = {
  matcher: ['/((?!_next/static|_next/webpack-hmr|icon.svg|favicon.ico).*)'],
}
