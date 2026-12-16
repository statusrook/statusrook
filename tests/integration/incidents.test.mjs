import assert from 'node:assert/strict'
import test from 'node:test'
import { database, migrate, transaction } from '../../packages/db/src/index.mjs'
import { record } from '../../apps/collector/src/adapters/common.mjs'
import { reduce } from '../../apps/collector/src/reduce/incidents.mjs'

test('replayed, late and conflicting revisions, recovery and atomic rollback', async (t) => {
  const connect = (role) => database('postgresql://statusrook_' + role + ':fixture-only@postgres/statusrook_facts')
  const pool = connect('collector'),
    owner = connect('owner')
  t.after(() => Promise.all([pool.end(), owner.end()]))
  await migrate(owner)
  await pool.query(`INSERT INTO catalog.provider(id,name,category,homepage,definition_hash)
 VALUES('demo','Demo','cloud','https://example.org',decode(repeat('aa',32),'hex'))`)
  const {
    rows: [source],
  } = await pool.query(`INSERT INTO catalog.source(provider_id,source_key,adapter,origin,interval_s,coverage)
 VALUES('demo','feed','gcp','https://example.org',300,'events') RETURNING id,provider_id`)
  const job = { ...source, source: { key: 'feed' }, last_valid: new Date() }
  const when = (n) => new Date(Date.UTC(2026, 0, n)).toISOString()
  const revision = (day, phase) =>
    record({ key: 'test', phase, reported: when(day), scope: [{ kind: 'region', key: 'region' + day }] })
  let now = new Date(when(10))
  const commit = (items, fail = false) =>
    transaction(pool, async (db) => {
      const messages = await reduce(db, job, items, now)
      if (fail) throw new Error('interrupted')
      return messages
    })
  const results = async (table) => (await pool.query('SELECT * FROM facts.' + table)).rows
  const first = revision(2, 'open')
  await commit([first])
  await commit([first])
  await commit([])
  assert.equal((await results('revision')).length, 1)
  assert.equal((await results('event')).length, 1)
  const current = async () =>
    (
      await pool.query(`SELECT upstream_key FROM facts.incident_scope x
 JOIN catalog.scope s ON s.id=x.scope_id JOIN catalog.dimension d ON d.id=s.region_id`)
    ).rows
  assert.deepEqual(await current(), [{ upstream_key: 'region2' }])
  const seen = now
  now = new Date(when(11))
  const resolution = revision(4, 'resolved')
  await commit([resolution])
  assert.equal((await commit([revision(4, 'open')]))[0].code, 'conflicting-revision')
  await commit([revision(3, 'monitoring')])
  const [incident] = await results('incident')
  assert.equal(incident.phase, 'resolved')
  assert.deepEqual(incident.first_seen, seen)
  assert.equal((await results('revision')).length, 4)
  assert.equal((await results('event')).length, 2)
  const reopen = revision(5, 'open')
  await assert.rejects(commit([reopen], true), /interrupted/)
  assert.equal((await results('revision')).length, 4)
  assert.equal((await results('event')).length, 2)
  assert.deepEqual((await results('incident'))[0], incident)
  assert.deepEqual(await current(), [{ upstream_key: 'region4' }])
  const snapshots = (await results('revision')).map((r) => r.scope_snapshot[0].key).sort()
  assert.deepEqual(snapshots, ['region2', 'region3', 'region4', 'region4'])
  await commit([reopen])
  await commit([reopen])
  assert.deepEqual(await current(), [{ upstream_key: 'region5' }])
  const events = (await pool.query('SELECT * FROM facts.event ORDER BY seq')).rows
  assert.deepEqual(
    events.map((e) => e.type),
    ['opened', 'resolved', 'opened'],
  )
  assert.equal(new Set(events.map((e) => e.event_key)).size, 3)
  assert.equal((await results('incident'))[0].revision, 3)
  await commit([{ ...reopen, reportedAt: when(6) }])
  assert.equal((await results('event')).length, 3)
  const seed = { ...job, last_valid: null }
  await transaction(pool, (db) => reduce(db, seed, [{ ...first, key: 'historical', scope: [] }], now))
  assert.equal((await results('event')).length, 3)
  assert.equal((await results('incident')).length, 2)
})
