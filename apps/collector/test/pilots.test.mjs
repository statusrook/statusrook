import { betterStack } from '../src/adapters/components.mjs'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build, definition } from '../src/catalog/build.mjs'
import { evaluate } from '../src/poll/result.mjs'
import { summary } from '../src/adapters/statuspage.mjs'
import { feed } from '../src/adapters/xml.mjs'
import { googleCloud, instatusSummary } from '../src/adapters/cloud.mjs'

const script = fileURLToPath(new URL('../../../tests/providers/pilots.py', import.meta.url))
const drafts = (...args) => JSON.parse(execFileSync('python3', [script, ...args], { encoding: 'utf8' }))
const leads = drafts()
const batches = drafts('--b01-b03')
const nextBatches = drafts('--b04-b07')
const mixed = drafts('--b08-b11')
const reserves = drafts('--b11-reserve')
const remaining = drafts('--b12-b22')
const allReviews = [...leads, ...batches, ...nextBatches, ...mixed, ...remaining]
const enabledFixtures = mixed.filter((row) => row.draft)
const reviewed = batches.filter((row) => row.draft)
const shipped = (await build()).providers
const parsers = {
  azure: feed('azure'),
  'better-stack': betterStack,
  statuspage: summary,
  atom: feed('atom'),
  rss: feed('rss'),
  gcp: googleCloud,
  instatus: instatusSummary,
}
const now = new Date('2026-06-01T12:00:00Z')
const start = '2026-06-01T11:00:00Z'

function fixture(source, key, resolved) {
  const part = { id: key + '-api', name: 'Sample API', status: resolved ? 'operational' : 'major_outage' }
  const id = key + '-event'
  if (source.adapter === 'atom')
    return (
      '<feed xmlns="http://www.w3.org/2005/Atom">' +
      (resolved
        ? ''
        : '<entry><id>' + id + '</id><updated>' + start + '</updated><title>Sample</title></entry>') +
      '</feed>'
    )
  if (['azure', 'rss'].includes(source.adapter)) {
    const item =
      '<item><guid>' +
      id +
      '</guid><title>Sample</title><pubDate>Mon, 01 Jun 2026 11:00:00 GMT</pubDate></item>'
    return '<rss><channel>' + (resolved ? '' : item) + '</channel></rss>'
  }
  if (source.adapter === 'better-stack') {
    const resource = { type: 'status_page_resource', id: part.id }
    return JSON.stringify({
      data: { type: 'status_page', id: key, relationships: { resources: { data: [resource] } } },
      included: [
        {
          ...resource,
          attributes: { public_name: 'Sample API', status: resolved ? 'operational' : 'downtime' },
        },
      ],
    })
  }
  const row = {
    statuspage: {
      page: { id: key },
      status: { indicator: resolved ? 'none' : 'critical' },
      components: [part],
      incidents: [
        {
          id,
          status: resolved ? 'resolved' : 'investigating',
          impact: 'critical',
          components: [part],
          created_at: start,
          updated_at: resolved ? now : start,
          resolved_at: resolved ? now : null,
        },
      ],
      scheduled_maintenances: [],
    },
    gcp: [
      {
        id,
        begin: start,
        modified: resolved ? now : start,
        updates: [],
        affected_products: [part],
        currently_affected_locations: [{ id: key + '-west' }],
        end: resolved ? now : null,
      },
    ],
    instatus: {
      page: { status: resolved ? 'UP' : 'HASISSUES' },
      activeMaintenances: [],
      activeIncidents: [
        {
          id,
          started: start,
          updatedAt: resolved ? now : start,
          status: resolved ? 'RESOLVED' : 'INVESTIGATING',
        },
      ],
    },
  }[source.adapter]
  return JSON.stringify(row)
}

test('two five-source review batches, distinct endpoints and explicitly separated approvals', () => {
  assert.deepEqual(
    leads.map((l) => l.batch),
    [...Array(5).fill('P1'), ...Array(5).fill('P2')],
  )
  assert.equal(new Set(leads.map((l) => l.draft.sources[0].endpoint)).size, 10)
  assert.ok(new Set(leads.map((l) => l.draft.sources[0].adapter)).size >= 2)
  for (const { draft, accepted } of leads)
    assert.equal(
      shipped.some((p) => p.id === draft.id),
      accepted,
    )
})

test('B01 to B03 keep fifteen distinct reviews separate from release approvals', () => {
  for (const batch of ['B01', 'B02', 'B03'])
    assert.equal(batches.filter((row) => row.batch === batch).length, 5)
  assert.equal(new Set(batches.map((row) => row.blocked ?? row.draft.id)).size, 15)
  assert.deepEqual(
    batches.filter((row) => row.blocked).map((row) => row.blocked),
    [],
  )
  assert.equal(new Set(reviewed.map((row) => row.draft.sources[0].endpoint)).size, 15)
  for (const { draft, blocked, accepted } of batches) {
    if (blocked) assert.equal(accepted, false)
    assert.equal(
      shipped.some((p) => p.id === (blocked ?? draft.id)),
      accepted,
    )
  }
})

