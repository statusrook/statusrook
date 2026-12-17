import { writeFile, unlink } from 'node:fs/promises'
import { setTimeout as delay } from 'node:timers/promises'
import assert from 'node:assert/strict'
import { randomUUID, randomBytes } from 'node:crypto'
import test from 'node:test'
import { database, transaction, migrate, runtimeQueue, deliveryQueue } from '../../packages/db/src/index.mjs'
import { reduce } from '../../apps/collector/src/reduce/incidents.mjs'
import { record } from '../../apps/collector/src/adapters/common.mjs'
import { evaluate } from '../../apps/app/src/notifications/evaluate.mjs'
import {
  startNotifications,
  enqueue,
  claim,
  finish,
  dispatch,
  classify,
} from '../../apps/app/src/notifications/dispatch.mjs'
import { seal, keyring } from '../../apps/app/src/notifications/secrets.mjs'

test('durable rules, recovery, leases and bounded delivery', async (t) => {
  const connect = (role) =>
    database('postgresql://statusrook_' + role + ':fixture-only@postgres/statusrook_alerts')
  const pool = connect('app'),
    owner = connect('owner'),
    collector = connect('collector')
  const boss = runtimeQueue(pool)
  const errors = []
  boss.on('error', (e) => errors.push(e))
  t.after(async () => {
    await boss.stop()
    await Promise.all([pool.end(), owner.end(), collector.end()])
  })
  await migrate(owner)
  await boss.start()
  const rows = async (text, args) => (await pool.query(text, args)).rows
  const first = async (text, args) => (await rows(text, args))[0]
  const delivery = (id) => first('SELECT * FROM app.delivery WHERE id=$1', [id])
  const channel = randomUUID(),
    monitor = randomUUID(),
    source = randomUUID()
  const ring = keyring({ active: 'fixture', keys: { fixture: randomBytes(32).toString('base64') } })
  const wrapped = seal(channel, { label: 'fixture-only' }, ring)
  await owner.query(`INSERT INTO catalog.provider(id,name,category,homepage,definition_hash) VALUES
    ('demo','Demo','cloud','https://example.org',decode(repeat('aa',32),'hex'));
    INSERT INTO ingest.heartbeat(worker,build,catalog_hash,seen_at) VALUES('collector','test','test',now())`)
  await collector.query(
    `INSERT INTO catalog.source(id,provider_id,source_key,adapter,origin,interval_s,coverage)
    VALUES($1,'demo','feed','gcp','https://example.org',300,'events')`,
    [source],
  )
  await rows("INSERT INTO watch.monitor(id,provider_id,name) VALUES($1,'demo','Demo')", [monitor])
  await rows(
    `INSERT INTO watch.period(monitor_id,start_at,revision,frozen_selection)
    VALUES($1,now(),1,'{"components":[],"regions":[],"includeUnspecified":false}')`,
    [monitor],
  )
  await rows(
    `INSERT INTO app.channel(id,kind,label,key_id,nonce,encrypted_config,enabled)
    VALUES($1,'webhook','Fixture',$2,$3,$4,true)`,
    [channel, wrapped.keyId, wrapped.nonce, wrapped.ciphertext],
  )
  for (const kind of ['incident', 'incident', 'health']) {
    const { id } = await first(
      `INSERT INTO app.rule(logical_rule_id,version,name,severity_floor,kinds,transitions,active_from_seq)
      VALUES(gen_random_uuid(),1,'demo','partial',ARRAY[$1],'{opened,resolved,stale,restored}',1) RETURNING id`,
      [kind],
    )
    await rows('INSERT INTO app.rule_monitor VALUES($1,$2)', [id, monitor])
    await rows('INSERT INTO app.rule_channel VALUES($1,$2)', [id, channel])
  }
  const job = { id: source, provider_id: 'demo', source: { key: 'feed' }, last_valid: new Date() }
  const report = (key, phase = 'open', day = 1) =>
    record({
      key,
      phase,
      impact: phase === 'open' ? 'major' : 'operational',
      scope: [{ kind: 'component', key: 'api' }],
      reported: new Date(Date.UTC(2026, 0, day)).toISOString(),
    })
  const send = (items, seed = false) =>
    transaction(collector, (db) => reduce(db, seed ? { ...job, last_valid: null } : job, items, new Date()))
  const kinds = ['webhook']
  await t.test('seed is silent, overlapping rules commit once and failed inserts roll back receipts', async () => {
    await send([report('seed')], true)
    assert.equal(await evaluate(pool), 0)
    await send([report('one'), { ...report('ignored'), scope: [] }])
    await owner.query('ALTER TABLE app.delivery ADD CONSTRAINT forced_failure CHECK(false)')
    await assert.rejects(evaluate(pool), { code: '23514' })
    assert.deepEqual(await rows('SELECT * FROM app.receipt'), [])
    await owner.query('ALTER TABLE app.delivery DROP CONSTRAINT forced_failure')
    await Promise.all([evaluate(pool), evaluate(pool)])
    assert.deepEqual(
      (await rows('SELECT match_count FROM app.receipt ORDER BY match_count')).map((r) => r.match_count),
      [0, 2],
    )
    const intents = await rows('SELECT * FROM app.delivery')
    assert.equal(intents.length, 1)
    assert.equal(intents[0].matched_rule_ids.length, 2)
  })
  await t.test('lost enqueue, pause, crash after acceptance and generation fencing', async () => {
    const { id } = await first('SELECT id FROM app.delivery')
    await rows('UPDATE app.settings SET delivery_paused=true')
    assert.equal(await enqueue(pool, boss, kinds), 0)
    assert.equal(await claim(pool, id, kinds), undefined)
    await rows('UPDATE app.settings SET delivery_paused=false')
    assert.equal(await enqueue(pool, boss, kinds), 1)
    const [job] = await boss.fetch(deliveryQueue)
    assert.equal(job.data.id, id)
    const lease = await claim(pool, id, kinds)
    assert.equal(await claim(pool, id, kinds), undefined)
    await boss.complete(deliveryQueue, job.id)
    const accepted = [id]
    await rows("UPDATE app.delivery SET lease_until=now()-interval '1 second' WHERE id=$1", [id])
    const transports = {
      webhook: async (config, payload) => {
        assert.equal(config.label, 'fixture-only')
        accepted.push(payload.deliveryId)
        return { status: 202 }
      },
    }
    await dispatch(pool, id, transports, ring)
    assert.deepEqual(accepted, [id, id])
    assert.equal(await finish(pool, lease, { status: 400 }), false)
    assert.equal((await delivery(id)).state, 'accepted')
    assert.deepEqual(
      (await rows('SELECT outcome FROM app.attempt ORDER BY ordinal')).map((a) => a.outcome),
      ['ambiguous', 'accepted'],
    )
  })
  await t.test('recovery uses prior impact and expiry emits only health intents', async () => {
    await send([report('one', 'resolved', 2)])
    await evaluate(pool)
    const recovery = await first("SELECT * FROM app.delivery WHERE state='pending'")
    assert.equal(recovery.matched_rule_ids.length, 2)
    await finish(pool, await claim(pool, recovery.id, kinds), { status: 400 })
    assert.equal((await delivery(recovery.id)).state, 'dead')
    await owner.query(
      `INSERT INTO ingest.poll(source_id,due_at,last_valid,valid_until)
      VALUES($1,now(),now()-interval '1 hour',now()-interval '1 minute')`,
      [source],
    )
    await rows('SELECT app.sweep_health()')
    await rows('SELECT app.sweep_health()')
    await evaluate(pool)
    const pending = await rows(
      "SELECT d.*,e.type FROM app.delivery d JOIN facts.event e ON d.event_seq=e.seq WHERE d.state='pending'",
    )
    assert.equal(pending.length, 1)
    assert.equal(pending[0].type, 'health-open')
    assert.equal(pending[0].matched_rule_ids.length, 1)
    await finish(pool, await claim(pool, pending[0].id, kinds), { status: 200 })
  })
  await t.test(
    'retry delays, shared cooldown, terminal budget, unsafe configuration and version changes',
    async () => {
      await send([report('retry'), report('disabled')])
      await evaluate(pool)
      const [a, b] = await rows("SELECT id FROM app.delivery WHERE state='pending' ORDER BY event_seq")
      for (let i = 0; i < 6; i++) {
        const lease = await claim(pool, a.id, kinds)
        await finish(pool, lease, i ? { status: 503 } : { status: 429, retryAfterSeconds: 90 })
        const current = await delivery(a.id)
        assert.equal(current.state, i === 5 ? 'dead' : 'pending')
        if (!i) {
          assert.ok(+current.next_at > Date.now() + 80000)
          assert.equal(await claim(pool, b.id, kinds), undefined)
          await rows('UPDATE app.attempt SET retry_after=now() WHERE delivery_id=$1', [a.id])
        }
        await rows('UPDATE app.delivery SET next_at=now() WHERE id=$1', [a.id])
      }
      await rows('UPDATE app.channel SET version=version+1')
      await claim(pool, b.id, kinds)
      assert.equal((await delivery(b.id)).state, 'suppressed')
      for (const error of ['unsafe-address', 'certificate', 'configuration'])
        assert.equal(classify({ error }), 'permanent')
      assert.equal(classify({ protocol: 'smtp', status: 450 }), 'transient')
      assert.equal(classify({ protocol: 'smtp', status: 550 }), 'permanent')
    },
  )
  await t.test('expired intent and disabled rule cannot reach a receiver', async () => {
    await send([report('expire'), report('paused-rule')])
    await evaluate(pool)
    const [old, disabled] = await rows("SELECT id FROM app.delivery WHERE state='pending' ORDER BY event_seq")
    await rows("UPDATE app.delivery SET created_at=now()-interval '25 hours' WHERE id=$1", [old.id])
    await claim(pool, old.id, kinds)
    assert.equal((await delivery(old.id)).state, 'dead')
    await rows('UPDATE app.rule SET enabled=false')
    await claim(pool, disabled.id, kinds)
    assert.equal((await delivery(disabled.id)).state, 'suppressed')
    await rows('UPDATE app.rule SET enabled=true')
  })
  await t.test('burst above twenty coalesces, preserving suppression count', async () => {
    await rows("UPDATE app.attempt SET started_at=started_at-interval '2 minutes'")
    await send(Array.from({ length: 24 }, (_, n) => report('burst' + n)))
    await evaluate(pool)
    const pending = await rows("SELECT id FROM app.delivery WHERE state='pending' ORDER BY event_seq")
    assert.equal(pending.length, 24)
    for (const row of pending) await dispatch(pool, row.id, { webhook: async () => ({ status: 200 }) }, ring)
    assert.equal((await delivery(pending[20].id)).summary_count, 4)
    assert.equal((await rows("SELECT id FROM app.delivery WHERE last_code='storm-summary'")).length, 3)
    assert.deepEqual(errors, [])
  })

  await t.test(
    'worker processes a committed intent with a mounted keyring and an in-process receiver',
    async () => {
      const keyringFile = '/tmp/keyring-' + randomUUID()
      await writeFile(
        keyringFile,
        JSON.stringify({ active: ring.active, keys: { fixture: ring.entries.get('fixture').toString('base64') } }),
        { mode: 0o600 },
      )
      await rows("UPDATE app.attempt SET started_at=started_at-interval '2 minutes'")
      await send([report('end-to-end')])
      const calls = []
      const stop = await startNotifications(pool, {
        keyringFile,
        transports: {
          webhook: async (config, payload) => {
            calls.push({ config, payload })
            return { status: 204 }
          },
        },
      })
      try {
        for (let i = 0; i < 80 && !calls.length; i++) await delay(50)
      } finally {
        await stop()
        await unlink(keyringFile)
      }
      assert.equal(calls.length, 1)
      assert.equal(calls[0].config.label, 'fixture-only')
      assert.equal(calls[0].payload.impact, 'major')
      assert.equal((await delivery(calls[0].payload.deliveryId)).state, 'accepted')
    },
  )
  await t.test('SMTP checkpoints survive retries and contain only recipient slots', async () => {
    const key = randomUUID()
    const wrapped = seal(key, { label: 'mail-fixture' }, ring)
    await rows(
      `INSERT INTO app.channel(id,kind,label,key_id,nonce,encrypted_config,enabled)
      VALUES($1,'smtp','Mail fixture',$2,$3,$4,true)`,
      [key, wrapped.keyId, wrapped.nonce, wrapped.ciphertext],
    )
    const { id } = await first(
      "INSERT INTO app.delivery(test,channel_id,channel_version,dedup_key) VALUES(true,$1,1,'fixture-mail') RETURNING id",
      [key],
    )
    const slots = { 0: 'accepted', 1: 'permanent', 2: 'transient' }
    const seen = []
    const transports = {
      smtp: async (_, payload, signal, previous, checkpoint) => {
        seen.push(previous)
        await checkpoint(slots)
        return { protocol: 'smtp', status: 450, slots }
      },
    }
    await dispatch(pool, id, transports, ring)
    assert.equal((await delivery(id)).last_code, 'smtp-partial')
    await rows('UPDATE app.delivery SET next_at=now() WHERE id=$1', [id])
    await dispatch(pool, id, transports, ring)
    assert.deepEqual(seen, [{}, slots])
  })
  await t.test(
    'Discord bucket cooldown is channel-specific and retention protects pending attempts',
    async () => {
      const createChannel = async () => {
        const id = randomUUID()
        const c = seal(id, { label: 'test' }, ring)
        await rows(
          `INSERT INTO app.channel(id,kind,label,key_id,nonce,encrypted_config,enabled)
        VALUES($1,'discord','Discord',$2,$3,$4,true)`,
          [id, c.keyId, c.nonce, c.ciphertext],
        )
        return id
      }
      const add = async (key) =>
        (
          await first(
            `INSERT INTO app.delivery(test,channel_id,channel_version,dedup_key)
      VALUES(true,$1,1,$2) RETURNING id`,
            [key, randomUUID()],
          )
        ).id
      const key = await createChannel()
      const a = await add(key),
        b = await add(key),
        other = await add(await createChannel())
      const take = (id) => claim(pool, id, ['discord'])
      await finish(pool, await take(a), { status: 200, retryAfterSeconds: 20 })
      assert.equal(await take(b), undefined)
      await finish(pool, await take(other), { status: 429, retryAfterSeconds: 50 })
      await rows(
        `UPDATE app.attempt SET started_at=now()-interval '32 days',
      finished_at=now()-interval '31 days',retry_after=NULL WHERE delivery_id IN ($1,$2)`,
        [a, other],
      )
      await rows('SELECT app.prune_expired()')
      assert.deepEqual(
        await rows('SELECT delivery_id FROM app.attempt WHERE delivery_id IN ($1,$2)', [a, other]),
        [{ delivery_id: other }],
      )
      assert.equal((await delivery(other)).state, 'pending')
      assert.equal((await delivery(a)).state, 'accepted')
      assert.equal(classify({ status: 410 }), 'permanent')
    },
  )
})
