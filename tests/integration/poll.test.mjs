import { htmlStatus } from '../../apps/collector/src/adapters/html.mjs'
import { sourcesSql } from '../../apps/app/src/api/evidence.mjs'
import { pollTracker } from '../../apps/collector/src/poll/tracker.mjs'
import { feed } from '../../apps/collector/src/adapters/xml.mjs'
import { betterStack } from '../../apps/collector/src/adapters/components.mjs'
import { monitorTimeline } from '../../apps/app/src/api/evidence.mjs'
import test from 'node:test'
import assert from 'node:assert/strict'
import { database, migrate } from '../../packages/db/src/index.mjs'
import { synchronize } from '../../apps/collector/src/catalog/sync.mjs'
import { claim, finish, plan } from '../../apps/collector/src/poll/leases.mjs'
import { conditional, evaluate } from '../../apps/collector/src/poll/result.mjs'
import { summary } from '../../apps/collector/src/adapters/statuspage.mjs'

test('PG17 catalog, shared quotas, fencing and evidence', async (t) => {
  const connect = (role) => database('postgresql://statusrook_' + role + ':fixture-only@postgres/statusrook_poll')
  const owner = connect('owner'),
    app = connect('app'),
    pool = connect('collector')
  t.after(() => Promise.all([owner.end(), app.end(), pool.end()]))
  await migrate(owner)
  const source = {
    key: 'feed',
    endpoint: 'https://example.org/summary',
    adapter: 'statuspage',
    coverage: 'snapshot',
    intervalSeconds: 300,
    minimumSeconds: 60,
    requestsPerHour: 12,
    staleAfterSeconds: 900,
  }
  const provider = {
    id: 'demo',
    name: 'Demo',
    category: 'cloud',
    homepage: 'https://example.org/',
    capabilities: ['components'],
    sources: [source],
    digest: 'ab'.repeat(32),
  }
  const catalog = { providers: [provider] }
  const policy = plan(catalog)
  const query = async (sql) => (await pool.query(sql)).rows
  const poll = async () => (await query('SELECT * FROM ingest.poll'))[0]
  await synchronize(pool, catalog)
  const versions = 'SELECT p.xmin,s.xmin AS source FROM catalog.provider p,catalog.source s'
  const initial = await query(versions)
  await synchronize(pool, catalog)
  assert.deepEqual(await query(versions), initial)
  await app.query("INSERT INTO watch.monitor(name,provider_id) VALUES('first','demo'),('second','demo')")
  let now = new Date(Date.now() + 1000)
  const advance = (seconds) => {
    now = new Date(+now + seconds * 1000)
  }
  const opts = { time: () => now, random: () => 0.5 }
  const next = () => claim(pool, policy, opts)
  const save = (job, response) => finish(pool, job, evaluate(job, response, now, summary), opts)
  const good = (id) => ({
    status: 200,
    headers: { etag: '"v1"', 'content-type': 'application/json' },
    body: Buffer.from(
      JSON.stringify({
        page: { id: 'demo' },
        status: { indicator: 'none' },
        incidents: [],
        scheduled_maintenances: [],
        components: [{ id, name: 'API', status: 'operational' }],
      }),
    ),
  })
  assert.deepEqual(await next(), [])
  assert.equal(+(await poll()).due_at - now, 7500)
  advance(8)
  const jobs = (await Promise.all([next(), next()])).flat()
  assert.equal(jobs.length, 1)
  const [expired] = jobs
  const [{ id: monitorId }] = await query('SELECT id FROM watch.monitor LIMIT 1')
  await app.query(`INSERT INTO watch.period(monitor_id,revision,start_at,frozen_selection) VALUES($1,1,$2,$3)`, [
    monitorId,
    now,
    { components: [], regions: [], includeUnspecified: false },
  ])
  advance(31)
  assert.deepEqual(await next(), [])
  advance(269)
  const [first] = await next()
  assert.deepEqual(await save(first, good('old')), [])
  assert.equal(await save(expired, good('lost')), null)
  assert.equal(+(await poll()).due_at - now, 315000)
  await app.query(
    `INSERT INTO watch.selection SELECT m.id,m.provider_id,d.id FROM watch.monitor m,catalog.dimension d`,
  )
  advance(315)
  const [second] = await next()
  assert.equal(conditional(second).etag, '"v1"')
  await save(second, { status: 304, headers: {} })
  const evidence = await poll()
  assert.deepEqual(evidence.last_valid, now)
  const [extended] = await query('SELECT * FROM facts.segment')
  assert.equal(extended.impact, 'operational')
  assert.deepEqual(extended.valid_through, evidence.valid_until)
  advance(315)
  const [third] = await next()
  await save(third, { status: 304, headers: { etag: '"other"' } })
  assert.equal((await poll()).etag, null)
  advance(315)
  const [fourth] = await next()
  await save(fourth, { ...good('old'), body: Buffer.from('{}') })
  assert.deepEqual((await poll()).last_valid, evidence.last_valid)
  assert.deepEqual((await poll()).snapshot_hash, evidence.snapshot_hash)
  advance(1260)
  const [fifth] = await next()
  const retry = new Date(+now + 6000000)
  await save(fifth, { status: 429, headers: { 'retry-after': retry.toUTCString() } })
  assert.equal(
    +(await query('SELECT blocked_until FROM ingest.origin'))[0].blocked_until,
    Date.parse(retry.toUTCString()),
  )
  advance(6000)
  const [sixth] = await next()
  const response = good('new')
  const payload = JSON.parse(response.body)
  payload.incidents.push({
    id: 'outage',
    status: 'investigating',
    impact: 'major',
    components: [{ id: 'new' }],
    created_at: now.toISOString(),
    updated_at: now.toISOString(),
  })
  response.body = Buffer.from(JSON.stringify(payload))
  // Fail after both the reducer and the validator write, just before commit.
  await owner.query(`CREATE FUNCTION ingest.interrupt_test() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN RAISE EXCEPTION 'fixture failure'; END $$;
    CREATE TRIGGER stop_test BEFORE INSERT ON ingest.hour FOR EACH ROW EXECUTE FUNCTION ingest.interrupt_test()`)
  await assert.rejects(save(sixth, response), /fixture failure/)
  assert.deepEqual((await poll()).last_valid, evidence.last_valid)
  assert.deepEqual(await query('SELECT upstream_key FROM catalog.dimension WHERE retired_at IS NULL'), [
    { upstream_key: 'old' },
  ])
  for (const table of ['incident', 'incident_scope', 'revision', 'event']) {
    assert.deepEqual(await query('SELECT FROM facts.' + table), [])
  }
  await owner.query('DROP TRIGGER stop_test ON ingest.hour')
  const warnings = await save(sixth, response)
  assert.deepEqual(await query('SELECT type FROM facts.event'), [{ type: 'opened' }])
  assert.equal(warnings[0].code, 'retired-dimension')
  const [gap] = await query("SELECT * FROM facts.segment WHERE evidence_kind='gap' AND end_at IS NOT NULL")
  assert.deepEqual(gap.start_at, evidence.valid_until)
  assert.deepEqual(gap.end_at, now)
  const [affected] = await query("SELECT impact FROM facts.state WHERE impact<>'unknown'")
  assert.equal(affected.impact, 'partial')
  const historical = await monitorTimeline(app, monitorId, extended.start_at, new Date(+now + 60000))
  assert.equal(historical.impacted, 60000)
  assert.equal(historical.unknown, +now - evidence.valid_until)
  assert.equal(
    (
      await query(`SELECT FROM watch.selection s JOIN catalog.dimension d ON d.id=s.dimension_id
    WHERE d.retired_at IS NOT NULL AND upstream_key='old'`)
    ).length,
    2,
  )
  advance(316)
  await pool.query(
    `INSERT INTO ingest.request_window(quota_key,reserved_at)
    SELECT 'https://example.org',$1 FROM generate_series(1,12)`,
    [now],
  )
  assert.deepEqual(await next(), [])
  advance(3600)
  const [pending] = await next()
  await app.query('UPDATE watch.monitor SET enabled=false')
  const before = await poll()
  assert.equal(await save(pending, good('disabled')), null)
  assert.deepEqual(await next(), [])
  assert.deepEqual((await poll()).last_valid, before.last_valid)
  await synchronize(pool, { providers: [] })
  assert.equal((await query('SELECT FROM catalog.source WHERE retired_at IS NULL')).length, 0)
})

