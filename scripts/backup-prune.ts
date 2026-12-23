// Deletes encrypted backups older than the retention window in SPEC 4.5, so data that was
// erased from the live database also disappears from backups within that window.
// Dry run by default; pass --apply to delete. Always keeps the newest backup.
import { readdirSync, unlinkSync } from 'node:fs'
import assert from 'node:assert/strict'
import { backupDays } from '../src/domain/creator-rights'

const args = process.argv.slice(2)
const profile = args.find((a) => !a.startsWith('--')) ?? 'demo'
const apply = args.includes('--apply')
assert(['demo', 'direct', 'x_review'].includes(profile), '未知环境')
const dir = '.local/backups/' + profile
const taken = (name: string) =>
  Date.parse(name.replace(/\.xsb$/, '').replace(/T(\d\d)-(\d\d)-(\d\d)/, 'T$1:$2:$3'))
export function expired(names: string[], now = Date.now(), days = backupDays) {
  const files = names.filter((n) => /^[\dTZ.-]+\.xsb$/.test(n) && !Number.isNaN(taken(n))).sort()
  return files.slice(0, -1).filter((n) => now - taken(n) > days * 86_400_000)
}
let names: string[] = []
try {
  names = readdirSync(dir)
} catch {
  console.log('没有备份目录', dir)
}
const old = expired(names)
for (const n of old) {
  if (apply) unlinkSync(dir + '/' + n)
  console.log((apply ? '已删除 ' : '将删除 ') + n)
}
console.log(
  old.length
    ? (apply ? '共删除 ' : '共 ') + old.length + ' 个超过 ' + backupDays + ' 天的备份'
    : '没有超过 ' + backupDays + ' 天的备份',
)
if (!apply && old.length) console.log('确认后加 --apply 执行删除')
