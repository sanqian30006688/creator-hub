import { fixture } from '../src/adapters/fixtures'
import { quote } from '../src/domain/metrics'
import type { Card } from '../src/domain/catalog'
export function assetsForTest(): Card[] {
  return ['C01', 'C02', 'C03'].map((id) => {
    const { p, metrics, estimated } = fixture(id, Date.now())
    return {
      ...metrics,
      publicId: id,
      version: 1,
      displayName: id,
      lang: p.lang,
      niches: [p.tag],
      price: quote(p.fixed ?? null, null, Date.now(), estimated),
      asOf: '2026-12-12',
      style: p.style,
      profile: p.profile,
      products: p.products,
      works: p.works,
      examples: [],
    }
  })
}