test('eight global leases, one per origin and shared budgets across hosts', async (t) => {
  const pool = database('postgresql://statusrook_collector:fixture-only@postgres/statusrook_poll')
  const app = database('postgresql://statusrook_app:fixture-only@postgres/statusrook_poll')
  t.after(() => Promise.all([app.end(), pool.end()]))
  const catalog = {
    providers: Array.from({ length: 11 }, (_, index) => ({
      id: 'host' + index,
      name: 'Host ' + index,
      category: 'cloud',
      homepage: 'https://example.org',
      digest: 'cd'.repeat(32),
      capabilities: [],
      sources: [
        {
          key: 'feed',
          endpoint: 'https://feed' + (index === 1 ? 0 : index) + '.example.org/' + index,
          quotaGroup: index === 2 || index === 3 ? 'shared' : undefined,
          adapter: 'statuspage',
          coverage: 'snapshot',
          intervalSeconds: 60,
          minimumSeconds: 60,
          requestsPerHour: 60,
          staleAfterSeconds: 180,
        },
      ],
    })),
  }
  await synchronize(pool, catalog)
  await app.query(`INSERT INTO watch.monitor(name,provider_id)
    SELECT name,id FROM catalog.provider WHERE retired_at IS NULL`)
  let now = new Date(Date.now() + 20000000)
  const opts = { time: () => now, random: () => 0.5, restart: true }
  const next = () => claim(pool, plan(catalog), opts)
  assert.deepEqual(await next(), [])
  now = new Date(+now + 29000)
  assert.deepEqual(await next(), [])
  now = new Date(+now + 1000)
  const jobs = (await Promise.all([next(), next()])).flat()
  assert.equal(jobs.length, 8)
  assert.equal(new Set(jobs.map((j) => j.origin)).size, 8)
  assert.equal(new Set(jobs.map((j) => j.source.quotaGroup ?? j.origin)).size, 8)
  for (const job of jobs) await finish(pool, job, { error: 'transport' }, opts)
  const remaining = await next()
  assert.equal(remaining.length, 1)
  assert.equal(new Set([...jobs, ...remaining].map((j) => j.source.quotaGroup ?? j.origin)).size, 9)
  await finish(pool, remaining[0], { error: 'transport' }, opts)
  now = new Date(+now + 59000)
  assert.deepEqual(await next(), [])
  now = new Date(+now + 1000)
  assert.equal((await next()).length, 2)
})

