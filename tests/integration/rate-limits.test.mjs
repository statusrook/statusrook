import assert from 'node:assert/strict'
import test from 'node:test'
import { randomBytes, randomUUID } from 'node:crypto'
import { database, migrate } from '../../packages/db/src/index.mjs'
import { buildServer } from '../../apps/app/src/api/server.mjs'
import { setupToken, provision, redeemReset } from '../../apps/app/src/auth/accounts.mjs'

test('default actor quotas share browser/token identities and deny excess writes before mutations', { timeout: 60000 }, async t => {
  const connect = role => database('postgresql://statusrook_' + role + ':fixture-only@postgres/statusrook_limits')
  const pool = connect('app'), owner = connect('owner')
  const origin = 'https://limits.example.org', password = randomBytes(24).toString('hex')
  const config = { origin, secret: randomBytes(32).toString('hex'), pollFloor: 60, pauseDelivery: false }
  let server
  t.after(async () => { await server?.close(); await Promise.all([pool.end(), owner.end()]) })
  await migrate(owner)
  server = await buildServer(pool, config)
  const req = (method, url, actor, payload, extra = {}) => server.inject({ method, url, payload,
    headers: { origin, ...(actor ? { cookie: actor.cookie } : {}),
      ...(actor?.csrfToken ? { 'x-csrf-token': actor.csrfToken } : {}), ...extra } })
  const claimed = await req('POST', '/api/v1/setup', null,
    { token: await setupToken(pool), email: 'owner@example.test', name: 'Quota fixture', password, zone: 'UTC' })
  assert.equal(claimed.statusCode, 201)
  async function login(email) {
    const r = await req('POST', '/api/auth/sign-in/email', null, { email, password })
    assert.equal(r.statusCode, 200)
    const cookie = r.headers['set-cookie'].find(c => c.startsWith('__Host-statusrook=')).split(';')[0]
    const session = await req('GET', '/api/v1/session', { cookie })
    assert.equal(session.statusCode, 200)
    return { cookie, ...session.json() }
  }
  const admin = await login('owner@example.test'), secondSession = await login('owner@example.test')
  const created = await provision(pool, { email: 'reader@example.test', name: 'Reader', role: 'viewer' }, admin.id, randomUUID())
  await redeemReset(pool, { token: created.token, password }, randomUUID())
  const viewer = await login('reader@example.test')
  const issued = await req('POST', '/api/v1/tokens', admin,
    { scopes: ['catalog:read'], expiresAt: new Date(Date.now() + 3600000).toISOString() }, { 'idempotency-key': randomUUID() })
  assert.equal(issued.statusCode, 201)
  const token = issued.json().secret
  const settings = (await req('GET', '/api/v1/settings', admin)).json()
  await server.close()
  server = await buildServer(pool, config) // Fresh default windows after fixture provisioning.

  const responses = await Promise.all(Array.from({ length: 120 }, () => req('GET', '/api/v1/overview', admin)))
  assert.ok(responses.every(r => r.statusCode === 200))
  for (const request of [
    () => req('GET', '/api/v1/overview', secondSession, undefined, { 'x-forwarded-for': '203.0.113.5' }),
    () => req('GET', '/api/v1/providers', null, undefined, { authorization: 'Bearer ' + token }),
    () => req('GET', '/api/v1/events', admin),
  ]) {
    const r = await request()
    assert.equal(r.statusCode, 429)
    assert.equal(r.json().status, 429)
    assert.ok(Number(r.headers['retry-after']) > 0)
  }
  assert.equal((await owner.query("SELECT count(*)::int AS n FROM app.audit WHERE action='token.use'")).rows[0].n, 0)
  assert.equal((await req('GET', '/api/v1/overview', viewer)).statusCode, 200)

  const writes = await Promise.all(Array.from({ length: 30 }, () => req('POST', '/api/v1/setup/skip-smtp', admin, {})))
  assert.ok(writes.every(r => r.statusCode === 204))
  const body = Object.fromEntries(['name', 'zone', 'retentionDays', 'intervalFloorSeconds', 'deliveryPaused'].map(k => [k, settings[k]]))
  body.name = 'Must not be persisted'
  const refused = await req('PUT', '/api/v1/settings', secondSession, body, { 'if-match': '"' + settings.version + '"' })
  assert.equal(refused.statusCode, 429)
  assert.ok(Number(refused.headers['retry-after']) > 0)
  assert.equal((await owner.query('SELECT name FROM app.settings')).rows[0].name, settings.name)
})
