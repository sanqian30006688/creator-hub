import { brand } from './brand'
import type { Currency } from './deals'
import type { Billing } from './finance'

export type Customer = Pick<Billing, 'buyer' | 'buyerAddress' | 'buyerTaxId' | 'buyerRegion'>
export const buyerRegions = ['US', 'outside_US', 'unknown'] as const

// Test documents only. Never derive the region from currency, name or free-form address.
export const sampleIssuer = {
  seller: brand.invoice.seller,
  sellerRegistration: brand.invoice.registration,
  sellerAddress: brand.invoice.address,
  proposedCollector: brand.merchant + ' · Stripe',
  sellerEmail: brand.billingEmail,
}

export function sampleBilling(customer: Customer, serviceDate: string): Billing {
  return {
    ...sampleIssuer,
    buyer: customer.buyer,
    buyerAddress: customer.buyerAddress,
    buyerTaxId: customer.buyerTaxId || '',
    buyerRegion: customer.buyerRegion ?? 'unknown',
    service: 'Creator marketing services',
    serviceZh: '达人推广服务',
    serviceDate,
    taxBps: customer.buyerRegion === 'outside_US' ? 0 : null,
  }
}

export type Paper = {
  number: string
  original: string | null
  tax?: number | null
  amount: number
  date: string
}
export type BuyerStatement = {
  orderNo: string
  gross: number
  refunded: number
  currency: Currency
  paidOn: string
  method: 'Stripe test payment' | 'Simulated checkout'
  billing: Billing
  papers: Paper[]
  csrf: string
  revision: string
}
export const price = (amount: number, currency: Currency) =>
  currency +
  ' ' +
  (amount / 100).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
