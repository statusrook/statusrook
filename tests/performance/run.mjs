import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { setTimeout as wait } from 'node:timers/promises'
import { chromium } from '@playwright/test'
import { database, migrate, transaction } from '../../packages/db/src/index.mjs'
import { buildServer } from '../../apps/app/src/api/server.mjs'
import { setupToken } from '../../apps/app/src/auth/accounts.mjs'
import { keyring, seal } from '../../apps/app/src/notifications/secrets.mjs'
import { startNotifications } from '../../apps/app/src/notifications/dispatch.mjs'
import { reduce } from '../../apps/collector/src/reduce/incidents.mjs'
import { record } from '../../apps/collector/src/adapters/common.mjs'

const [address, duration, keyringFile] = process.argv.slice(2)
assert.match(address, /^127\.0\.0\.1:\d+$/)
assert.match(process.env.BENCH_PASSWORD, /^[a-f0-9]{48}$/)
const connect = (role) =>
  database(
    'postgresql://statusrook_' + role + ':' + process.env.BENCH_PASSWORD + '@' + address + '/statusrook',
  )
const owner = connect('owner'),
  pool = connect('app'),
  collector = connect('collector')
delete process.env.BENCH_PASSWORD
const origin = 'http://127.0.0.1:8080'
const secret = () => randomBytes(32).toString('hex')
const password = secret(),
  email = 'bench@example.org'
const config = { requestLimits: { read: 10000, write: 10000 }, origin, secret: secret(), development: true, pollFloor: 300, pauseDelivery: false }
const server = await buildServer(pool, config)
let browser,
  stop,
  done = false,
  cookie
const api = [],
  ui = [],
  delivery = [],
  ages = []
