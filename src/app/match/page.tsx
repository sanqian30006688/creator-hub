import { features } from '@/server/config'
import { redirect } from 'next/navigation'
import { pageAccess } from '@/server/protection'
import { catalog } from '@/server/catalog'
import { Workspace } from '@/components/workspace'
export const dynamic = 'force-dynamic'
export default async function MatchPage() {
  const f = features()
  if (f.mode === 'x_review') redirect('/admin')
  const member = await pageAccess()
  return <Workspace services={f} account={member?.id} initial={member ? [] : await catalog()} matching />
}
