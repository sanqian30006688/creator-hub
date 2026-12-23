import type { NextRequest } from 'next/server'
import { handleInbox } from '@/server/inbox'
function handle(req: NextRequest) {
  return handleInbox(req, false)
}
export { handle as GET, handle as POST }