test('B04–B07 use distinct canonical summary endpoints and stay out of builds on hold', () => {
  const ids = new Set([...leads, ...reviewed].map(({ draft }) => draft.id))
  const endpoints = new Set([...leads, ...reviewed].map(({ draft }) => draft.sources[0].endpoint))
  assert.equal(nextBatches.length, 20)
  for (const batch of ['B04', 'B05', 'B06', 'B07'])
    assert.equal(nextBatches.filter((item) => item.batch === batch).length, 5)
  for (const { draft, accepted } of nextBatches) {
    const [source] = draft.sources
    assert.equal(ids.has(draft.id), false)
    assert.equal(endpoints.has(source.endpoint), false)
    ids.add(draft.id)
    endpoints.add(source.endpoint)
    assert.equal(source.endpoint, new URL('/api/v2/summary.json', draft.homepage).href)
    if (draft.id === 'zoom') assert.equal(new URL(source.endpoint).host, 'www.zoomstatus.com')
    assert.equal(source.adapter, 'statuspage')
    assert.equal(source.intervalSeconds * source.requestsPerHour, 3600)
    assert.equal(source.minimumSeconds, 300)
    assert.equal(source.staleAfterSeconds, 900)
    assert.equal(draft.review.textPolicy, 'facts-only')
    if (draft.review.evidence.includes('hold:')) assert.equal(accepted, false)
    const released = shipped.find((p) => p.id === draft.id)
    assert.equal(Boolean(released), accepted)
    if (released) assert.equal(released.sources[0].endpoint, source.endpoint)
  }
})

test('B08–B11 have distinct endpoints and separate blocked candidates from reserves', () => {
  for (const batch of ['B08', 'B09', 'B10', 'B11'])
    assert.equal(mixed.filter((row) => row.batch === batch).length, 5)
  assert.equal(mixed.length, 20)
  assert.deepEqual(
    mixed.filter((row) => row.blocked),
    [{ batch: 'B11', blocked: 'railway', accepted: false }],
  )
  assert.ok(!shipped.some((p) => p.id === 'railway'))
  assert.deepEqual(
    reserves.map((row) => [row.batch, row.draft.id]),
    [['B19', 'hugging-face']],
  )
  const all = [...leads, ...reviewed, ...nextBatches, ...enabledFixtures, ...reserves]
  for (const get of [(p) => p.id, (p) => p.sources[0].endpoint])
    assert.equal(new Set(all.map((row) => get(row.draft))).size, all.length)
  for (const { draft, accepted } of [...enabledFixtures, ...reserves]) {
    const [source] = draft.sources
    const endpoint = new URL(source.endpoint)
    assert.equal(endpoint.protocol, 'https:')
    assert.equal(
      endpoint.origin,
      draft.id === 'ovhcloud' ? 'https://public-cloud.status-ovhcloud.com' : new URL(draft.homepage).origin,
    )
    assert.equal(endpoint.search + endpoint.hash + endpoint.username + endpoint.password, '')
    const events = source.adapter !== 'statuspage'
    if (!events) assert.equal(endpoint.pathname, '/api/v2/summary.json')
    assert.equal(source.coverage, events ? 'events' : 'snapshot')
    assert.deepEqual(
      source.capabilities,
      events ? ['incidents'] : ['components', 'incidents', 'maintenance', 'impact'],
    )
    assert.equal(source.minimumSeconds, events ? 900 : 300)
    assert.equal(source.minimumSeconds * source.requestsPerHour, 3600)
    assert.equal(source.staleAfterSeconds, source.minimumSeconds * 3)
    if (draft.review.evidence.includes('hold:')) assert.equal(accepted, false)
    const released = shipped.find((p) => p.id === draft.id)
    assert.equal(Boolean(released), accepted)
    if (released) assert.equal(released.sources[0].endpoint, source.endpoint)
  }
})

test('every registered candidate has one review and held sources stay out of builds', () => {
  assert.equal(allReviews.length, 120)
  const ids = new Set()
  const endpoints = new Set()
  for (const { draft, blocked, accepted } of allReviews) {
    const id = blocked ?? draft.id
    assert.ok(!ids.has(id))
    ids.add(id)
    assert.equal(shipped.some((item) => item.id === id), accepted)
    if (blocked) {
      assert.equal(accepted, false)
      continue
    }
    const [source] = draft.sources
    assert.ok(!endpoints.has(source.endpoint))
    endpoints.add(source.endpoint)
  }
  assert.equal(endpoints.size, 96)
})

test('manual pilot checker lists the ten pinned endpoints offline', () => {
  const checker = fileURLToPath(new URL('../../../tests/providers/check-pilot.mjs', import.meta.url))
  const inventory = execFileSync(process.execPath, [checker], { encoding: 'utf8' })
  assert.deepEqual(inventory.trim().split('\n'), leads.map(({ draft }) => draft.id + ' ' + draft.sources[0].endpoint))
  for (const [target, ci] of [['all', 'true'], ['https://example.invalid/', '']]) {
    const denied = spawnSync(process.execPath, [checker, '--once', target], {
      encoding: 'utf8', env: { ...process.env, CI: ci },
    })
    assert.equal(denied.status, 1)
    assert.equal(denied.stdout, '')
    assert.match(denied.stderr, /Expected a manual/)
  }
})

