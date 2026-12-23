import { notFound } from 'next/navigation'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { Results } from '@/components/client-orders'
import type { ClientOrder } from '@/domain/report'
import { mode } from '@/server/config'

export const dynamic = 'force-dynamic'
export const metadata = { title: '投放报告示例', robots: { index: false, follow: false } }

// This standalone example never reads or modifies orders, grants or dashboard metrics.
const example: ClientOrder = {
  orderNo: 'XS-DEMO',
  brandName: '示例品牌 · 代码审查助手',
  createdOn: '2026-12-01',
  launchDate: '2026-12-08',
  targetBudgetUsd: 1000,
  quotedTotalUsd: 820,
  paidAmountUsd: 820,
  paused: false,
  status: 'COMPLETED',
  items: [
    {
      publicId: 'C01',
      format: 'POST',
      deliveryStatus: 'VERIFIED',
      scheduledFor: '2026-12-08',
      link: null,
      report: {
        measuredOn: '2026-12-12',
        impressions: 10000,
        likes: 114,
        replies: 52,
        reposts: 12,
        bookmarks: 22,
      },
    },
    {
      publicId: 'C02',
      format: 'THREAD',
      deliveryStatus: 'VERIFIED',
      scheduledFor: '2026-12-09',
      link: null,
      report: {
        measuredOn: '2026-12-12',
        impressions: 8000,
        likes: 86,
        replies: 48,
        reposts: 8,
        bookmarks: 18,
      },
    },
  ],
}
export default function Example() {
  if (mode() !== 'demo') notFound()
  return (
    <main className="wrap clientOrders reportExample">
      <div className="line centerHeading">
        <div>
          <h1>投放报告示例</h1>
          <p>仅供预览 · 以下数据均为虚构，不计入经营看板。</p>
        </div>
        <Link className="link flexrow" href="/orders">
          <ArrowLeft size={15} />
          我的投放
        </Link>
      </div>
      <Results order={example} demo />
    </main>
  )
}
