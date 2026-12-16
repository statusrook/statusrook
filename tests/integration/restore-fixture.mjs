import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { database, migrate, ready } from '../../packages/db/src/index.mjs'
import { keyring, open, seal } from '../../apps/app/src/notifications/secrets.mjs'

assert.equal(process.env.DELIVERY_PAUSED, 'true')
const ring = keyring(JSON.parse(readFileSync(0, 'utf8')))
const connect = role => database('postgresql://statusrook_' + role + ':fixture-only@postgres/statusrook')
const owner = connect('owner'), app = connect('app'), collector = connect('collector')
try {
  if (process.argv[2] === 'seed') {
    await migrate(owner)
    const id = randomUUID()
    const wrapped = seal(id, { label: 'private-drill' }, ring)
    await app.query(`INSERT INTO app.channel(id,kind,label,key_id,nonce,encrypted_config,enabled)
      VALUES($1,'webhook','Restore',$2,$3,$4,false)`, [id, wrapped.keyId, wrapped.nonce, wrapped.ciphertext])
  } else {
    await owner.query('UPDATE app.settings SET delivery_paused=true')
    assert.equal((await app.query('SELECT delivery_paused FROM app.settings')).rows[0].delivery_paused, true)
    await assert.rejects(collector.query('SELECT encrypted_config FROM app.channel'), { code: '42501' })
    await assert.rejects(app.query('DELETE FROM statusrook_meta.migration WHERE false'), { code: '42501' })
  }
  assert.ok(await ready(app))
  const { rows } = await app.query('SELECT id,key_id AS "keyId",nonce,encrypted_config AS ciphertext FROM app.channel')
  assert.equal(rows.length, 1)
  assert.deepEqual(open(rows[0].id, rows[0], ring), { label: 'private-drill' })
  const counts = await owner.query(`SELECT (SELECT count(*) FROM statusrook_meta.migration) migrations,
    (SELECT count(*) FROM app.channel) channels, (SELECT count(*) FROM app.settings) settings`)
  console.log(JSON.stringify(counts.rows[0]))
} finally {
  await Promise.all([owner.end(), app.end(), collector.end()])
}
