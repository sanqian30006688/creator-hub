import 'dotenv/config'
import { setTimeout as delay } from 'node:timers/promises'
import { work } from '../src/server/jobs'
import { db } from '../src/server/db'
do {
  await work()
  if (process.argv.includes('--once')) break
  await delay(10000)
} while (true)
await db().$disconnect()
