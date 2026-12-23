import EmbeddedPostgres from 'embedded-postgres'
import { existsSync, readdirSync, statSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { resolve } from 'node:path'
import { setup } from './setup'
const profile = process.argv[2] || 'demo'
const config = await setup(profile)
const demo = profile === 'demo'
const db = new URL(config.DATABASE_URL)
const dir = resolve(demo ? '.local/postgres' : '.local/postgres-' + profile)
const pg = new EmbeddedPostgres({
  databaseDir: dir,
  user: db.username,
  password: db.password,
  port: Number(db.port),
  persistent: true,
  autoRehydrateSymlinks: true,
  postgresFlags: ['-c', 'listen_addresses=127.0.0.1', '-k', '/tmp'],
  onLog: () => {},
  onError: console.error,
})
if (!existsSync(dir + '/PG_VERSION')) await pg.initialise()
await pg.start()
const run = (args: string[]) =>
  new Promise<void>((ok, fail) => {
    const child = spawn('pnpm', args, {
      stdio: 'inherit',
      env: { ...process.env, ...config, NEXT_TELEMETRY_DISABLED: '1' },
    })
    const stop = () => child.kill('SIGTERM')
    process.on('SIGTERM', stop)
    child.once('error', fail)
    child.once('exit', (code) => {
      process.off('SIGTERM', stop)
      if (code) fail(Error(args.join(' ') + ' failed'))
      else ok()
    })
  })
try {
  const conn = pg.getPgClient('postgres', '127.0.0.1')
  await conn.connect()
  const dbName = db.pathname.slice(1)
  const res = await conn.query('SELECT datname FROM pg_database WHERE datname=$1', [dbName])
  await conn.end()
  if (!res.rowCount) await pg.createDatabase(dbName)
  if (demo) await run(['db:prepare'])
  else {
    await run(['exec', 'prisma', 'migrate', 'deploy'])
    const build = '.next/BUILD_ID'
    const newer = (path: string): boolean => {
      const s = statSync(path)
      return s.isDirectory()
        ? readdirSync(path).some((file) => newer(path + '/' + file))
        : s.mtimeMs > statSync(build).mtimeMs
    }
    if (
      !existsSync(build) ||
      [
        'src/proxy.ts',
        'src/app',
        'src/components',
        'src/adapters',
        'src/contracts',
        'src/domain',
        'src/server',
        'prisma/schema.prisma',
        'next.config.ts',
        'package.json',
        'pnpm-lock.yaml',
      ].some(newer)
    )
      await run(['build'])
  }
  await run([
    'exec',
    'next',
    demo ? 'dev' : 'start',
    '--hostname',
    '127.0.0.1',
    '--port',
    new URL(config.APP_ORIGIN).port || '3216',
  ])
} finally {
  await pg.stop()
}
