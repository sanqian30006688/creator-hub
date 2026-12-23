import { Client } from 'pg'
import { createCipheriv, createDecipheriv, randomBytes, createHash } from 'node:crypto'
import { parse } from 'dotenv'
import { existsSync, readFileSync, mkdirSync, writeFileSync, readdirSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { gzipSync, gunzipSync } from 'node:zlib'
import assert from 'node:assert/strict'
import { checkConfig } from '../src/server/config'

const [action, profile = 'demo', file] = process.argv.slice(2)
assert(
  ['demo', 'direct', 'x_review'].includes(profile) && ['save', 'verify', 'restore'].includes(action),
)
const cfg = parse(readFileSync(profile === 'demo' ? '.env' : '.local/' + profile + '.env', 'utf8'))
assert.equal(cfg.APP_MODE, profile)
Object.assign(process.env, cfg)
checkConfig()
const dir = '.local/backups/' + profile
mkdirSync(dir, { recursive: true, mode: 0o700 })
const keyPath = '.local/' + profile + '.backup-key'
if (action === 'save' && !existsSync(keyPath))
  writeFileSync(keyPath, randomBytes(32), { flag: 'wx', mode: 0o600 })
const key = readFileSync(keyPath)
const header = Buffer.from('HUB1:' + profile)
const tables = [
  'Creator',
  'Tweet',
  'TweetReply',
  'BetaInvite',
  'Member',
  'CreatorStore',
  'SmallOrder',
  'SmallEvent',
  'SmallNotice',
  'SmallInvoice',
  'MailSubscription',
  'MailDispatch',
  'Feedback',
  'CampaignOrder',
  'CampaignItem',
  'OrderAccess',
  'FinanceEvent',
  'StripeRecipient',
  'StripeCheckout',
  'StripeMove',
  'StripeReceipt',
  'DeliveryReport',
  'Outreach',
  'Job',
  'AuditEvent',
  'BudgetDay',
  'ServiceCall',
  'Protection',
  'SecurityCount',
  'Exposure',
]
// No sessions, one-time login flows, browser order grants, cached recommendations or request counters.
const hash = (data: string) => createHash('sha256').update(data).digest('hex')
const migrations = async (c: Client) =>
  (
    await c.query(
      'SELECT migration_name, checksum FROM _prisma_migrations WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL ORDER BY migration_name',
    )
  ).rows
// Keep raw Postgres JSON text, including exact bigint values. Table names are a fixed allowlist.
async function snapshot(c: Client) {
  await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY')
  try {
    const rows: Record<string, string> = {}
    for (const t of tables) {
      rows[t] = (
        await c.query(
          `SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text),'[]'::jsonb)::text AS payload FROM "${t}" r`,
        )
      ).rows[0].payload
    }
    return {
      rows,
      profile,
      migrations: await migrations(c),
      fingerprint: hash(cfg.SESSION_SECRET + cfg.DATA_ENCRYPTION_KEY),
    }
  } finally {
    await c.query('ROLLBACK')
  }
}
const main = new Client({ connectionString: cfg.DATABASE_URL })
await main.connect()
try {
  if (action === 'save') {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', key, iv)
    cipher.setAAD(header)
    const data = Buffer.concat([
      cipher.update(gzipSync(JSON.stringify(await snapshot(main)))),
      cipher.final(),
    ])
    const name = dir + '/' + new Date().toISOString().replaceAll(':', '-') + '.xsb'
    writeFileSync(name, Buffer.concat([header, iv, cipher.getAuthTag(), data]), {
      flag: 'wx',
      mode: 0o600,
    })
    console.log('已加密备份', name)
  } else {
    const last =
      file ??
      readdirSync(dir)
        .filter((s) => s.endsWith('.xsb'))
        .sort()
        .at(-1)
    assert(last && /^[\dTZ.-]+\.xsb$/.test(last), '请指定本环境备份文件名')
    const blob = readFileSync(dir + '/' + last)
    assert(blob.subarray(0, header.length).equals(header))
    const bytes = blob.subarray(header.length)
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
    decipher.setAAD(header)
    decipher.setAuthTag(bytes.subarray(12, 28))
    const payload = JSON.parse(
      gunzipSync(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()])).toString(),
    )
    assert(
      payload.profile === profile &&
        payload.fingerprint === hash(cfg.SESSION_SECRET + cfg.DATA_ENCRYPTION_KEY),
      '配置与备份不匹配',
    )
    const name = 'hub_' + profile + '_restore_' + randomBytes(6).toString('hex')
    const url = new URL(cfg.DATABASE_URL)
    url.pathname = '/' + name
    await main.query('CREATE DATABASE "' + name + '"')
    let verified = false
    const target = new Client({ connectionString: url.href })
    try {
      execFileSync('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], {
        env: { ...process.env, DATABASE_URL: url.href, DIRECT_URL: url.href },
        stdio: 'pipe',
      })
      await target.connect()
      assert(
        JSON.stringify(await migrations(target)) === JSON.stringify(payload.migrations),
        '迁移版本不一致',
      )
      await target.query('BEGIN')
      for (const t of tables)
        await target.query(
          `INSERT INTO "${t}" SELECT * FROM jsonb_populate_recordset(NULL::"${t}",$1::jsonb)`,
          [payload.rows[t]],
        )
      await target.query('COMMIT')
      const copy = await snapshot(target)
      for (const t of tables) assert(hash(copy.rows[t]) === hash(payload.rows[t]), t + ' 内容校验失败')
      verified = true
      console.log(
        '恢复校验通过',
        tables.length,
        '张表',
        action === 'verify' ? '已完成隔离演练' : '新库 ' + name + '，未切换当前服务',
      )
    } finally {
      await target.end().catch(() => {})
      if (action === 'verify' || !verified) await main.query('DROP DATABASE "' + name + '" WITH (FORCE)')
    }
  }
} finally {
  await main.end()
}