for (const { batch, draft } of allReviews.filter((row) => row.draft))
  test(batch + ' offline conformance for ' + draft.id, () => {
    const {
      sources: [source],
    } = definition(Buffer.from(JSON.stringify(draft)), draft.category + '/' + draft.id + '.yaml')
    const headers = {
      'content-type':
        source.adapter === 'atom'
          ? 'application/atom+xml'
          : ['azure', 'rss'].includes(source.adapter)
            ? 'application/rss+xml'
            : 'application/json',
    }
    const read = (text) =>
      evaluate(
        { source, horizon: source.staleAfterSeconds },
        { status: 200, body: Buffer.from(text), headers },
        now,
        parsers[source.adapter],
      )
    const sample = fixture(source, draft.id, false)
    const initial = read(sample)
    assert.deepEqual(read(sample), initial)
    assert.equal(read(sample.slice(0, -1)).error, 'invalid-payload')
    if (['atom', 'rss'].includes(source.adapter)) {
      const [event] = initial.result.incidents
      const [update] = read(sample.replace('Sample', 'Resolved')).result.incidents
      assert.equal(event.key, update.key)
      assert.notEqual(event.change, update.change)
      assert.equal(update.phase, 'open')
      assert.equal(update.impact, 'unknown')
      assert.deepEqual(update.scope, [])
      assert.ok(!JSON.stringify(update).includes('Resolved'))
      assert.equal(read(sample.replace(draft.id + '-event', '')).error, 'invalid-payload')
      assert.equal(read(sample.replace(/(GMT|00Z)/, '')).error, 'invalid-payload')
      assert.equal(read('<!DOCTYPE rss>' + sample).error, 'invalid-payload')
    }
    if (source.adapter === 'better-stack') {
      assert.equal(initial.result.observations[0].impact, 'major')
      assert.equal(read(fixture(source, draft.id, true)).result.observations[0].impact, 'operational')
      return
    }
    if (source.adapter === 'statuspage') {
      assert.equal(initial.result.observations[0].impact, 'major')
      const doc = JSON.parse(sample)
      const [part] = doc.components
      const [incident] = doc.incidents
      const other = { id: draft.id + '-secondary', name: 'Secondary', status: 'under_maintenance' }
      doc.components.push(other)
      incident.updated_at = now
      incident.status = 'monitoring'
      incident.incident_updates = [
        { id: 'first', status: 'investigating', created_at: start },
        { id: 'second', status: 'identified', created_at: '2026-06-01T11:30:00Z' },
      ]
      const work = {
        id: 'work',
        impact: 'maintenance',
        components: [other],
        created_at: start,
        updated_at: now,
        scheduled_for: '2026-06-01T12:00:00Z',
        scheduled_until: '2026-06-01T13:00:00Z',
      }
      doc.scheduled_maintenances = [work]
      const phases = {
        scheduled: 'planned',
        postponed: 'postponed',
        in_progress: 'active',
        verifying: 'active',
        completed: 'completed',
        cancelled: 'cancelled',
      }
      for (const [state, phase] of Object.entries(phases)) {
        work.status = state
        const { result } = read(JSON.stringify(doc))
        assert.deepEqual(
          result.incidents.map((i) => i.phase),
          ['open', 'identified', 'monitoring', phase],
        )
        assert.deepEqual(result.incidents[0].scope, [{ kind: 'component', key: part.id }])
        const maintenance = result.incidents.at(-1)
        assert.deepEqual(maintenance.scope, [{ kind: 'component', key: other.id }])
        assert.equal(maintenance.schedule.end, '2026-06-01T13:00:00.000Z')
        assert.equal(result.observations[1].maintenance, true)
        assert.equal(result.observations[1].impact, 'unknown')
      }
      work.components = [{ id: 'missing' }]
      assert.equal(read(JSON.stringify(doc)).error, 'invalid-payload')
      doc.scheduled_maintenances = []
      part.status = 'new_vendor_state'
      assert.equal(read(JSON.stringify(doc)).error, 'invalid-payload')
      assert.equal(read(fixture(source, draft.id, true)).result.observations[0].impact, 'operational')
    }
    assert.equal(initial.result.incidents[0].phase, 'open')
    if (source.capabilities.includes('components'))
      assert.equal(initial.result.incidents[0].scope[0].key, draft.id + '-api')
    if (source.capabilities.includes('regions'))
      assert.equal(initial.result.incidents[0].scope[1].key, draft.id + '-west')
    const next = read(fixture(source, draft.id, true))
    if (source.coverage === 'events' && source.adapter !== 'gcp') assert.deepEqual(next.result.incidents, [])
    else assert.equal(next.result.incidents[0].phase, 'resolved')
  })
