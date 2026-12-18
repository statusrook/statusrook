import test from 'node:test'
import assert from 'node:assert/strict'
import { timeline, summarize, matches } from '../../apps/app/src/api/evidence.mjs'

const all = { components: [], regions: [], includeUnspecified: false }
const selected = { ...all, components: ['one'], regions: ['west'] }
const fact = { mode: 'specific', component_id: 'one', region_id: 'west', source_id: 'feed', impact: 'degraded' }
test('scopes, evidence age and partial coverage stay independent of maintenance', () => {
  assert.ok(matches(selected, fact))
  assert.ok(!matches(selected, { ...fact, region_id: 'east' }))
  assert.ok(matches(selected, { mode: 'global' }))
  assert.ok(!matches(all, { mode: 'unspecified' }))
  assert.ok(matches({ ...all, includeUnspecified: true }, { mode: 'unspecified' }))
  const source = { id: 'feed', freshness: 'fresh' }
  const other = { id: 'second', freshness: 'stale' }
  assert.equal(summarize(all, [source], []).impact, 'unknown')
  assert.equal(summarize(all, [source], [{ ...fact, impact: 'operational' }]).impact, 'operational')
  assert.equal(summarize(all, [source, other], [{ ...fact, impact: 'operational' }]).impact, 'unknown')
  const mixed = summarize(
    selected,
    [source, other],
    [fact, { ...fact, source_id: 'second', impact: 'major' }, { ...fact, maintenance: true, impact: 'partial' }],
  )
  assert.equal(mixed.impact, 'partial')
  assert.equal(mixed.freshness, 'stale')
  assert.equal(mixed.lastReportedImpact, 'major')
  assert.equal(mixed.coverage, 'partial')
  assert.equal(mixed.activeMaintenance, true)
})
test('one-hour reference timeline unions impacts and clips expiry, maintenance and disabled time', () => {
  const segment = (start_at, valid_through, impact, maintenance = false) => ({
    ...fact,
    start_at,
    valid_through,
    impact,
    maintenance,
  })
  const segments = [
    segment(0, 50, 'operational'),
    segment(5, 20, 'major'),
    segment(15, 25, 'partial'),
    segment(12, 17, 'degraded', true),
  ]
  const periods = [{ start_at: 0, end_at: 60, frozen_selection: all }]
  const result = timeline(-10, 65, periods, segments, ['feed'])
  assert.deepEqual(result, {
    monitored: 60,
    known: 50,
    impacted: 20,
    unknown: 10,
    maintenance: 5,
    coverage: 50 / 60,
  })
  assert.equal(timeline(20, 50, periods, segments, ['feed']).impacted, 5)
})
