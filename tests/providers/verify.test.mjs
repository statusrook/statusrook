import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { loadProvider, probeProvider } from '../../scripts/providers/verify.mjs'

const template = new URL('../../templates/providers/network/new-provider.json', import.meta.url)
const provider = JSON.parse(await readFile(template))
const response = (body, status = 200, headers = {}) => ({ status, body: Buffer.from(JSON.stringify(body)),
  headers: { 'content-type': 'application/json', ...headers } })
const snapshot = { page: { id: 'sample' }, status: { indicator: 'none' }, components: [{
  id: 'api', name: 'Example API', status: 'operational',
}], incidents: [], scheduled_maintenances: [] }

test('new provider template validates independently of the runtime manifest', async () => {
  const item = await loadProvider(template)
  assert.equal(item.id, 'new-provider')
  const output = spawnSync(process.execPath, ['scripts/providers/verify.mjs', '--schema-only', template.pathname], { encoding: 'utf8' })
  assert.equal(output.status, 0)
  assert.equal(JSON.parse(output.stdout).result, 'schema-valid')
})

test('validator rejects malformed JSON, duplicate keys, wrong filenames and bad source policy', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'sr-provider-'))
  t.after(() => rm(directory, { recursive: true }))
  await mkdir(join(directory, 'network'))
  const path = join(directory, 'network', 'new-provider.json')
  for (const text of ['{', JSON.stringify(provider).replace('"schemaVersion":1', '"schemaVersion":1,"schemaVersion":1'),
    JSON.stringify({ ...provider, sources: [{ ...provider.sources[0], minimumSeconds: 900 }] }),
    JSON.stringify({ ...provider, sources: [{ ...provider.sources[0], endpoint: 'http://127.0.0.1/' }] }),
    JSON.stringify({ ...provider, id: 'different-provider' })]) {
    await writeFile(path, text)
    await assert.rejects(loadProvider(path))
  }
})

test('live probe uses each source adapter and emits only diagnostic metadata', async () => {
  const secret = 'DO_NOT_LOG_VENDOR_TEXT'
  const output = await probeProvider(provider, { transport: async (source, validators, signal) => {
    assert.equal(source.endpoint, provider.sources[0].endpoint)
    assert.deepEqual(validators, {})
    assert.equal(signal.aborted, false)
    return response({ ...snapshot, vendorText: secret })
  } })
  assert.equal(output[0].result, 'valid')
  assert.equal(output[0].count, 1)
  assert.equal(output[0].coverage, 'snapshot')
  assert.ok(!JSON.stringify(output).includes(secret))
})

test('probe fails on throttling, invalid bodies, redirects and unsupported adapters without retrying', async () => {
  for (const [value, expected] of [[response({}, 429, { 'retry-after': '60' }), 'http-429'],
    [response({}, 503), 'http-503'], [response({}, 304), 'invalid-304'],
    [response({}), 'invalid-payload']]) {
    let requests = 0
    const [result] = await probeProvider(provider, { transport: async () => { requests++; return value } })
    assert.equal(result.result, expected)
    assert.equal(requests, 1)
  }
  const [redirect] = await probeProvider(provider, { transport: async () => { throw Error('redirect') } })
  assert.equal(redirect.result, 'redirect')
  const [unsupported] = await probeProvider({ ...provider, sources: [{ ...provider.sources[0], adapter: 'unknown' }] })
  assert.equal(unsupported.result, 'unsupported-adapter')
})

test('multi-source checks report each source and avoid bursting a shared origin', async () => {
  const other = { ...provider.sources[0], key: 'second', endpoint: 'https://other.example.org/api/v2/summary.json' }
  let calls = 0
  const results = await probeProvider({ ...provider, sources: [...provider.sources, other,
    { ...other, key: 'third' }] }, { transport: async () => { calls++; return response(snapshot) } })
  assert.deepEqual(results.map(r => r.result), ['valid', 'valid', 'host-budget'])
  assert.equal(calls, 2)
})

test('live checks retry transient connection failures within a bounded budget and keep persistent and policy failures blocking', async () => {
  const item = { ...provider, sources: [{ ...provider.sources[0], requestsPerHour: 4 }] }
  let calls = 0, delays = 0
  const [recovered] = await probeProvider(item, { retryTransport: true, delay: async ms => {
    assert.equal(ms, 5000); delays++
  }, transport: async () => {
    if (++calls === 1) throw Object.assign(Error('socket'), { code: 'ECONNRESET' })
    return response(snapshot)
  } })
  assert.equal(recovered.result, 'valid')
  assert.equal(recovered.attempts, 2)
  assert.equal(delays, 1)
  for (const [error, expectedCalls] of [[Object.assign(Error('timeout'), { code: 'ABORT_ERR' }), 3],
    [Object.assign(Error('certificate'), { code: 'CERT_HAS_EXPIRED' }), 1], [Error('unsafe-dns'), 1]]) {
    calls = 0
    const [result] = await probeProvider(item, { retryTransport: true, delay: async () => {},
      transport: async () => { calls++; throw error } })
    assert.equal(result.result, 'transport-error')
    assert.equal(calls, expectedCalls)
  }
  calls = 0
  const [denied] = await probeProvider(item, { retryTransport: true, delay: async () => {},
    transport: async () => { calls++; return response({}, 429) } })
  const [budgeted] = await probeProvider({ ...item, sources: [{ ...item.sources[0], requestsPerHour: 2 }] },
    { retryTransport: true, delay: async () => {}, transport: async () => {
      throw Object.assign(Error('reset'), { code: 'ECONNRESET' })
    } })
  assert.equal(budgeted.attempts, 2)
  assert.equal(denied.result, 'http-429')
  assert.equal(calls, 1)
})

test('live checks retry gateway errors, keep persistent outages blocking and never retry ahead of Retry-After', async () => {
  const item = { ...provider, sources: [{ ...provider.sources[0], requestsPerHour: 4 }] }
  const probe = async (transport, source = item) => {
    let calls = 0
    const [result] = await probeProvider(source, { retryTransport: true, delay: async ms => assert.equal(ms, 5000),
      transport: async () => transport(++calls) })
    assert.equal(result.attempts, calls)
    return result
  }
  for (const status of [502, 503, 504]) {
    const recovered = await probe(call => call === 1 ? response({}, status) : response(snapshot))
    assert.equal(recovered.result, 'valid')
    assert.equal(recovered.httpStatus, 200)
    assert.equal(recovered.attempts, 2)
    const persistent = await probe(() => response({}, status))
    assert.equal(persistent.result, 'http-' + status)
    assert.equal(persistent.attempts, 3)
    const deferred = await probe(() => response({}, status, { 'retry-after': '60' }))
    assert.equal(deferred.result, 'http-' + status)
    assert.equal(deferred.attempts, 1)
  }
  for (const status of [403, 404, 500]) assert.equal((await probe(() => response({}, status))).attempts, 1)
  const budgeted = await probe(() => response({}, 502), { ...item, sources: [{ ...item.sources[0], requestsPerHour: 2 }] })
  assert.equal(budgeted.attempts, 2)
  const dropped = await probe(call => {
    if (call === 1) return response({}, 502)
    throw Object.assign(Error('certificate'), { code: 'CERT_HAS_EXPIRED' })
  })
  assert.equal(dropped.result, 'transport-error')
  assert.equal(dropped.httpStatus, undefined)
})
