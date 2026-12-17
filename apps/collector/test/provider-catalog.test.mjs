import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import { build, definition, hash } from '../src/catalog/build.mjs'
import { parsers } from '../src/adapters/registry.mjs'
import { evaluate } from '../src/poll/result.mjs'
import { fixture } from './provider-fixtures.mjs'

const root = new URL('../../../providers/', import.meta.url)
const items = []
for (const category of (await readdir(root, { withFileTypes: true })).filter(e => e.isDirectory()).map(e => e.name))
  for (const file of (await readdir(new URL(category + '/', root))).filter(f => f.endsWith('.json')))
    items.push(definition(await readFile(new URL(category + '/' + file, root)), category + '/' + file))
const headers = { 'content-type': 'application/json' }
const now = new Date('2026-06-01T12:00:00Z')
export const samples = {
  postmark: { page: { state: 'degraded' } },
  heroku: { status: [{ system: 'Apps', status: 'red' }], incidents: [], scheduled: [] },
  oci: { realm: 'oc1', regionHealthReports: [{
    regionId: 'west', regionName: 'West', serviceHealthReports: [
      { serviceId: 'compute', serviceStatus: 'NormalPerformance', incidents: [] },
    ],
  }] },
  zendesk: { data: [{ id: 'incident', type: 'incident', attributes: {
    started_at: '2026-06-01T11:00:00Z', resolved_at: null, status: 'investigating', impact: 'major',
  }, relationships: { incident_updates: { data: [{ id: 'update', type: 'incident_update' }] } } }],
  included: [{ id: 'update', type: 'incident_update', attributes: { created_at: '2026-06-01T11:20:00Z' } }] },
}

test('all provider definitions build together with explicit approvals', async () => {
  const expectedIds = Object.keys(JSON.parse(await readFile(new URL('approved.json', root))))
  assert.ok(items.length > 0)
  assert.deepEqual(items.map(i => i.id).sort(), expectedIds.sort())
  assert.equal(new Set(items.map(i => i.id)).size, items.length)
  assert.equal(new Set(items.flatMap(i => i.sources.map(s => s.endpoint))).size, items.reduce((n, i) => n + i.sources.length, 0))
  const catalog = await build(root.pathname, Object.fromEntries(items.map(i => [i.id, hash(i)])))
  assert.equal(catalog.providers.length, items.length)
  await assert.rejects(build(root.pathname, {}), /unapproved definition/)
  assert.equal((await build()).providers.length, items.length)
})

for (const item of items) test(item.id + ' uses a registered production parser', () => {
  const [source] = item.sources
  const parser = parsers.get(source.adapter)
  assert.equal(typeof parser, 'function')
  const content = ['atom', 'rss', 'redis-rss', 'azure'].includes(source.adapter) ? 'application/xml' : 'application/json'
  const body = Buffer.from(samples[source.adapter] ? JSON.stringify(samples[source.adapter]) : fixture(source, item.id, false))
  const run = (body) => evaluate({ source, horizon: source.staleAfterSeconds }, {
    status: 200, headers: { 'content-type': content }, body,
  }, now, parser)
  const result = run(body)
  assert.equal(result.error, undefined)
  assert.equal(result.result.coverage, source.coverage)
  assert.deepEqual(run(body), result)
  assert.equal(run(Buffer.from('{}')).error, 'invalid-payload')
  assert.equal(run(body.subarray(0, -1)).error, 'invalid-payload')
})

test('custom APIs preserve coarse states and fail closed on malformed data', () => {
  for (const adapter of Object.keys(samples)) {
    const parse = (data) => parsers.get(adapter)(Buffer.from(JSON.stringify(data)), headers)
    assert.throws(() => parse({}))
    assert.throws(() => parse(null))
  }
  const read = (adapter, sample) => parsers.get(adapter)(Buffer.from(JSON.stringify(sample)), headers)
  assert.equal(read('postmark', { page: { state: 'operational' } }).impact, 'operational')
  assert.equal(read('postmark', samples.postmark).impact, 'unknown')
  assert.throws(() => read('postmark', { page: { state: 'new-state' } }))
  assert.throws(() => read('heroku', { ...samples.heroku, status: [] }))
  assert.throws(() => read('heroku', { ...samples.heroku, status: [{ system: 'Apps', status: 'blue' }] }))
  const oci = structuredClone(samples.oci)
  oci.regionHealthReports[0].serviceHealthReports[0].serviceStatus = 'Unrecognized'
  assert.equal(read('oci', oci).observations[0].impact, 'unknown')
  oci.regionHealthReports.push(oci.regionHealthReports[0])
  assert.throws(() => read('oci', oci))
  assert.deepEqual(read('zendesk', { data: [], included: [] }), { coverage: 'events', count: 0, incidents: [] })
  const zendesk = structuredClone(samples.zendesk)
  assert.throws(() => read('zendesk', { ...zendesk, included: [] }))
  zendesk.data[0].attributes.status = 'resolved'
  assert.throws(() => read('zendesk', zendesk))
})

test('Redis RSS uses stable links and bounds a large history to recent unique events', () => {
  const parser = parsers.get('redis-rss')
  const xml = (items) => Buffer.from('<rss><channel>' + items + '</channel></rss>')
  const item = (id, date) => '<item><link>https://example.org/' + id + '</link><pubDate>' + date +
    '</pubDate><description>Private prose</description></item>'
  const date = 'Mon, 01 Jun 2026 11:00:00 GMT'
  const many = Array.from({ length: 3063 }, (_, i) => item(i, date)).join('')
  const result = parser(xml(many), { 'content-type': 'application/rss+xml' })
  assert.equal(result.count, 2000)
  assert.equal(new Set(result.incidents.map(i => i.key)).size, 2000)
  assert.ok(!JSON.stringify(result).includes('Private prose'))
  const repeat = parser(xml(item('same', date) + item('same', 'Mon, 01 Jun 2026 10:00:00 GMT')), {
    'content-type': 'application/rss+xml',
  })
  assert.equal(repeat.count, 1)
  assert.equal(repeat.incidents[0].reportedAt, '2026-06-01T11:00:00.000Z')
  assert.throws(() => parser(xml('<item><pubDate>' + date + '</pubDate></item>'), {
    'content-type': 'application/rss+xml',
  }))
})

test('Better Stack accepts mislabeled JSON only after full resource validation', () => {
  const parser = parsers.get('better-stack')
  const body = Buffer.from(fixture({ adapter: 'better-stack' }, 'sample', false))
  assert.equal(parser(body, { 'content-type': 'text/html; charset=utf-8' }).count, 1)
  assert.throws(() => parser(Buffer.from('<html>Oops</html>'), { 'content-type': 'text/html' }))
  assert.throws(() => parser(Buffer.from('{}'), { 'content-type': 'text/html' }))
})
