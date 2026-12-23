import { PrismaClient } from '@/generated/prisma/client'
import { PrismaPg } from '@prisma/adapter-pg'
import { checkConfig, mode } from './config'
export function checkDemo() {
  checkConfig()
  if (mode() !== 'demo') throw Error('种子与演示测试只能操作 demo 环境')
}
const local = globalThis as unknown as { hubPool?: { client: PrismaClient; url: string } }
export function db() {
  checkConfig()
  const url = process.env.DATABASE_URL!
  if (local.hubPool && local.hubPool.url !== url) throw Error('切换数据库后请重启服务')
  local.hubPool ??= {
    url,
    client: new PrismaClient({ adapter: new PrismaPg({ connectionString: url, max: 8 }) }),
  }
  return local.hubPool.client
}
