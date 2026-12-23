import { mode } from '@/server/config'
export const dynamic = 'force-dynamic'
import { Admin } from '@/components/admin'
export default async function Page({ params }: { params: Promise<{ id: string }> }) {
  return <Admin mode={mode()} orderId={(await params).id} />
}