test('Better Stack cache age limits poll and segment freshness across revalidation', async t => {
  const pool = database('postgresql://statusrook_collector:fixture-only@postgres/statusrook_poll')
  const app = database('postgresql://statusrook_app:fixture-only@postgres/statusrook_poll')
  t.after(() => Promise.all([app.end(), pool.end()]))
  const source = { key: 'feed', endpoint: 'https://cached.example.org/index.json', adapter: 'better-stack',
    coverage: 'snapshot', intervalSeconds: 300, minimumSeconds: 300, requestsPerHour: 12, staleAfterSeconds: 900 }
  const catalog = { providers: [{ id: 'cached', name: 'Cached', category: 'cloud',
    homepage: 'https://cached.example.org/', digest: 'ef'.repeat(32), capabilities: ['components'], sources: [source] }] }
  await synchronize(pool, catalog)
  await app.query("INSERT INTO watch.monitor(name,provider_id) VALUES('Cached','cached')")
  let now = new Date(Date.now() + 30000000)
  const opts = { time: () => now, random: () => 0.5 }
  const next = () => claim(pool, plan(catalog), opts)
  const ref = { id: 'api', type: 'status_page_resource' }
  const body = Buffer.from(JSON.stringify({
    data: { id: 'page', type: 'status_page', relationships: { resources: { data: [ref] } } },
    included: [{ ...ref, attributes: { public_name: 'API', status: 'degraded' } }],
  }))
  assert.deepEqual(await next(), [])
  for (const [status, age, elapsed] of [[200, 60, 8], [304, 375, 315]]) {
    now = new Date(+now + elapsed * 1000)
    const [job] = await next()
    const headers = { age: String(age), etag: '"v1"', 'content-type': 'application/json' }
    const result = evaluate(job, { status, headers, body: status === 200 ? body : undefined }, now, betterStack)
    assert.deepEqual(await finish(pool, job, result, opts), [])
    const { rows: [row] } = await app.query(`SELECT valid_until,valid_through,impact FROM ingest.poll
      JOIN facts.segment USING(source_id) WHERE source_id=$1 AND end_at IS NULL`, [job.id])
    assert.equal(+row.valid_until - now, (900 - age) * 1000)
    assert.deepEqual(row.valid_through, row.valid_until)
    assert.equal(row.impact, 'degraded')
  }
})

