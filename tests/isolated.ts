import 'dotenv/config'
import { Client } from 'pg'
import { randomBytes } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { after } from 'node:test'
import { checkDemo, db } from '../src/server/db'
import { createModel } from '../src/adapters/claude'
import type { Meter } from '../src/server/budget'
export async function isolated(profile: 'demo' | 'direct' | 'x_review') {
  checkDemo()
  const connectionString = process.env.DATABASE_URL!
  const admin = new Client({ connectionString })
  const name = 'hub_' + profile + '_test_' + randomBytes(6).toString('hex')
  const url = new URL(connectionString)
  url.pathname = '/' + name
  await admin.connect()
  try {
    await admin.query('CREATE DATABASE "' + name + '"')
  } catch (e) {
    await admin.end()
    throw e
  }
  Object.assign(process.env, {
    DATABASE_URL: url.href,
    DIRECT_URL: url.href,
    APP_MODE: profile,
    ANTHROPIC_API_KEY: 'offline-test',
    X_API_BEARER_TOKEN: 'offline-test',
  })
  after(async () => {
    try {
      await db().$disconnect()
      await admin.query('DROP DATABASE "' + name + '"')
    } finally {
      await admin.end()
    }
  })
  execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { stdio: 'pipe' })
  globalThis.fetch = async () => {
    throw Error('unexpected network request')
  }
  return db()
}
export const fakeMeter: Meter = async (_, limit, fn) => {
  const result = await fn()
  if (result.cost > limit) throw Error('cost over limit')
  return result.value
}
export function fakeModel(output: (payload: string) => unknown) {
  return createModel(fakeMeter, async (_url, opts) => {
    const payload = JSON.parse(String(opts?.body)).messages[0].content
    return Response.json({
      content: [{ type: 'text', text: JSON.stringify(output(payload)) }],
      usage: { input_tokens: 100, output_tokens: 10 },
      stop_reason: 'end_turn',
    })
  })
}
export const rightsUntil = new Date(Date.now() + 86400000 * 10).toISOString().slice(0, 10)
