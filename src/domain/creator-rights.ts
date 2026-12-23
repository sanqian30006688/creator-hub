// Creator data rights: requests a creator files about their own data (SPEC 4.5).
// They share the Feedback table so operators handle them in one queue, but carry
// their own categories, deadlines and a fixed message layout.

export const rightsCategories = ['ERASE', 'APPEAL'] as const
export type RightsCategory = (typeof rightsCategories)[number]

export const rightsLabels: Record<RightsCategory, string> = {
  ERASE: '申请删除资料',
  APPEAL: '评分异议',
}

// Days operators have to answer. X removal notices keep their own 24 hour limit (SPEC 4.4).
export const rightsDeadlineDays: Record<RightsCategory, number> = { ERASE: 30, APPEAL: 14 }

// Retention periods shown to creators. Must match the table in SPEC 4.5 word for word.
export const backupDays = 35
export const retentionNotice = [
  ['X 公开资料', '授权期内；没有授权期限的，最后一次同步后 180 天'],
  ['作品样本与互动指标', '只保留当前样本窗口内的作品，滚出窗口即清理'],
  ['评分与估价', '与所依据的样本同期，重新计算时覆盖，不保留历史评分'],
  ['联系方式', '合作需要期间；你要求或 12 个月无合作即清空'],
  ['入驻申请内容', '账号存续期间；退回或暂停超过 12 个月清理自述和样稿'],
  ['订单、资金流水和发票', '按英国会计和税务要求保留 6 年，删除时只去掉个人内容'],
  ['删除和申诉申请', '办结后 2 年'],
  ['加密备份', '已删除的资料最迟 ' + backupDays + ' 天后随旧备份一起删除'],
] as const

export const eraseScopes = {
  ALL: '删除我在平台上的全部资料（达人主页、作品分析、评分、入驻申请）',
  PROFILE: '只删除公开展示的达人主页和作品分析，保留账号',
} as const
export type EraseScope = keyof typeof eraseScopes

export const appealTargets = {
  SCORE: '真实互动分 / 指标评分',
  ADMISSION: '入驻审核结果',
  PRICE: '估价或报价区间',
  OTHER: '其他评价',
} as const
export type AppealTarget = keyof typeof appealTargets

export function isRights(category: string): category is RightsCategory {
  return (rightsCategories as readonly string[]).includes(category)
}

export function rightsDeadline(category: RightsCategory, filedAt: Date) {
  return new Date(filedAt.getTime() + rightsDeadlineDays[category] * 86_400_000)
}

// Layout stored in Feedback.message, so the operator console needs no new fields.
export function eraseMessage(scope: EraseScope, note: string) {
  return ['【申请删除资料】', '范围：' + eraseScopes[scope], note.trim() && '补充：' + note.trim()]
    .filter(Boolean)
    .join('\n')
}

export function appealMessage(target: AppealTarget, reason: string) {
  return ['【评分异议】', '对象：' + appealTargets[target], '理由：' + reason.trim()].join('\n')
}
