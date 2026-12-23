export const admissionRules = { followers: 500, ageDays: 90, originalDays: 30 } as const
const dayMs = 86_400_000

export type Admission = {
  status: 'eligible' | 'below' | 'unknown'
  followers: number | null
  ageDays: number | null
}
export type XSnapshot = { followers: number; createdAt: number; checkedAt: number }

export function assessAdmission(snapshot: XSnapshot | null, now = Date.now()): Admission {
  const unknown: Admission = { status: 'unknown', followers: null, ageDays: null }
  if (!snapshot) return unknown
  const { followers, createdAt, checkedAt } = snapshot
  if (
    ![followers, createdAt, checkedAt].every(Number.isSafeInteger) ||
    followers < 0 ||
    createdAt <= 0 ||
    createdAt > checkedAt ||
    checkedAt > now ||
    now - checkedAt >= 8 * 3600_000
  )
    return unknown
  const ageDays = Math.floor((now - createdAt) / dayMs)
  const eligible = followers >= admissionRules.followers && ageDays >= admissionRules.ageDays
  return { status: eligible ? 'eligible' : 'below', followers, ageDays }
}

export function admissionHint(a: Admission) {
  if (a.status === 'unknown') return '本次登录缺少有效的 X 核验数据。请重新使用本人 X 账号登录后再试。'
  if (a.status === 'eligible')
    return (
      '粉丝数和账号年龄已达标，请提交近 ' + admissionRules.originalDays + ' 天的本人原创作品供审核。'
    )
  const needs = []
  if (a.followers !== null && a.followers < admissionRules.followers)
    needs.push('还差 ' + (admissionRules.followers - a.followers) + ' 位粉丝')
  if (a.ageDays !== null && a.ageDays < admissionRules.ageDays)
    needs.push(
      '账号还需满 ' +
        admissionRules.ageDays +
        ' 天（还差 ' +
        (admissionRules.ageDays - a.ageDays) +
        ' 天）',
    )
  return needs.join('，') + '。达标后请用 X 重新登录。品牌投放不受影响。'
}
