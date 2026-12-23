import { redirect } from 'next/navigation'
import { mode } from '@/server/config'
import { DealWorkspace } from '@/components/deals/workspace'
export const dynamic = 'force-dynamic'
export const metadata = {
  title: '达人审核与历史单',
  robots: { index: false, follow: false },
}
export default async function Page() {
  if (mode() === 'x_review') redirect('/admin')
  return <DealWorkspace role="operator" />
}
