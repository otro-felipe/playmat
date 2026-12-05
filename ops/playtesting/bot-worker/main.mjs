import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { s3Store } from '../product/archive.mjs'
import { createBotTournamentService } from '../product/bot-tournaments-service.mjs'
import { readEngineRevision, validateBotVersion } from './runner.mjs'
import { startTournamentWorkers } from './service.mjs'

const { Pool } = createRequire(new URL('../product/package.json', import.meta.url))('pg')

async function main() {
  const connectionString = process.env.DATABASE_URL
  const bucket = process.env.PLAYMAT_S3_BUCKET
  const region = process.env.AWS_REGION
  if (!connectionString || !bucket || !region) throw new Error('Worker storage or queue configuration is missing')
  const concurrency = Number(process.env.PLAYMAT_BOT_WORKERS ?? 2)
  const engineRevision = await readEngineRevision()
  // Fail at boot if the configured engine is absent or does not implement the protocol.
  await validateBotVersion({
    deck: { main: [{ name: 'Mountain', count: 60 }], sideboard: [] },
    ruleset: { id: 'worker-check', archetype: 'worker-check', version: 1, rules: [] },
  })
  const store = s3Store({
    bucket, region, endpoint: process.env.PLAYMAT_S3_ENDPOINT,
    forcePathStyle: process.env.PLAYMAT_S3_FORCE_PATH_STYLE === 'true',
  })
  try {
    await store.probe()
  } catch {
    console.error('Solving MTG object-store readiness probe failed')
    throw new Error('Object store is not ready')
  }
  const controller = new AbortController()
  // Match the production product connection used to create and manage this queue.
  const pool = new Pool({
    connectionString, options: '-c search_path=playmat_product', max: concurrency + 2, connectionTimeoutMillis: 5000,
  })
  pool.on('error', () => console.warn('Solving MTG database connection interrupted'))
  const service = createBotTournamentService(pool)
  const worker = startTournamentWorkers({ service, store, engineRevision, concurrency, signal: controller.signal })
  const server = createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/healthz') {
      response.writeHead(404).end()
    } else {
      const status = worker.status()
      response.writeHead(status.ok ? 200 : 503, { 'content-type': 'application/json' }).end(JSON.stringify(status))
    }
  })
  server.listen(Number(process.env.PORT ?? '8080'), '::')
  const ready = setInterval(() => {
    const status = worker.status()
    if (!status.ok) return
    console.info('Solving MTG worker ready', JSON.stringify(status))
    clearInterval(ready)
  }, 500)
  for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, () => {
    clearInterval(ready)
    controller.abort()
    server.close()
    void worker.done.finally(() => pool.end())
  })
}

try {
  await main()
} catch {
  console.error('Solving MTG worker startup failed')
  process.exitCode = 1
}
