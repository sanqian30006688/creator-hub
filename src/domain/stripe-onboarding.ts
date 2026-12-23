// Explicit Accounts v2 transfer requests, outside the Express Dashboard presets.
// Only the API can confirm an individual account's eligibility.
export const crossBorderRegions = { US: '美国', CA: '加拿大' } as const

// Recipient jurisdictions, independent of the payout bank or its currency.
export const transferRegions = {
  ...crossBorderRegions,
  DK: '丹麦',
  BG: '保加利亚',
  HR: '克罗地亚',
  LI: '列支敦士登',
  HU: '匈牙利',
  LU: '卢森堡',
  CY: '塞浦路斯',
  AT: '奥地利',
  GR: '希腊',
  DE: '德国',
  IT: '意大利',
  LV: '拉脱维亚',
  NO: '挪威',
  CZ: '捷克',
  SK: '斯洛伐克',
  SI: '斯洛文尼亚',
  BE: '比利时',
  FR: '法国',
  PL: '波兰',
  IE: '爱尔兰',
  EE: '爱沙尼亚',
  SE: '瑞典',
  CH: '瑞士',
  GI: '直布罗陀',
  LT: '立陶宛',
  RO: '罗马尼亚',
  FI: '芬兰',
  GB: '英国',
  NL: '荷兰',
  PT: '葡萄牙',
  ES: '西班牙',
  MT: '马耳他',
} as const

export function isTransferRegion(value: unknown): value is keyof typeof transferRegions {
  return typeof value === 'string' && Object.hasOwn(transferRegions, value)
}

export function stripeRedirectAllowed(path: 'creator' | 'buyer', url: string) {
  try {
    const dest = new URL(url)
    if (dest.username || dest.password || dest.protocol !== 'https:' || dest.port) return false
    return path === 'creator'
      ? dest.hostname === 'connect.stripe.com' || dest.hostname === 'accounts.stripe.com'
      : dest.hostname === 'checkout.stripe.com' || dest.hostname === 'pay.stripe.com'
  } catch {
    return false
  }
}
