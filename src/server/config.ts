import { appEntry } from './entry'
import { sourceFor, type Features, type Mode, type Provider } from '@/domain/modes'
export function mode(): Mode {
  const m = process.env.APP_MODE
  if (m === 'demo' || m === 'direct' || m === 'x_review') return m
  throw Error('APP_MODE 必须使用 demo、direct 或 x_review')
}
export function cap(id: Provider | 'X_CHAT') {
  const value = Number(process.env[id + '_DAILY_CAP_MICROS'])
  return Number.isSafeInteger(value) && value > 0 ? value : 0
}
export function enabled(id: Provider) {
  return process.env[id === 'X' ? 'ENABLE_X_READ' : 'ENABLE_CLAUDE'] === 'true'
}
export function configured(id: Provider) {
  return !!process.env[id === 'X' ? 'X_API_BEARER_TOKEN' : 'ANTHROPIC_API_KEY']?.trim()
}
export function admissionEnabled() {
  return mode() === 'direct' && process.env.ENABLE_CREATOR_ADMISSION !== 'false'
}
export function alipayBackup() {
  return process.env.ENABLE_ALIPAY_BACKUP === 'true' && (mode() === 'demo' || features().liveOrders)
}
export function features(): Features {
  const m = mode(),
    e = process.env
  return {
    mode: m,
    web: m === 'direct' && e.ENABLE_WEB_FETCH === 'true',
    liveOrders: m === 'direct' && e.ENABLE_LIVE_ORDERS === 'true',
    x:
      m === 'x_review' &&
      enabled('X') &&
      configured('X') &&
      !!cap('X') &&
      !!e.X_APPROVAL_REFERENCE?.trim(),
    claude: m !== 'demo' && enabled('CLAUDE') && configured('CLAUDE') && !!cap('CLAUDE'),
  }
}
export function source() {
  return sourceFor[mode()]
}
export function checkConfig() {
  const m = mode(),
    e = process.env
  const dbPattern = new RegExp(
    '^postgresql://[^@/?#]+@(127\\.0\\.0\\.1|localhost):\\d+/hub_' + m + '(?:_test(?:_[a-f0-9]{12})?)?$',
  )
  if (
    !e.DATABASE_URL ||
    !dbPattern.test(e.DATABASE_URL) ||
    e.DIRECT_URL !== e.DATABASE_URL ||
    !e.DATA_ENCRYPTION_KEY ||
    e.DATA_ENCRYPTION_KEY.length < 32 ||
    !e.SESSION_SECRET ||
    e.SESSION_SECRET.length < 32 ||
    !appEntry()
  )
    throw Error('请使用独立的本地数据库和配置，检查应用模式、入口域名或端口、会话密钥和数据库名称')
  if (
    (m !== 'direct' && (e.ENABLE_LIVE_ORDERS !== 'false' || e.ENABLE_WEB_FETCH !== 'false')) ||
    (m !== 'x_review' && e.ENABLE_X_READ !== 'false') ||
    (m === 'demo' && e.ENABLE_CLAUDE !== 'false')
  )
    throw Error('当前模式不允许此项集成')
}
export function scope(
  c: { source: string; rights: unknown; rightsUntil: Date | null },
  name: string,
  now = Date.now(),
) {
  const scopes = (c.rights as { scopes?: unknown } | null)?.scopes
  return (
    c.source === source() &&
    Array.isArray(scopes) &&
    scopes.includes(name) &&
    (c.rightsUntil ? +c.rightsUntil > now : c.source === 'DEMO')
  )
}
