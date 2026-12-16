import assert from 'node:assert/strict'
import test from 'node:test'
import { readFile } from 'node:fs/promises'
import { database, migrate } from '../../packages/db/src/index.mjs'
import { report } from './pilot.mjs'

test('private pilot measures complete days, checks approved digests and fails closed', async t => {
  const owner = database('postgresql://statusrook_owner:fixture-only@postgres/statusrook_pilot')
  const app = database('postgresql://statusrook_app:fixture-only@postgres/statusrook_pilot')
  t.after(() => Promise.all([owner.end(), app.end()]))
  await migrate(owner)
  const sql = await readFile(new URL('./pilot.sql', import.meta.url), 'utf8')
  const sample = async () => (await app.query(sql)).rows[0].json_build_object
  assert.deepEqual((await sample()).providers, [])
  await owner.query(`
    INSERT INTO catalog.provider(id,name,category,homepage,definition_hash)
      SELECT 'demo'||i,'Demo '||i,'cloud','https://example.org',decode(repeat('aa',32),'hex') FROM generate_series(1,10) i;
    INSERT INTO catalog.source(provider_id,source_key,adapter,origin,interval_s,coverage)
      SELECT id,'feed','json',homepage,300,'snapshot' FROM catalog.provider;
    INSERT INTO watch.monitor(name,provider_id) SELECT name,id FROM catalog.provider;
    INSERT INTO watch.period(monitor_id,start_at,revision,frozen_selection)
      SELECT id,now()-interval '9 days',1,'{}' FROM watch.monitor;
    INSERT INTO ingest.hour SELECT id,date_trunc('day',now(),'UTC')-i*interval '24 hours',1,1,0,0,10
      FROM catalog.source CROSS JOIN generate_series(1,7) i`)
  const evidence = await sample()
  const review = { end: evidence.end, privateDeployment: true, restoreVerified: true, recoveriesReviewed: true,
    setupSeconds: [600,500,400,300,null], comprehensionSeconds: [30,30,25,24,31],
    falseRecoveries: 0, openCritical: 0, unintendedCalls: 0 }
  const catalog = { providers: evidence.providers.map(p => ({...p})) }
  const run = changes => report(catalog, evidence, { ...review, ...changes })
  assert.equal(run().readyForReview, true)
  assert.equal(run().attempts, 70)
  for (const change of [{ openCritical: 1 }, { falseRecoveries: 1 }, { privateDeployment: false },
    { setupSeconds: [601,601,22,30,40] }]) assert.equal(run(change).readyForReview, false)
  assert.throws(() => run({ end: 'invalid' }))
  catalog.providers[0].digest = 'changed'
  assert.equal(run().providers, 9)
  await owner.query("UPDATE watch.period SET start_at=now()-interval '1 hour'")
  assert.deepEqual((await sample()).providers, [])
})
