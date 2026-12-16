import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import { build, definition } from '../src/catalog/build.mjs'
import { evaluate } from '../src/poll/result.mjs'
import { summary } from '../src/adapters/statuspage.mjs'
import { feed } from '../src/adapters/xml.mjs'
import { googleCloud, instatusSummary } from '../src/adapters/cloud.mjs'

const script = fileURLToPath(new URL('../../../tests/providers/pilots.py', import.meta.url))
const leads = JSON.parse(execFileSync('python3', [script], { encoding: 'utf8' }))
const shipped = (await build()).providers
const parsers = { statuspage: summary, atom: feed('atom'), gcp: googleCloud, instatus: instatusSummary }
const now = new Date('2026-06-01T12:00:00Z')
const start = '2026-06-01T11:00:00Z'

function fixture(source, key, resolved) {
  const part = { id: key + '-api', name: 'Sample API', status: resolved ? 'operational' : 'major_outage' }
  const id = key + '-event'
  if (source.adapter === 'atom')
    return (
      '<feed xmlns="http://www.w3.org/2005/Atom">' +
      (resolved ? '' : '<entry><id>' + id + '</id><updated>' + start + '</updated><title>Sample</title></entry>') +
      '</feed>'
    )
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
        { id, started: start, updatedAt: resolved ? now : start, status: resolved ? 'RESOLVED' : 'INVESTIGATING' },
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

for (const { batch, draft } of leads)
  test(batch + ' offline conformance for ' + draft.id, () => {
    const {
      sources: [source],
    } = definition(Buffer.from(JSON.stringify(draft)), draft.category + '/' + draft.id + '.yaml')
    const headers = { 'content-type': source.adapter === 'atom' ? 'application/atom+xml' : 'application/json' }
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
    assert.equal(initial.result.incidents[0].phase, 'open')
    if (source.capabilities.includes('components'))
      assert.equal(initial.result.incidents[0].scope[0].key, draft.id + '-api')
    if (source.capabilities.includes('regions'))
      assert.equal(initial.result.incidents[0].scope[1].key, draft.id + '-west')
    const next = read(fixture(source, draft.id, true))
    if (source.adapter === 'atom') assert.deepEqual(next.result.incidents, [])
    else assert.equal(next.result.incidents[0].phase, 'resolved')
    assert.equal(read(sample.slice(0, -1)).error, 'invalid-payload')
  })
