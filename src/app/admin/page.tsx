import { mode } from '@/server/config'
export const dynamic = 'force-dynamic'
import { Admin } from '@/components/admin'
export default function Page() {
  return <Admin mode={mode()} />
}
