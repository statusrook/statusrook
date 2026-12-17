import { betterStack, mappedComponents } from './adapters/components.mjs'
import { setTimeout } from 'node:timers/promises'
import { connectionStringFromFile, database, ready } from '@statusrook/db'
import { runtimeCatalog } from './catalog/local.mjs'
import { htmlStatus } from './adapters/html.mjs'
import { synchronize } from './catalog/sync.mjs'
import { claim, finish, plan } from './poll/leases.mjs'
import { conditional, evaluate } from './poll/result.mjs'
import { pollTracker } from './poll/tracker.mjs'
import { request } from './poll/http.mjs'
import { summary } from './adapters/statuspage.mjs'
import { googleCloud, instatusSummary } from './adapters/cloud.mjs'
import { feed } from './adapters/xml.mjs'

const controller = new AbortController()
const { signal } = controller
process.once('SIGINT', () => controller.abort())
process.once('SIGTERM', () => controller.abort())
const catalog = await runtimeCatalog()
const policy = plan(catalog)
const pool = database(await connectionStringFromFile('COLLECTOR_DB_URL_FILE'))
const pending = new Map()
const parsers = new Map([
  ['statuspage', summary],
  ['json', mappedComponents],
  ['html', htmlStatus],
  ['better-stack', betterStack],
  ['gcp', googleCloud],
  ['instatus', instatusSummary],
  ['atom', feed('atom')],
  ['rss', feed('rss')],
  ['aws', feed('aws')],
  ['azure', feed('azure')],
])

function warn(warnings) {
  for (const warning of warnings ?? []) console.warn(warning.code, warning.id)
}

async function poll(job) {
  const parser = parsers.get(job.source.adapter)
  let result = { error: 'unsupported-adapter' }
  try {
    if (job.source.adapter === 'custom-api') {
      result = await pollTracker(job, pending, signal, request)
    } else if (parser) {
      const response = await request(job.source, conditional(job), signal)
      result = evaluate(job, response, new Date(), parser)
      result.bytes = response.body?.length
    }
  } catch {
    result = { error: 'transport' }
  }
  if (!signal.aborted) {
    const warnings = await finish(pool, job, result)
    if (warnings && result.pending) pending.set(job.id, result.pending)
    warn(warnings)
  }
}

let restart = true
try {
  while (!signal.aborted) {
    if (await ready(pool)) {
      if (restart) warn(await synchronize(pool, catalog))
      const jobs = await claim(pool, policy, { restart })
      await pool.query(
        `INSERT INTO ingest.heartbeat(worker,build,catalog_hash,seen_at,last_cycle_at,pending_count)
        SELECT 'collector',$2,$1,now(),now(),count(*) FROM ingest.poll
        WHERE NOT suspended AND NOT quarantined AND due_at<=now() AND (lease_until IS NULL OR lease_until<=now())
        ON CONFLICT(worker) DO UPDATE SET build=excluded.build,seen_at=excluded.seen_at,catalog_hash=excluded.catalog_hash,
          last_cycle_at=excluded.last_cycle_at,pending_count=excluded.pending_count`,
        [catalog.digest, process.env.STATUSROOK_REVISION ?? 'development'],
      )
      if (restart) console.log('StatusRook collector started')
      restart = false
      await Promise.all(jobs.map(poll))
    }
    await setTimeout(5000, undefined, { signal })
  }
} catch {
  if (!signal.aborted) {
    controller.abort()
    console.error('StatusRook collector stopped after a database error')
    process.exitCode = 1
  }
} finally {
  await pool.end()
}
