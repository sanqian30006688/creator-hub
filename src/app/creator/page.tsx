import { redirect } from 'next/navigation'
import { mode } from '@/server/config'
import { pageAccess } from '@/server/protection'
import { DealWorkspace } from '@/components/deals/workspace'
export const dynamic = 'force-dynamic'
export const metadata = { title: '达人工作台', robots: { index: false, follow: false } }
export default async function Page() {
  if (mode() === 'x_review') redirect('/admin')
  if (!(await pageAccess())) redirect('/beta')
  return <DealWorkspace role="creator" />
}
