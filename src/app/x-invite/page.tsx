import { notFound } from 'next/navigation'
import { mode } from '@/server/config'
import { XInvite } from '@/components/x-invite'
export const dynamic = 'force-dynamic'
export const metadata = {
  title: '订阅合作提醒',
  robots: { index: false, follow: false },
  referrer: 'no-referrer' as const,
}
export default function Page() {
  if (mode() !== 'direct') notFound()
  return <XInvite />
}