test('public events preserve open incidents and publish only complete, budgeted tracker cycles', async t => {
  const pool = database('postgresql://statusrook_collector:fixture-only@postgres/statusrook_poll')
  const app = database('postgresql://statusrook_app:fixture-only@postgres/statusrook_poll')
  t.after(() => Promise.all([app.end(), pool.end()]))
  const pending = new Map()
  let now = new Date(Date.now() + 50000000)
  const opts = { time: () => now, random: () => 0 }
  for (const adapter of ['aws', 'azure', 'custom-api']) {
    const tracker = adapter === 'custom-api'
    const endpoint = tracker ? 'https://api.github.com/repos/example/status/issues' : 'https://' + adapter + '.example.org/feed'
    const source = { key: 'events', endpoint, adapter, coverage: 'events',
      intervalSeconds: 300, minimumSeconds: 300, requestsPerHour: 12, staleAfterSeconds: 900 }
    const catalog = { providers: [{ id: adapter, name: adapter, category: 'cloud', homepage: 'https://example.org/',
      digest: 'bc'.repeat(32), capabilities: ['incidents'], sources: [source] }] }
    await synchronize(pool, catalog)
    await app.query('INSERT INTO watch.monitor(name,provider_id) VALUES($1,$1)', [adapter])
    const policy = plan(catalog)
    assert.deepEqual(await claim(pool, policy, opts), [])
    const query = async sql => (await app.query(sql, [adapter])).rows
    const incidents = () => query('SELECT phase FROM facts.incident WHERE provider_id=$1')
    async function cycle(payload) {
      now = new Date(+now + 301000)
      const [job] = await claim(pool, policy, opts)
      const response = { status: 200, headers: { 'content-type': tracker ? 'application/json' : 'application/rss+xml' },
        body: Buffer.from(tracker ? JSON.stringify(payload) : '<rss><channel>' + payload + '</channel></rss>') }
      const result = tracker
        ? await pollTracker(job, pending, new AbortController().signal, async () => response)
        : evaluate(job, response, now, feed(adapter))
      assert.equal(result.error, undefined)
      assert.deepEqual(await finish(pool, job, result, opts), [])
      if (result.pending) pending.set(job.id, result.pending)
      assert.deepEqual(await claim(pool, policy, opts), [])
    }
    await cycle(tracker ? [] : '') // Initial baseline stays silent.
    if (tracker) {
      const first = Array.from({ length: 30 }, (_, i) => ({ number: i + 1, labels: [{ name: 'incident' }],
        created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', closed_at: null, state: 'open' }))
      const baseline = now
      await cycle(first)
      assert.deepEqual(await incidents(), [])
      assert.deepEqual(await query('SELECT last_valid FROM ingest.poll p JOIN catalog.source s ON s.id=p.source_id WHERE provider_id=$1'),
        [{last_valid: baseline}])
      await cycle([])
      await cycle(first)
      await cycle([])
      assert.equal((await incidents()).length, 30)
      assert.equal((await query("SELECT * FROM facts.event e JOIN catalog.source s ON s.id=e.source_id WHERE provider_id=$1")).length, 30)
      const [usage] = await query(`SELECT sum(attempts)::int attempts,sum(valid)::int valid FROM ingest.hour h
        JOIN catalog.source s ON s.id=h.source_id WHERE provider_id=$1`)
      assert.deepEqual(usage, { attempts: 5, valid: 3 })
    } else {
      const item = '<item><guid>one</guid><title>Incident</title><pubDate>Thu, 01 Jan 2026 12:00:00 GMT</pubDate></item>'
      await cycle(item)
      await cycle(item.replace('Incident','Update').replace('12:00','13:00'))
      await cycle('')
      assert.deepEqual(await incidents(), [{ phase: 'open' }])
      assert.deepEqual((await query('SELECT type FROM facts.event e JOIN catalog.source s ON s.id=e.source_id WHERE provider_id=$1 ORDER BY observed_at')).map(e => e.type),
        ['opened','changed'])
    }
  }
})

test('retired provider names stay reserved and HTML drift quarantines a previously healthy source', async t => {
  const pool = database('postgresql://statusrook_collector:fixture-only@postgres/statusrook_poll')
  const app = database('postgresql://statusrook_app:fixture-only@postgres/statusrook_poll')
  t.after(() => Promise.all([app.end(), pool.end()]))
  const source = { key: 'feed', adapter: 'html', endpoint: 'https://markup.example.org/status',
    coverage: 'snapshot', intervalSeconds: 300, minimumSeconds: 300, requestsPerHour: 12, staleAfterSeconds: 900 }
  const provider = { id: 'markup', name: 'Markup', category: 'cloud', homepage: 'https://markup.example.org',
    digest: 'aa'.repeat(32), capabilities: ['impact'], sources: [source] }
  const catalog = { providers: [provider, { ...provider, id: 'local-conflict', name: 'Demo' }] }
  const warnings = await synchronize(pool, catalog)
  assert.ok(warnings.some(w => w.code === 'reserved-local-name'))
  await app.query("INSERT INTO watch.monitor(name,provider_id) VALUES('Markup','markup')")
  let now = new Date(Date.now() + 70000000)
  const opts = { time: () => now, random: () => 0 }
  const next = () => claim(pool, plan(catalog), opts)
  await next()
  for (const text of ['<output id="service-status">Operational</output>', '<p>Unavailable</p>']) {
    now = new Date(+now + 301000)
    const [job] = await next()
    const result = evaluate(job, {status: 200, headers: {'content-type':'text/html'}, body: Buffer.from(text)}, now, htmlStatus)
    await finish(pool, job, result, opts)
  }
  const status = (await app.query(sourcesSql)).rows.find(row => row.providerId === 'markup')
  assert.ok(status.lastValidAt)
  assert.equal(status.freshness, 'unavailable')
  assert.equal(status.nextAt, null)
  now = new Date(+now + 3600000)
  assert.deepEqual(await next(), [])
})

test('enabling Cloudflare monitoring schedules the base source from cloudflare.json', async t => {
  const { runtimeCatalog } = await import('../../apps/collector/src/catalog/local.mjs')
  const { readFile } = await import('node:fs/promises')
  const pool = database('postgresql://statusrook_collector:fixture-only@postgres/statusrook_poll')
  const app = database('postgresql://statusrook_app:fixture-only@postgres/statusrook_poll')
  t.after(() => Promise.all([app.end(), pool.end()]))
  await app.query('UPDATE watch.monitor SET enabled=false')
  const catalog = await runtimeCatalog({})
  const file = JSON.parse(await readFile('providers/network/cloudflare.json'))
  assert.ok(catalog.providers.some(p => p.id === 'cloudflare'))
  await synchronize(pool, catalog)
  const policy = plan(catalog)
  const opts = { time: () => new Date(Date.now() + 100000000), random: () => 0 }
  await app.query("INSERT INTO watch.monitor(name,provider_id,enabled) VALUES('Cloudflare beta','cloudflare',false)")
  assert.deepEqual(await claim(pool, policy, opts), [])
  await app.query("UPDATE watch.monitor SET enabled=true WHERE provider_id='cloudflare'")
  assert.deepEqual(await claim(pool, policy, opts), [])
  const jobs = await claim(pool, policy, opts)
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0].provider_id, 'cloudflare')
  assert.deepEqual(jobs[0].source, file.sources[0])
  await app.query("UPDATE watch.monitor SET enabled=false WHERE provider_id='cloudflare'")
  assert.deepEqual(await claim(pool, policy, opts), [])
})
