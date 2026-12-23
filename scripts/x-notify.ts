import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { parse } from 'dotenv'
import { personalChannel } from '../src/adapters/x-chat'
import { checkConfig } from '../src/server/config'
import { db } from '../src/server/db'
import { deliverNext } from '../src/server/x-delivery'
import { xStatus } from '../src/server/x-notices'

async function run() {
  Object.assign(process.env, parse(readFileSync('.local/direct.env')))
  checkConfig()
  if (!xStatus().automatic) {
    console.log('自动私信已关闭，未连接 X。')
    return
  }
  // Chat credentials are provided to this process only, never to Next or the regular worker.
  const client = db()
  let chat: Awaited<ReturnType<typeof personalChannel>> | undefined
  try {
    do {
      const filter = { owner: xStatus().owner, automatic: true }
      const work = await client.xSubscription.findFirst({
        where: {
          ...filter,
          OR: [
            { checkRequested: true, expiresAt: { gt: new Date() } },
            { confirmedAt: { not: null }, notices: { some: { state: 'pending' } } },
          ],
        },
        select: { id: true },
      })
      if (work) {
        chat ??= await personalChannel()
        const result = await deliverNext(chat)
        console.info('X Chat', result)
        if (result === 'review' || result === 'verification_failed') break
      }
      if (process.argv.includes('--once')) break
      await delay(15000)
    } while (true)
  } finally {
    chat?.close()
    await client.$disconnect()
  }
}
run().catch(() => {
  console.error('任务已停止，请检查 X 私信凭据、额度、紧急暂停和网络。')
  process.exitCode = 1
})
