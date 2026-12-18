import assert from 'node:assert/strict'
import test from 'node:test'
import { throttle } from '../src/auth/session.mjs'
import { buildServer } from '../src/api/server.mjs'

test('request budgets reserve atomically, keep identities separate and expire with Retry-After', t => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const reserve = throttle({ limit: 2, windowMs: 60000 })
  reserve('one'); reserve('one')
  assert.throws(() => reserve('one'), e => e.status === 429 && e.retryAfter === 60)
  reserve('two')
  now += 59001
  assert.throws(() => reserve('one'), e => e.status === 429 && e.retryAfter === 1)
  now += 999
  assert.doesNotThrow(() => reserve('one'))
})

test('full budget storage fails closed and expired identities free capacity', t => {
  let now = 1000
  t.mock.method(Date, 'now', () => now)
  const reserve = throttle({ limit: 1, windowMs: 1000, capacity: 1 })
  reserve('one')
  assert.throws(() => reserve('two'), e => e.status === 429 && e.retryAfter === 1)
  now += 1000
  assert.doesNotThrow(() => reserve('two'))
  for (const value of [0, -1, NaN, 1.5]) assert.throws(() => throttle({ limit: value, windowMs: 1000 }))
})

test('the direct-peer limiter blocks setup, auth and unknown-route work before database access', async t => {
  let queries = 0
  const server = await buildServer({ query: async () => { queries++; return { rows: [{ claimed: false }] } } },
    { origin: 'https://fixture.example.org', secret: 'x'.repeat(32) })
  t.after(() => server.close())
  for (let i = 0; i < 6000; i++) {
    const r = await server.inject({ url: '/api/v1/setup', headers: { 'x-forwarded-for': '198.51.100.' + i } })
    assert.equal(r.statusCode, 200)
  }
  assert.equal(queries, 6000)
  for (const request of [
    { url: '/api/v1/setup' },
    { method: 'POST', url: '/api/auth/sign-in/email', payload: {} },
    { url: '/unknown' },
  ]) {
    const r = await server.inject({ ...request, headers: { 'x-forwarded-for': '203.0.113.8', 'x-real-ip': '203.0.113.9' } })
    assert.equal(r.statusCode, 429)
    assert.match(r.headers['content-type'], /application\/problem\+json/)
    assert.equal(r.json().status, 429)
    assert.ok(Number(r.headers['retry-after']) > 0)
  }
  assert.equal(queries, 6000)
  assert.equal((await server.inject({ url: '/api/v1/setup', remoteAddress: '127.0.0.2' })).statusCode, 200)
})
