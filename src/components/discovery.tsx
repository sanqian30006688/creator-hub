import Link from 'next/link'
import type { Card } from '@/domain/catalog'
import { money, storeAvatar } from '@/domain/deals'
import { range } from '@/domain/metrics'
export const portraitId = (c: Card) => (c.store ? storeAvatar(c.store.id) : c.publicId)
export function discoveryPrice(c: Card) {
  if (!c.store) return range(c.price)
  const first = c.store.rates[0]
  return (
    money(first.gross, first.currency).replace(/\.00$/, '') + (c.store.rates.length > 1 ? ' 起' : '')
  )
}
export function StoreAction({ card, primary = false }: { card: Card; primary?: boolean }) {
  const id = card.store?.id ?? card.alternateStoreId
  if (!id && !card.own) return null
  return card.own ? (
    <span className="ownListing" title="本人不能给自己下单">
      本人 · 仅预览
    </span>
  ) : (
    <Link
      className={primary ? 'primary' : 'add'}
      href={'/deals?store=' + encodeURIComponent(id ?? '')}
      onClick={(e) => e.stopPropagation()}
    >
      查看档期 →
    </Link>
  )
}
