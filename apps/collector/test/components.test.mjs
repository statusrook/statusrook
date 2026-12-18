import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { definition } from '../src/catalog/build.mjs'
import { betterStack, mappedComponents } from '../src/adapters/components.mjs'
import { evaluate } from '../src/poll/result.mjs'

const example = (await readFile(new URL('../../../docs/providers/adapters.md', import.meta.url), 'utf8'))
  .split('```yaml')[1].split('```')[0]
const mapping = { collection: '/data/components', id: '/id', label: '/name', status: '/attributes/status',
  states: { ok: 'operational', outage: 'major', work: 'maintenance' } }
function source(adapter, map, endpoint = '/index.json') {
  const yaml = example.replace('statuspage', adapter).replace('/api/v2/summary.json', endpoint)
    .replace('components, incidents, maintenance', 'components, impact')
    .replace('    coverage:', (map ? '    mapping: ' + JSON.stringify(map) + '\n' : '') + '    coverage:')
  return definition(Buffer.from(yaml), 'cloud/example-cloud.yaml').sources[0]
}
const payload = obj => Buffer.from(JSON.stringify(obj))
const headers = { 'content-type': 'application/json', etag: '"v1"' }

test('only fixed component pointers and literal enum mappings pass catalog validation', () => {
  assert.throws(() => source('json'))
  assert.throws(() => source('better-stack', mapping))
  assert.throws(() => source('better-stack', null, '/api/v2/resources'))
  assert.throws(() => source('better-stack', null, '/index.json?token=example'))
  for (const override of [{ collection: '$.items[*]' }, { id: '/__proto__' }, { status: '/attributes/url' },
    { transform: 'eval' }, { states: { '.*': 'major' } }, { states: { ok: 'process.exit()' } }, { states: {} }])
    assert.throws(() => source('json', { ...mapping, ...override }))
})

test('mapped components reject partial snapshots and warn on unknown literal states', () => {
  const config = source('json', mapping)
  const row = status => ({ id: 'api', name: 'API', attributes: { status } })
  const parse = components => mappedComponents(payload({ data: { components } }), headers, config)
  assert.equal(parse([row('outage')]).observations[0].impact, 'major')
  assert.equal(parse([row('work')]).observations[0].maintenance, true)
  const result = parse([row('toString')])
  assert.equal(result.observations[0].impact, 'unknown')
  assert.deepEqual(result.warnings, [{ code: 'unknown-state', id: 'api' }])
  for (const bad of [undefined, [], {}, [row(1)], [row('ok'), row('ok')], [row({})], [{}]])
    assert.throws(() => parse(bad))
})

test('public Better Stack resources, maintenance, stale third parties and cache validation', () => {
  const config = source('better-stack')
  const type = 'status_page_resource'
  const items = ['operational','degraded','downtime','maintenance','degraded'].map((status, i) => ({
    type, id: String(i), attributes: { public_name: 'Service ' + i, status,
      status_not_updated_since: i === 4 ? '2026-01-01T00:00:00Z' : null },
  }))
  const refs = items.map(({ id }) => ({ id, type }))
  const data = { type: 'status_page', id: 'page', relationships: { resources: { data: refs } } }
  const body = payload({ data, included: [...items, { type: 'status_report' }] })
  const job = { source: config, horizon: 900 }
  const read = (status, age) => evaluate(job, { status, body, headers: { ...headers, age } }, new Date(), betterStack)
  const first = read(200, '30')
  assert.equal(first.cacheAge, 30)
  assert.deepEqual(first.result.observations.map(o => o.impact), ['operational','degraded','major','unknown','unknown'])
  assert.equal(first.result.observations[3].maintenance, true)
  assert.equal(first.result.warnings[0].code, 'stale-resource')
  assert.equal(read(304, '30').error, 'invalid-304')
  Object.assign(job, { last_valid: new Date(), baseline_hash: 'a', mapping_hash: 'a', snapshot_hash: first.digest, etag: first.etag })
  assert.equal(read(304, '30').unchanged, true)
  for (const status of [200,304]) assert.equal(read(status, '900').error, 'invalid-payload')
  assert.throws(() => betterStack(payload({ data, included: items.slice(1) }), headers))
})
