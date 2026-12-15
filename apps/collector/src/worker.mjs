import { setTimeout } from 'node:timers/promises'
import { connectionStringFromFile, database, ready } from '@statusrook/db'

const signal = new AbortController()
process.once('SIGINT', () => signal.abort())
process.once('SIGTERM', () => signal.abort())
const pool = database(await connectionStringFromFile('COLLECTOR_DB_URL_FILE'))
let announced = false
try {
  while (!signal.signal.aborted) {
    if (await ready(pool)) {
      await pool.query(`INSERT INTO ingest.heartbeat(worker,build,catalog_hash,seen_at,pending_count)
        VALUES('collector','foundation','empty',clock_timestamp(),0)
        ON CONFLICT(worker) DO UPDATE SET seen_at=excluded.seen_at`)
      if (!announced) {
        console.log('StatusRook collector started')
        announced = true
      }
    }
    await setTimeout(5000, undefined, { signal: signal.signal })
  }
} catch (error) {
  if (!signal.signal.aborted) {
    console.error('StatusRook collector stopped after a database error')
    process.exitCode = 1
  }
} finally {
  await pool.end()
}
