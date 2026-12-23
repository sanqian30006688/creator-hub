import { redirect } from 'next/navigation'
import { mode } from '@/server/config'
import { pageAccess } from '@/server/protection'
import { Orders } from '@/components/client-orders'

export const dynamic = 'force-dynamic'
export const metadata = { title: '我的投放', robots: { index: false, follow: false } }
export default async function Page() {
  if (mode() === 'x_review') redirect('/admin')
  const member = await pageAccess()
  return <Orders demo={mode() === 'demo'} signedIn={!!member} />
}
