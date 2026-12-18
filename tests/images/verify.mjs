// Execute inside the exact app image, with no source mount.
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { readdirSync } from 'node:fs'
import { setTimeout } from 'node:timers/promises'
import { database, connectionStringFromFile } from './packages/db/src/index.mjs'

assert.deepEqual(readdirSync('/run/secrets').sort(), ['app', 'signing'])
const base = 'http://app:8080'
const get = (path) => fetch(base + path, { signal: AbortSignal.timeout(5000) })
assert.match(await (await get('/')).text(), /StatusRook/i)
for (const path of ['live', 'ready']) {
  assert.deepEqual(await (await get('/api/v1/' + path)).json(), { ok: true })
}
assert.equal((await get('/api/v1/overview')).status, 401)
const token = execFileSync('node', ['apps/app/src/cli/host.mjs', 'setup-token'], { encoding: 'utf8' }).trim()
const claim = () =>
  fetch(base + '/api/v1/setup', {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: process.env.PUBLIC_URL },
    body: JSON.stringify({
      token,
      name: 'Test Admin',
      email: 'owner@example.org',
      zone: 'UTC',
      password: randomBytes(24).toString('hex'),
    }),
    signal: AbortSignal.timeout(20000),
  })
assert.equal((await claim()).status, 201)
assert.equal((await claim()).status, 409)
assert.deepEqual(await (await get('/api/v1/setup')).json(), { claimed: true })

const pool = database(await connectionStringFromFile('APP_DB_URL_FILE'))
try {
  for (let attempt = 0; attempt < 30; attempt++) {
    const {
      rows: [row],
    } = await pool.query(`SELECT catalog_hash FROM ingest.heartbeat
      WHERE worker='collector' AND seen_at>now()-interval '15 seconds'`)
    if (row) {
      assert.match(row.catalog_hash, /^[a-f0-9]{64}$/)
      break
    }
    assert.ok(attempt < 29, 'Collector did not report a fresh catalog heartbeat')
    await setTimeout(1000)
  }
} finally {
  await pool.end()
}
console.log('Verified readiness, owner setup, replay denial and collector heartbeat')
