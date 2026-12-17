import test from 'node:test'
import assert from 'node:assert/strict'
import { googleCloud, instatusSummary } from '../src/adapters/cloud.mjs'
import { summary } from '../src/adapters/statuspage.mjs'
import { feed } from '../src/adapters/xml.mjs'

const parse = (fn, input) => fn(Buffer.from(JSON.stringify(input)), { 'content-type': 'application/json' })
const start = '2026-01-01T00:00:00Z',
  updated = '2026-01-02T00:00:00Z'

test('Statuspage v2 preserves components, maintenance and explicit resolution. Partial summaries fail closed', () => {
  const incident = {
    id: 'incident',
    impact: 'major',
    status: 'resolved',
    created_at: start,
    updated_at: updated,
    resolved_at: updated,
    components: [{ id: 'api' }],
    incident_updates: [{ id: 'update', created_at: start, status: 'investigating' }],
  }
  const work = {
    ...incident,
    id: 'work',
    status: 'scheduled',
    impact: 'maintenance',
    scheduled_for: start,
    scheduled_until: updated,
    incident_updates: [],
    resolved_at: null,
  }
  const input = {
    page: { id: 'site' },
    components: [
      { id: 'api', name: 'API', status: 'partial_outage' },
      { id: 'web', name: 'Web', status: 'under_maintenance' },
    ],
    status: { indicator: 'major' },
    incidents: [incident],
    scheduled_maintenances: [work],
  }
  const result = parse(summary, input)
  assert.deepEqual(
    result.incidents.map((i) => i.phase),
    ['open', 'resolved', 'planned'],
  )
  assert.equal(result.observations[0].impact, 'partial')
  assert.equal(result.observations[1].maintenance, true)
  assert.equal(result.incidents[2].schedule.end, new Date(updated).toISOString())
  const unknown = parse(summary, {
    ...input,
    scheduled_maintenances: [{ ...work, status: 'postponed', scheduled_until: null }],
  })
  assert.equal(unknown.incidents[2].schedule.end, null)
  assert.equal(unknown.incidents[2].phase, 'postponed')
  assert.throws(() => parse(summary, { ...input, components: [] }))
  assert.throws(() => parse(summary, { ...input, incidents: undefined }))
})

for (const format of ['rss', 'atom'])
  test(format + ' keeps stable keys, detects edits and rejects DTDs and oversized entries', () => {
    const atom = format === 'atom'
    const wrap = (items) =>
      atom
        ? '<feed xmlns="http://www.w3.org/2005/Atom">' + items + '</feed>'
        : '<rss><channel>' + items + '</channel></rss>'
    const item = (title) =>
      atom
        ? '<entry><id>urn:stable</id><updated>' + updated + '</updated><title>' + title + '</title></entry>'
        : '<item><guid>stable</guid><pubDate>Fri, 02 Jan 2026 00:00:00 GMT</pubDate><title>' +
          title +
          '</title></item>'
    const read = (xml) => feed(format)(Buffer.from(xml), { 'content-type': 'application/xml' }).incidents
    const [first] = read(wrap(item('one')))
    const [second] = read(wrap(item('two')))
    assert.equal(first.key, second.key)
    assert.notEqual(first.change, second.change)
    assert.deepEqual(read(wrap('')), [])
    assert.throws(() => read(wrap('<wrapper>' + item('hidden') + '</wrapper>')))
    assert.throws(() => read(wrap(atom ? '<item/>' : '<entry/>')))
    assert.throws(() => read(wrap(item('one') + '<wrapper>' + item('hidden') + '</wrapper>')))
    assert.deepEqual(read(wrap('<atom:link xmlns:atom="http://www.w3.org/2005/Atom" href="https://example.org/"/>')), [])
    assert.throws(() => read('<!DOCTYPE feed>' + wrap('')))
    assert.throws(() => read(wrap(item('a'.repeat(65536)))))
    assert.throws(() => read(wrap(item('&custom;'))))
  })

test('Google Cloud keeps location history separate from product keys and only closes on end', () => {
  const row = {
    id: 'event',
    begin: start,
    modified: updated,
    affected_products: [{ id: 'product' }],
    currently_affected_locations: [{ id: 'east' }],
    updates: [{ when: start, affected_locations: [{ id: 'west' }] }],
  }
  const [past, present] = parse(googleCloud, [row]).incidents
  assert.equal(past.scope[1].key, 'west')
  assert.deepEqual(present.scope, [
    { kind: 'component', key: 'product' },
    { kind: 'region', key: 'east' },
  ])
  assert.equal(present.phase, 'open')
  assert.equal(parse(googleCloud, [{ ...row, end: updated }]).incidents.at(-1).phase, 'resolved')
  assert.throws(() => parse(googleCloud, [{ ...row, affected_products: null }]))
})

test('Instatus public summary never infers severity from HASISSUES', () => {
  const input = {
    page: { status: 'HASISSUES' },
    activeIncidents: [{ id: 'abc', started: start, status: 'IDENTIFIED', updatedAt: updated }],
    activeMaintenances: [],
  }
  const result = parse(instatusSummary, input)
  assert.equal(result.impact, 'unknown')
  assert.equal(result.incidents[0].impact, 'unknown')
  assert.throws(() => parse(instatusSummary, { ...input, version: 3 }))
  assert.throws(() => parse(instatusSummary, { ...input, page: { status: 'NEW' } }))
})

test('Instatus compact operational summary provides only a page signal', () => {
  const page = { name: 'Demo', url: 'https://example.org', status: 'UP' }
  assert.deepEqual(parse(instatusSummary, { page }), {
    coverage: 'snapshot', impact: 'operational', count: 0, incidents: [],
  })
  for (const extra of [{ activeIncidents: null }, { activeMaintenances: [] }, { version: 2 }, { future: true }])
    assert.throws(() => parse(instatusSummary, { page, ...extra }))
  for (const status of ['HASISSUES', 'UNDERMAINTENANCE'])
    assert.throws(() => parse(instatusSummary, { page: { ...page, status } }))
})
