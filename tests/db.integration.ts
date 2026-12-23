import 'dotenv/config'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { db, checkDemo } from '../src/server/db'
import { project } from '../src/server/catalog'
checkDemo()
const client = db()
after(() => client.$disconnect())
test('T01/T04 fixed ten seeds exist, personal data is removed even when present', async () => {
  const all = await client.creator.findMany({ where: { publicId: { startsWith: 'C' }, source: 'DEMO' } })
  assert.equal(all.length, 10)
  const row = all.find((c) => c.publicId === 'C09')!
  assert.equal(row.username, 'private_C09')
  const c = project({ ...row, isActive: true })!
  assert.doesNotMatch(JSON.stringify(c), /private_|example.invalid|verifiedPrice|contactEmail|username/)
  assert.equal(project({ ...row, isActive: false }), null)
  assert.equal(project({ ...row, rights: { scopes: [] } }), null)
  assert.equal(project({ ...row, rightsUntil: new Date(0) }), null)
  assert.equal(project({ ...row, source: 'X_API' }), null)
})
test('T16 local demo blocks paid providers and external DBs', () => {
  for (const [key, v] of Object.entries({
    APP_MODE: 'x_review',
    ENABLE_X_READ: 'true',
    ENABLE_CLAUDE: 'true',
    ENABLE_LIVE_ORDERS: 'true',
    DATABASE_URL: 'postgresql://remote.com/main',
  })) {
    const prev = process.env[key]
    try {
      process.env[key] = v
      assert.throws(checkDemo)
    } finally {
      process.env[key] = prev
    }
  }
})
