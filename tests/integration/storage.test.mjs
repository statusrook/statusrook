import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test from 'node:test'
import { database, migrate, ready, transaction } from '../../packages/db/src/index.mjs'

import { deliveryQueue, runtimeQueue } from '../../packages/db/src/queue.mjs'

const connect = (role) => database(`postgresql://${role}:fixture-only@postgres/statusrook`)
const rejectsCode = (promise, code) => assert.rejects(promise, (error) => error.code === code)

test('PG17 applies the reviewed schema and preserves runtime boundaries', { timeout: 60_000 }, async (t) => {
  const owner = connect('statusrook_owner')
  const app = connect('statusrook_app')
  const collector = connect('statusrook_collector')
  t.after(() => Promise.all([owner.end(), app.end(), collector.end()]))
  const { rows: [version] } = await owner.query("SELECT current_setting('server_version') AS build")
  assert.match(version.build, /^17\./)
  const id = randomUUID()
  const source = randomUUID()
  const otherSource = randomUUID()
  const monitor = randomUUID()
  const region = randomUUID()
  const otherRegion = randomUUID()
  const scope = randomUUID()
  const incident = randomUUID()
  const channel = randomUUID()
  const delivery = randomUUID()
  const contentHash = Buffer.alloc(32, 1)

  await t.test('empty, interrupted and concurrent migration runs', async () => {
    assert.equal(await ready(app), false)
    await assert.rejects(migrate(owner, { beforeMigration(version) {
      if (version === 3) throw new Error('synthetic migration interruption')
    } }), /synthetic migration interruption/)
    assert.equal(await ready(app), false)
    assert.equal((await owner.query("SELECT to_regclass('catalog.provider') AS result")).rows[0].result, null)
    assert.deepEqual((await Promise.all([migrate(owner), migrate(owner)])).sort(), [0, 13])
    assert.equal(await ready(app), true)
    assert.equal(await ready(collector), true)
    assert.equal(await migrate(owner), 0)
    await owner.query("UPDATE statusrook_meta.migration SET checksum = 'changed' WHERE version = 6")
    assert.equal(await ready(app), false)
    await assert.rejects(migrate(owner), /do not match/)
    // Restore the exact checksum before checking the remaining capabilities.
    const { createHash } = await import('node:crypto')
    const { readFile } = await import('node:fs/promises')
    const file = new URL('../../packages/db/src/migrations/006-grants.sql', import.meta.url)
    const checksum = createHash('sha256').update(await readFile(file)).digest('hex')
    await owner.query('UPDATE statusrook_meta.migration SET checksum = $1 WHERE version = 6', [checksum])
  })

  await t.test('stable identity, singleton defaults and append-only audit', async () => {
    await app.query('INSERT INTO auth."user" (id,email,name) VALUES ($1,$2,$3)', [id, 'pilot@example.test', 'Pilot'])
    await app.query("INSERT INTO app.principal (user_id,role) VALUES ($1,'admin')", [id])
    await rejectsCode(app.query('INSERT INTO auth."user" (id,email,name) VALUES ($1,$2,$3)',
      [randomUUID(), 'pilot@example.test', 'Duplicate']), '23505')
    await rejectsCode(app.query('INSERT INTO auth."user" (id,email,name) VALUES ($1,$2,$3)',
      [randomUUID(), 'Pilot@example.test', 'Mixed case']), '23514')
    await app.query("INSERT INTO app.identity_grant VALUES ('https://issuer.example.test','account-1',$1,NULL)", [id])
    await rejectsCode(app.query("INSERT INTO app.identity_grant VALUES ('https://issuer.example.test','account-2',$1,NULL)", [id]), '23505')
    assert.equal((await app.query('SELECT zone FROM app.settings')).rows[0].zone, 'UTC')
    await app.query("INSERT INTO app.audit (actor_id,action,target_type) VALUES ($1,'fixture','fixture')", [id])
    await rejectsCode(app.query("UPDATE app.audit SET action='changed'"), '42501')
    await rejectsCode(app.query('DELETE FROM app.audit'), '42501')
  })

  await t.test('catalog keys, provider membership and half-open monitor periods', async () => {
    await collector.query(`INSERT INTO catalog.provider(id,name,category,homepage,definition_hash)
      VALUES ('pilot','Pilot','cloud','https://pilot.example.test',$1),
             ('other','Other','cloud','https://other.example.test',$1)`, [contentHash])
    const addSource = (id, provider) => collector.query(`INSERT INTO catalog.source VALUES
      ($1,$2,'summary','statuspage','https://example.test',300,'snapshot')`, [id, provider])
    await addSource(source, 'pilot')
    await addSource(otherSource, 'other')
    await rejectsCode(addSource(randomUUID(), 'pilot'), '23505')
    await collector.query(`INSERT INTO catalog.dimension (id,provider_id,kind,upstream_key,label)
      VALUES ($1,'pilot','region','one','One'), ($2,'other','region','one','Other one')`, [region, otherRegion])
    await rejectsCode(collector.query(`INSERT INTO catalog.scope (provider_id,component_id,mode)
      VALUES ('pilot',$1,'specific')`, [region]), '23503')
    await rejectsCode(collector.query(`INSERT INTO catalog.scope (provider_id,region_id,mode)
      VALUES ('pilot',$1,'specific')`, [otherRegion]), '23503')
    await collector.query("INSERT INTO catalog.scope (id,provider_id,region_id,mode) VALUES ($1,'pilot',$2,'specific')", [scope, region])
    await app.query("INSERT INTO watch.monitor (id,name,provider_id) VALUES ($1,'Watch','pilot')", [monitor])
    await rejectsCode(app.query("INSERT INTO watch.selection VALUES ($1,'pilot',$2)", [monitor, otherRegion]), '23503')
    await app.query("INSERT INTO watch.selection VALUES ($1,'pilot',$2)", [monitor, region])
    const addPeriod = (start, end, rev) => app.query(`INSERT INTO watch.period
      (monitor_id,start_at,end_at,revision,frozen_selection) VALUES ($1,$2,$3,$4,'{}')`,
    [monitor, start, end, rev])
    await addPeriod('2026-01-01Z', '2026-01-03Z', 1)
    await rejectsCode(addPeriod('2026-01-02Z', '2026-01-04Z', 2), '23P01')
    await addPeriod('2026-01-03Z', '2026-01-04Z', 2)
    await app.query('UPDATE watch.monitor SET enabled=false, retired_at=now() WHERE id=$1', [monitor])
    assert.equal((await app.query('SELECT * FROM watch.period WHERE monitor_id=$1', [monitor])).rowCount, 2)
    await rejectsCode(owner.query('DELETE FROM watch.monitor WHERE id=$1', [monitor]), '23503')
  })

  await t.test('append order, unique revisions, index coverage and explicit gaps', async () => {
    await collector.query(`INSERT INTO facts.incident (id,provider_id,source_id,external_key,kind,
      phase,impact,title,first_seen,last_seen) VALUES ($1,'pilot',$2,'fixture','incident','open','major','Fixture',now(),now())`,
    [incident, source])
    const addRevision = () => collector.query(`INSERT INTO facts.revision (incident_id,upstream_revision,
      content_hash,observed_at,phase,impact,scope_snapshot) VALUES ($1,'1',$2,now(),'open','major','[]')`,
    [incident, contentHash])
    await addRevision()
    await rejectsCode(addRevision(), '23505')
    const append = (client, key) => client.query(
      "SELECT facts.append_event($1,$2,$3,NULL,'opened',now(),'{}') AS seq", [key, source, incident],
    )
    let release
    const holding = new Promise((resolve) => { release = resolve })
    let firstAssigned
    const open = new Promise((resolve) => { firstAssigned = resolve })
    const first = transaction(collector, async (client) => {
      const result = await append(client, 'first')
      firstAssigned()
      await holding
      return Number(result.rows[0].seq)
    })
    // Fail if the transaction cannot obtain the lock before launching the contender.
    await Promise.race([open, first])
    const second = append(collector, 'second')
    try {
      assert.equal((await app.query('SELECT seq FROM facts.event')).rowCount, 0)
    } finally {
      release()
    }
    assert.equal(await first, 1)
    assert.equal(Number((await second).rows[0].seq), 2)
    await rejectsCode(append(collector, 'first'), '23505')
    const addSegment = (start, end, impact, kind) => collector.query(`INSERT INTO facts.segment
      (source_id,scope_id,provider_id,start_at,end_at,impact,evidence_kind,valid_through)
      VALUES ($1,$2,'pilot',$3,$4,$5,$6,$4)`, [source, scope, start, end, impact, kind])
    await addSegment('2026-01-01Z', '2026-01-02Z', 'major', 'snapshot')
    await addSegment('2026-01-02Z', '2026-01-03Z', 'unknown', 'gap')
    await rejectsCode(addSegment('2026-01-02 12:00Z', '2026-01-04Z', 'major', 'snapshot'), '23P01')
    assert.deepEqual((await app.query('SELECT impact::text FROM facts.segment ORDER BY start_at')).rows,
      [{ impact: 'major' }, { impact: 'unknown' }])
    const { rows: [{ count }] } = await owner.query(`SELECT count(*)::int AS count FROM pg_indexes
      WHERE indexname IN ('poll_due_idx','incident_first_seen_idx','revision_incident_time_idx',
        'segment_scope_time_idx','event_time_seq_idx','delivery_due_idx','delivery_reclaim_idx')`)
    assert.equal(count, 7)
  })

  await t.test('delivery uniqueness, expired leases and separation after upgrade', async () => {
    await app.query('INSERT INTO app.receipt(seq,match_count) VALUES (1,0)')
    await rejectsCode(app.query('INSERT INTO app.receipt(seq,match_count) VALUES (1,1)'), '23505')
    await app.query("INSERT INTO app.channel (id,kind,label) VALUES ($1,'webhook','Fixture')", [channel])
    await app.query("INSERT INTO app.delivery (id,event_seq,channel_id,channel_version,dedup_key) VALUES ($1,1,$2,1,'once')",
      [delivery, channel])
    await rejectsCode(app.query("INSERT INTO app.delivery (event_seq,channel_id,channel_version,dedup_key) VALUES (1,$1,1,'different')",
      [channel]), '23505')
    await rejectsCode(app.query("UPDATE app.delivery SET state='leased' WHERE id=$1", [delivery]), '23514')
    await app.query(`UPDATE app.delivery SET state='leased', generation=1, attempt_count=1,
      lease_until=now()-interval '1 minute' WHERE id=$1`, [delivery])
    await app.query("INSERT INTO app.attempt (delivery_id,ordinal,started_at,outcome) VALUES ($1,1,now(),'started')", [delivery])
    await rejectsCode(app.query("INSERT INTO app.attempt (delivery_id,ordinal,started_at,outcome) VALUES ($1,1,now(),'started')",
      [delivery]), '23505')
    const { rowCount } = await app.query(`UPDATE app.delivery SET generation=generation+1,
      lease_until=now()+interval '45 seconds' WHERE id=$1 AND state='leased' AND lease_until<=now()`, [delivery])
    assert.equal(rowCount, 1)
    assert.equal((await app.query('SELECT name FROM jobs.queue')).rows[0].name, deliveryQueue)
    const boss = runtimeQueue(app)
    const errors = []
    boss.on('error', (error) => errors.push(error))
    try {
      await boss.start()
      const jobId = await boss.send(deliveryQueue, { id: delivery }, { singletonKey: delivery })
      const [job] = await boss.fetch(deliveryQueue)
      assert.equal(job.id, jobId)
      assert.deepEqual(job.data, { id: delivery })
      await boss.complete(deliveryQueue, jobId)
      await boss.supervise(deliveryQueue)
    } finally {
      await boss.stop()
    }
    assert.deepEqual(errors, [])
    for (const query of ['SELECT * FROM auth.account', 'SELECT * FROM app.channel', 'SELECT * FROM jobs.job']) {
      await rejectsCode(collector.query(query), '42501')
    }
    await rejectsCode(app.query("UPDATE facts.incident SET title='edited'"), '42501')
    await rejectsCode(app.query('CREATE TABLE jobs.runtime_ddl (id int)'), '42501')
    await rejectsCode(app.query("SELECT jobs.create_queue('forbidden','{}')"), '42501')
    await rejectsCode(app.query('CREATE TABLE public.runtime_ddl (id int)'), '42501')
    assert.equal(await ready(app), true)
  })
  await t.test('bounded cleanup rolls back atomically and preserves active and replay dependencies', async () => {
    const { changes } = await import('../../apps/app/src/api/events.mjs')
    await rejectsCode(collector.query('SELECT app.prune_expired()'), '42501')
    await rejectsCode(app.query('SELECT app.prune_transient()'), '42501')
    await owner.query(`INSERT INTO ingest.hour
      SELECT $1,date_trunc('hour',now())-interval '100 days'-i*interval '1 hour',1,1,0,0,0
      FROM generate_series(1,201) i`, [source])
    await owner.query(`INSERT INTO facts.segment
      (source_id,scope_id,provider_id,start_at,end_at,impact,evidence_kind,valid_through)
      VALUES ($1,$2,'pilot','2000-01-01Z','2000-01-02Z','major','snapshot','2000-01-02Z')`, [source,scope])
    await owner.query(`INSERT INTO watch.period(monitor_id,start_at,end_at,revision,frozen_selection)
      VALUES ($1,'2000-01-01Z','2000-01-02Z',80,'{}'),($1,'2000-01-02Z','2000-01-03Z',81,'{}')`, [monitor])
    await owner.query(`UPDATE facts.incident SET first_seen='2000-01-01Z',last_seen='2000-01-01Z' WHERE id=$1`, [incident])
    await owner.query(`UPDATE facts.event SET observed_at='2000-01-02Z' WHERE seq<=2`)
    await owner.query(`UPDATE app.receipt SET evaluated_at='2000-01-02Z' WHERE seq=1`)
    const old = randomUUID()
    await owner.query(`INSERT INTO facts.incident (id,provider_id,source_id,external_key,kind,phase,impact,title,first_seen,last_seen)
      VALUES ($1,'pilot',$2,'expired','incident','resolved','major','Old','2000-01-01Z','2000-01-02Z')`,[old,source])
    await owner.query(`INSERT INTO facts.revision (incident_id,upstream_revision,content_hash,observed_at,phase,impact,scope_snapshot)
      VALUES ($1,'v1',$2,'2000-01-01Z','resolved','major','[]')`,[old,contentHash])
    await owner.query("INSERT INTO facts.incident_scope VALUES ($1,$2,'pilot')",[old,scope])
    await owner.query("SELECT facts.append_event('expired',$1,$2,NULL,'resolved',now(),'{}')",[source,old])
    await owner.query("UPDATE facts.event SET observed_at='2000-01-01Z' WHERE seq=3")
    await owner.query("INSERT INTO app.receipt VALUES(3,'2000-01-01Z',0)")
    await owner.query(`INSERT INTO app.delivery(test,channel_id,channel_version,state,dedup_key,created_at,next_at)
      VALUES(true,$1,1,'dead','old-test','2000-01-01Z','2000-01-01Z')`, [channel])
    const count = async (table) => (await owner.query('SELECT * FROM '+table)).rowCount
    await assert.rejects(transaction(app, async db => {
      await db.query('SELECT app.prune_expired()')
      assert.equal((await db.query('SELECT replay_floor FROM facts.counter')).rows[0].replay_floor,'3')
      throw new Error('interrupt sweep')
    }), /interrupt sweep/)
    assert.equal((await app.query('SELECT history_floor FROM facts.counter')).rows[0].history_floor,null)
    assert.equal(await count('ingest.hour'),201)
    assert.equal(await count('facts.event'),3)
    assert.equal(await count('facts.revision'),2)
    assert.equal((await changes(app,'0',true)).length,3)
    await app.query('SELECT app.prune_expired()')
    assert.ok((await app.query('SELECT history_floor FROM facts.counter')).rows[0].history_floor)
    assert.equal(await count('ingest.hour'),1)
    assert.equal(await count('facts.event'),2)
    assert.equal(await count('app.receipt'),1)
    assert.equal(await count('app.delivery'),1)
    assert.equal(await count('app.attempt'),1)
    assert.equal(await count('facts.incident'),1)
    assert.equal(await count('facts.revision'),1)
    assert.equal(await count('facts.incident_scope'),0)
    assert.equal((await owner.query("SELECT FROM watch.period WHERE revision=81")).rowCount,1)
    assert.equal((await owner.query("SELECT FROM watch.period WHERE revision=80")).rowCount,0)
    assert.equal((await owner.query("SELECT FROM facts.segment WHERE start_at='2000-01-01Z'")).rowCount,0)
    assert.equal(await changes(app,'0',true),null)
    assert.deepEqual(await changes(app,'3',true),[])
    await app.query('SELECT app.prune_expired()')
    assert.equal(await count('ingest.hour'),0)
  })

})

test('upgrade preserves history and applies the same app and collector restrictions', async (t) => {
  const connectUpgrade = (role) => database(`postgresql://${role}:fixture-only@postgres/statusrook_upgrade`)
  const owner = connectUpgrade('statusrook_owner')
  const app = connectUpgrade('statusrook_app')
  const collector = connectUpgrade('statusrook_collector')
  t.after(() => Promise.all([owner.end(), app.end(), collector.end()]))
  assert.equal(await migrate(owner, { target: 5 }), 5)
  await owner.query("UPDATE app.settings SET name='Kept across upgrade'")
  assert.equal(await ready(app), false)
  assert.equal(await migrate(owner), 8)
  assert.equal(await ready(app), true)
  assert.equal((await app.query('SELECT name FROM app.settings')).rows[0].name, 'Kept across upgrade')
  for (const table of ['auth.account','app.channel','jobs.job']) {
    await rejectsCode(collector.query('SELECT 1 FROM ' + table), '42501')
  }
  await rejectsCode(app.query("UPDATE facts.incident SET title='changed'"), '42501')
})
