import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdirSync, readFileSync } from 'node:fs'
import { database, migrate, ready } from './packages/db/src/index.mjs'

const mode = process.argv[2]
const name = mode === 'rollback' ? 'restored' : 'statusrook'
const connect = (role) => database('postgresql://statusrook_' + role + ':fixture-only@postgres/' + name)
const pilot = 11
const db = connect(mode === 'collector' ? 'collector' : 'owner')
try {
  if (mode === 'collector') {
    assert.equal(await ready(db), true)
    await assert.rejects(db.query('SELECT FROM auth.account'), { code: '42501' })
  } else if (mode === 'seed') {
    const dir = 'packages/db/src/migrations/'
    const hash = createHash('sha256')
    for (const file of readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .sort()
      .slice(0, pilot))
      hash.update(readFileSync(dir + file))
    assert.equal(hash.digest('hex'), '337378e2ed31d5c3aac2ec3998fa5c23d8e92722f8143c1f01768227b2dc30f3')
    assert.equal(await migrate(db, { target: pilot }), pilot)
    await db.query("UPDATE app.settings SET name='Frozen pilot'")
  } else {
    if (mode === 'upgrade') {
      assert.ok((await migrate(db)) > 0)
      assert.equal(await migrate(db), 0)
    } else {
      assert.equal(mode, 'rollback')
      assert.equal(await migrate(db, { target: pilot }), 0)
    }
    const app = connect('app')
    try {
      assert.equal(await ready(app), mode === 'upgrade')
      assert.equal((await app.query('SELECT name FROM app.settings')).rows[0].name, 'Frozen pilot')
    } finally {
      await app.end()
    }
  }
} finally {
  await db.end()
}
