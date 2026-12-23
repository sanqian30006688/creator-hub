import { mode } from '@/server/config'
import { redirect } from 'next/navigation'
import { BetaPortal } from '@/components/beta'
export const dynamic = 'force-dynamic'
export const metadata = { title: '公测账号' }
export default async function Beta({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  if (mode() === 'x_review') redirect('/admin')
  return <BetaPortal issue={(await searchParams).error} />
}