function stats(values) {
  assert.ok(values.length)
  values.sort((a, b) => a - b)
  const percentile = (q) => Math.round(values[Math.ceil(values.length * q) - 1] * 10) / 10
  return {
    samples: values.length,
    p50: percentile(0.5),
    p95: percentile(0.95),
    p99: percentile(0.99),
    max: percentile(1),
  }
}
try {
  await migrate(owner)
  await owner.query(await readFile(new URL('seed.sql', import.meta.url), 'utf8'))
  const raw = { active: 'bench', keys: { bench: randomBytes(32).toString('base64') } }
  await writeFile(keyringFile, JSON.stringify(raw), { flag: 'wx', mode: 0o600 })
  const id = randomUUID(),
    wrapped = seal(id, { synthetic: true }, keyring(raw))
  await pool.query(
    `INSERT INTO app.channel(id,kind,label,key_id,nonce,encrypted_config,enabled)
    VALUES($1,'webhook','Bench',$2,$3,$4,true)`,
    [id, wrapped.keyId, wrapped.nonce, wrapped.ciphertext],
  )
  await pool.query('INSERT INTO app.rule_channel SELECT id,$1 FROM app.rule', [id])
  const base = await server.listen({ host: '127.0.0.1', port: 0 })
  const post = (path, body) =>
    fetch(base + path, {
      method: 'POST',
      headers: { origin, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })
  const setup = await post('/api/v1/setup', {
    email,
    password,
    token: await setupToken(pool),
    name: 'Bench',
    zone: 'UTC',
  })
  assert.equal(setup.status, 201)
  browser = await chromium.launch()
  const page = await browser.newPage()
  await page.route('**/*', (route) =>
    route
      .request()
      .url()
      .startsWith(base + '/')
      ? route.continue()
      : route.abort(),
  )
  async function login() {
    const response = await post('/api/auth/sign-in/email', { email, password })
    assert.equal(response.status, 200)
    const signed = response.headers.getSetCookie().find((value) => value.startsWith('statusrook-dev='))
    assert.ok(signed)
    cookie = signed.split(';')[0]
    await page
      .context()
      .addCookies([
        { url: base, name: 'statusrook-dev', value: cookie.slice(cookie.indexOf('=') + 1), httpOnly: true },
      ])
    await page.goto(base + '/?view=overview')
    await page.waitForFunction(() => document.querySelectorAll('article').length === 250, null, {
      timeout: 8000,
    })
  }
  await login()
  const source = (await owner.query("SELECT id,provider_id FROM catalog.source WHERE provider_id='bench-1'"))
    .rows[0]
  let committed, attempt
  stop = await startNotifications(pool, {
    keyringFile,
    transports: {
      webhook: async () => {
        if (attempt === undefined) attempt = performance.now()
        return { status: 204 }
      },
    },
  })
  const start = performance.now(),
    end = start + Number(duration) * 1000
  let loginAt = start,
    refreshAt = start + 300000,
    peak = 0
  let checkpoint = start + 60000
  async function readers() {
    while (!done && performance.now() < end) {
      await Promise.all(
        Array.from({ length: 10 }, async () => {
          const before = performance.now()
          const response = await fetch(base + '/api/v1/overview', {
            headers: { cookie },
            signal: AbortSignal.timeout(10000),
          })
          assert.equal(response.status, 200)
          assert.equal((await response.json()).items.length, 250)
          api.push(performance.now() - before)
        }),
      )
      const {
        rows: [row],
      } = await pool.query(`SELECT coalesce(extract(epoch FROM now()-min(created_at))*1000,0) AS age
        FROM app.delivery WHERE state IN ('pending','leased')`)
      ages.push(Number(row.age))
      peak = Math.max(peak, process.memoryUsage().rss)
      if (performance.now() >= checkpoint && checkpoint < end) {
        await report(false)
        checkpoint = checkpoint === start + 60000 ? start + 3600000 : checkpoint + 3600000
      }
      await wait(1000)
    }
  }
  async function changes() {
    let n = 0
    while (!done && performance.now() < end) {
      const tick = performance.now()
      if (tick - loginAt > 10 * 3600000) {
        await login()
        loginAt = tick
      }
      if (tick >= refreshAt) {
        await collector.query(
          "UPDATE ingest.poll SET last_valid=now(),valid_until=now()+interval '900 seconds',due_at=now()+interval '300 seconds'",
        )
        refreshAt = tick + 300000
      }
      const open = ++n % 2 === 1,
        impact = open ? 'major' : 'operational'
      attempt = undefined
      await transaction(collector, async (db) => {
        const date = new Date()
        await db.query(
          'UPDATE facts.state SET impact=$1,observed_at=now(),since_at=now() WHERE source_id=$2',
          [impact, source.id],
        )
        await reduce(
          db,
          { ...source, source: { key: 'feed' }, last_valid: date },
          [
            record({
              key: 'probe',
              change: String(n),
              phase: open ? 'open' : 'resolved',
              impact,
              scope: [{ kind: 'component', key: 'api' }],
              reported: date.toISOString(),
            }),
          ],
          date,
        )
      })
      committed = performance.now()
      await page.waitForFunction(
        (expected) =>
          Array.from(document.querySelectorAll('article')).some(
            (card) =>
              card.querySelector('h3')?.textContent === 'Bench 1' &&
              card.querySelector('p')?.textContent.startsWith(expected + ' · fresh'),
          ),
        impact,
        { timeout: 12000 },
      )
      ui.push(performance.now() - committed)
      while (attempt === undefined && performance.now() - committed < 31000) await wait(80)
      assert.ok(attempt >= committed, 'Missing first delivery')
      delivery.push(attempt - committed)
      await wait(Math.max(0, Math.min(tick + 10500, end) - performance.now()))
    }
  }
  await Promise.all([readers(), changes()])
  await report(true)
  async function report(final) {
    const { rows } = await owner.query(`SELECT extract(epoch FROM a.started_at-d.created_at)*1000 AS age
    FROM app.attempt a JOIN app.delivery d ON d.id=a.delivery_id WHERE a.ordinal=1`)
    const result = {
      final,
      utc: new Date().toISOString(),
      queuedBeforeLeaseMs: stats(rows.map((r) => Number(r.age))),
      seconds: Math.round((performance.now() - start) / 1000),
      sources: 250,
      readers: 10,
      apiMs: stats(api),
      uiMs: stats(ui),
      firstAttemptMs: stats(delivery),
      sampledQueueAgeMs: stats(ages),
      peakNodeRssMiB: Math.ceil(peak / 1048576),
      dbBytes: Number(
        (await owner.query('SELECT pg_database_size(current_database()) AS bytes')).rows[0].bytes,
      ),
    }
    console.log(JSON.stringify(result))
    if (final)
      assert.ok(
        result.apiMs.p95 < 500 && result.uiMs.p95 < 5000 && result.firstAttemptMs.p95 < 30000,
        'Latency target missed',
      )
  }
} finally {
  done = true
  await browser?.close()
  await stop?.()
  await server.close()
  await Promise.all([pool.end(), collector.end(), owner.end()])
}
