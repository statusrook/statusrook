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

test('Zen Internet RSS uses a standalone Z for UTC and still requires a timezone', () => {
  const parseDate = zone => feed('rss')(Buffer.from(
    '<rss><channel><item><guid>fault</guid><pubDate>Fri, 18 Dec 2026 20:11:19' + zone +
    '</pubDate></item></channel></rss>'), { 'content-type': 'text/xml' }, {}, new Date('2026-12-19T00:00:00Z'))
  assert.equal(parseDate(' Z').incidents[0].reportedAt, '2026-12-18T20:11:19.000Z')
  assert.deepEqual(parseDate(' Z'), parseDate(' +0000'))
  for (const zone of ['', ' XYZ', ' Z extra']) assert.throws(() => parseDate(zone), /invalid-feed/)
})

test('RSS defers future publications and publishes them once due without permitting premature conditional hits', async () => {
  const { evaluate } = await import('../src/poll/result.mjs')
  const now = new Date('2026-12-17T12:00:00Z')
  const future = 'Tue, 22 Dec 2026 04:00:00 +0000'
  const past = 'Wed, 16 Dec 2026 04:00:00 +0000'
  const item = (key, date) => '<item><guid>' + key + '</guid><pubDate>' + date + '</pubDate></item>'
  const body = Buffer.from('<rss><channel>' + item('past', past) + item('future', future) + '</channel></rss>')
  const source = { adapter: 'rss', coverage: 'events', staleAfterSeconds: 2700 }
  const response = { status: 200, headers: { 'content-type': 'application/rss+xml', etag: '"same"',
    'last-modified': 'Wed, 16 Dec 2026 04:00:00 GMT' }, body }
  const job = { source, horizon: 2700 }
  const before = evaluate(job, response, now, feed('rss'))
  assert.equal(before.error, undefined)
  assert.equal(before.result.count, 1)
  assert.equal(before.result.deferredCount, 1)
  assert.equal(before.result.deferredUntil, '2026-12-22T04:00:00.000Z')
  assert.equal(before.etag, null)
  assert.equal(before.modified, null)
  const due = evaluate(job, response, new Date('2026-12-22T04:00:00Z'), feed('rss'))
  assert.equal(due.result.count, 2)
  assert.equal(due.result.deferredCount, undefined)
  assert.equal(due.etag, '"same"')
  assert.equal(due.result.incidents[1].phase, 'open')
  assert.equal(before.result.incidents[0].key, due.result.incidents[0].key)
  assert.equal(evaluate(job, { ...response, body: Buffer.from('<rss><channel>' + item('bad','invalid') + '</channel></rss>') },
    now, feed('rss')).error, 'invalid-payload')
})

test('RSS future-only feeds remain event evidence and input limits include deferred entries', async () => {
  const { evaluate } = await import('../src/poll/result.mjs')
  const now = new Date('2026-12-17T12:00:00Z')
  const item = '<item><guid>future</guid><pubDate>Tue, 22 Dec 2026 04:00:00 +0000</pubDate></item>'
  const response = { status: 200, headers: { 'content-type': 'application/rss+xml' },
    body: Buffer.from('<rss><channel>' + item + '</channel></rss>') }
  const job = { source: { adapter: 'rss', coverage: 'events' }, horizon: 2700 }
  const result = evaluate(job, response, now, feed('rss'))
  assert.deepEqual(result.result.incidents, [])
  assert.equal(result.result.coverage, 'events')
  assert.equal(result.result.impact, undefined)
  assert.equal(evaluate(job, { ...response, body: Buffer.from('<rss><channel>' + item.repeat(2001) + '</channel></rss>') },
    now, feed('rss')).error, 'invalid-payload')
  const atom = { ...response, headers: { 'content-type': 'application/atom+xml' },
    body: Buffer.from('<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>future</id><updated>2026-12-22T04:00:00Z</updated></entry></feed>') }
  assert.equal(evaluate(job, atom, now, feed('atom')).error, 'invalid-payload')
})
