import { randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { hash } from '@node-rs/argon2'
import { parse } from 'dotenv'
export async function setup(profile = 'demo') {
  if (!['demo', 'direct', 'x_review'].includes(profile)) throw Error('无效模式')
  const sample = profile === 'demo'
  const target = sample ? '.env' : '.local/' + profile + '.env'
  const credentials = sample ? '.local/admin-password' : '.local/' + profile + '-password'
  const envFile = existsSync(target) ? target : '.env.example'
  let text = readFileSync(envFile, 'utf8')
  const config = parse(text)
  if (envFile === target && config.APP_MODE !== profile) throw new Error('模式和配置文件不匹配')
  mkdirSync('.local', { recursive: true, mode: 0o700 })
  const set = (key: string, value: string) => {
    const row = key + '=' + value
    text = new RegExp('^' + key + '=.*$', 'm').test(text)
      ? text.replace(new RegExp('^' + key + '=.*$', 'm'), () => row)
      : text + '\n' + row + '\n'
  }
  if (!config.ADMIN_PASSWORD_HASH) {
    const password = process.env.SETUP_PASSWORD || randomBytes(15).toString('base64url')
    if (!process.env.SETUP_PASSWORD) writeFileSync(credentials, password + '\n', { mode: 0o600 })
    set('ADMIN_PASSWORD_HASH', Buffer.from(await hash(password)).toString('base64url'))
  }
  for (const key of ['SESSION_SECRET', 'DATA_ENCRYPTION_KEY'])
    if (!config[key]) set(key, randomBytes(32).toString('hex'))
  if (envFile !== target) {
    const port = sample ? 55439 : profile === 'direct' ? 55440 : 55441
    set('APP_MODE', profile)
    if (!sample) set('APP_ORIGIN', 'http://127.0.0.1:' + (profile === 'direct' ? 3217 : 3218))
    const db =
      'postgresql://demo:' + randomBytes(24).toString('hex') + '@127.0.0.1:' + port + '/hub_' + profile
    set('DATABASE_URL', db)
    set('DIRECT_URL', db)
  }
  for (const key of [
    'GOOGLE_OAUTH_CLIENT_ID',
    'GOOGLE_OAUTH_CLIENT_SECRET',
    'X_OAUTH_CLIENT_ID',
    'X_OAUTH_CLIENT_SECRET',
  ]) {
    if (!(key in config)) set(key, '')
  }
  const parsed = parse(text)
  if (
    !/^postgresql:\/\/[^@]+@(localhost|127\.0\.0\.1):\d+\/hub_(demo|direct|x_review)(?:_test)?$/.test(
      parsed.DATABASE_URL,
    ) ||
    !['/hub_' + profile, '/hub_' + profile + '_test'].includes(new URL(parsed.DATABASE_URL).pathname) ||
    parsed.DIRECT_URL !== parsed.DATABASE_URL
  )
    throw Error('请检查本地数据库名是否与运行模式一致，两个 URL 需一致')
  if (envFile !== target || text !== readFileSync(target, 'utf8'))
    writeFileSync(target, text, { mode: 0o600 })
  console.info('本地配置就绪。后台密码使用 SETUP_PASSWORD 或见', credentials)
  return parsed
}
if (process.argv[1]?.endsWith('setup.ts')) await setup(process.argv[2])
