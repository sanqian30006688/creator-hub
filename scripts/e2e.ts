import 'dotenv/config'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { execFileSync, spawn } from 'node:child_process'
import { setTimeout as delay } from 'node:timers/promises'
import { hash } from '@node-rs/argon2'
import { Client } from 'pg'
import { checkDemo } from '../src/server/db'

checkDemo()
const suite = process.argv.includes('--beta') ? 'tests/beta.e2e.ts' : 'tests/campaign.e2e.ts'
if (!existsSync('.next/BUILD_ID')) execFileSync('pnpm', ['build'], { stdio: 'inherit' })
const spare = createServer()
spare.listen(0, '127.0.0.1')
await once(spare, 'listening')
const port = String((spare.address() as { port: number }).port)
await new Promise<void>((resolve) => spare.close(() => resolve()))
const main = new Client({ connectionString: process.env.DATABASE_URL })
await main.connect()
const url = new URL(process.env.DATABASE_URL!)
const name = 'hub_demo_test_' + randomBytes(6).toString('hex')
url.pathname = '/' + name
const origin = 'http://127.0.0.1:' + port
const password = randomBytes(22).toString('hex')
const env = {
  ...process.env,
  APP_ORIGIN: origin,
  X_NOTIFY_HANDLE: 'test_operator',
  ENABLE_X_CHAT: 'false',
  ENABLE_ALIPAY_BACKUP: process.argv.includes('--alipay') ? 'true' : 'false',
  ENABLE_STRIPE_SANDBOX: 'false',
  STRIPE_SANDBOX_KEY: '',
  STRIPE_SANDBOX_ACCOUNT: '',
  DATABASE_URL: url.href,
  DIRECT_URL: url.href,
  SETUP_PASSWORD: password,
  ADMIN_PASSWORD_HASH: Buffer.from(await hash(password)).toString('base64url'),
  SESSION_SECRET: randomBytes(32).toString('hex'),
  DATA_ENCRYPTION_KEY: randomBytes(32).toString('hex'),
  NEXT_TELEMETRY_DISABLED: '1',
}
let server: ReturnType<typeof spawn> | undefined
await main.query('CREATE DATABASE "' + name + '"')
try {
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { env, stdio: 'pipe' })
  execFileSync('pnpm', ['exec', 'tsx', 'prisma/seed.ts'], { env, stdio: 'pipe' })
  server = spawn(
    process.execPath,
    ['node_modules/next/dist/bin/next', 'start', '--hostname', '127.0.0.1', '--port', port],
    { env, stdio: 'inherit' },
  )
  for (let n = 0; n < 60; n++) {
    if (server.exitCode !== null) throw Error('测试服务器启动失败')
    if ((await fetch(origin + '/admin').catch(() => null))?.ok) break
    await delay(250)
  }
  execFileSync('pnpm', ['exec', 'tsx', '--test', suite], { env, stdio: 'inherit' })
} finally {
  if (server?.exitCode === null) {
    const closed = once(server, 'exit')
    server.kill('SIGTERM')
    await closed
  }
  await main.query('DROP DATABASE "' + name + '" WITH (FORCE)')
  await main.end()
}
