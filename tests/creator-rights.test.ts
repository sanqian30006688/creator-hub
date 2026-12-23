import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appealMessage, eraseMessage, isRights, rightsDeadline } from '../src/domain/creator-rights'

test('creator rights requests have fixed deadlines and message layout', () => {
  const at = new Date('2026-12-17T00:00:00Z')
  assert.equal(rightsDeadline('ERASE', at).toISOString(), '2027-01-16T00:00:00.000Z')
  assert.equal(rightsDeadline('APPEAL', at).toISOString(), '2026-12-31T00:00:00.000Z')
  assert.ok(isRights('ERASE') && isRights('APPEAL') && !isRights('BUG'))
  assert.equal(eraseMessage('ALL', '  ').split('\n').length, 2)
  assert.match(eraseMessage('PROFILE', '只删主页'), /补充：只删主页$/)
  assert.match(appealMessage('ADMISSION', ' 作品被误判为转载 '), /理由：作品被误判为转载$/)
})

test('retention notice shown to creators matches SPEC 4.5', async () => {
  const { readFileSync } = await import('node:fs')
  const { retentionNotice, backupDays } = await import('../src/domain/creator-rights')
  const spec = readFileSync('SPEC.md', 'utf8')
  const section = spec.slice(spec.indexOf('### 4.5'), spec.indexOf('<a id="ai"></a>'))
  for (const days of ['180 天', '12 个月', '6 年', '办结后 2 年', backupDays + ' 天'])
    assert.ok(section.includes(days), 'SPEC 4.5 缺少 ' + days)
  const notice = retentionNotice.map(([, v]) => v).join('\n')
  for (const days of ['180 天', '12 个月', '6 年', '2 年', backupDays + ' 天'])
    assert.ok(notice.includes(days), '达人须知缺少 ' + days)
})

test('backup prune keeps the newest backup and only drops ones past the window', async () => {
  process.argv = ['node', 'prune', 'demo']
  const { expired } = await import('../scripts/backup-prune')
  const now = Date.parse('2026-12-17T00:00:00Z')
  const names = ['2026-10-01T03-00-00.000Z.xsb', '2026-12-16T03-00-00.000Z.xsb', 'notes.txt']
  assert.deepEqual(expired(names, now), ['2026-10-01T03-00-00.000Z.xsb'])
  assert.deepEqual(expired(['2026-01-01T03-00-00.000Z.xsb'], now), [])
})
