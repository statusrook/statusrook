import test from 'node:test'
import assert from 'node:assert/strict'
import { observed, reportWindow } from '../../apps/app/src/api/reports.mjs'
import { reportCsv } from '../../apps/app/src/web/report-csv.js'

const minute = 60000
const window = { from: 0, to: 60 * minute }
const selection = { components: [], regions: [], includeUnspecified: true }
const period = (start, end) => ({ start_at: start * minute, end_at: end * minute, frozen_selection: selection })
const scope = { mode: 'specific', component_id: 'api', region_id: 'west' }
const fact = (start, end, impact, maintenance = false) => ({ ...scope, source_id: 'one', impact, maintenance,
  start_at: start * minute, valid_through: end * minute })
const incident = (id, start, end) => ({ ...scope, id, kind: 'incident', first_seen: start * minute, last_seen: end * minute, closed: true })
test('observed history clips to monitored time, unions impact, excludes expired evidence and counts distinct events', () => {
  const segments = [fact(0,50,'operational'), fact(5,20,'partial'), fact(15,25,'major'), fact(12,17,'unknown',true)]
  const records = [incident('a',-5,5),incident('b',10,20),incident('b',10,20),incident('excluded',60,61),
    {...incident('work',12,17),kind:'maintenance'}]
  const run = (periods, filters) => observed(window, periods, ['one'], segments, records, filters)
  assert.deepEqual(run([period(-1,65)], {componentId:'api'}), { monitoredSeconds:3600, knownSeconds:3000,
    unknownSeconds:600, impactSeconds:1200, maintenanceSeconds:300, coveragePercent:83.3,
    incidents:2, newIncidents:1, maintenanceEvents:1 })
  const split = run([period(10,15),period(20,60)])
  assert.equal(split.impactSeconds,600)
  assert.equal(split.monitoredSeconds,2700)
  assert.equal(run([period(0,60)], {regionId:'east'}).unknownSeconds,3600)
  assert.equal(run([{...period(0,60),frozen_selection:{...selection,regions:['west']}}], {regionId:'east'}),null)
})

test('UTC bounds, exclusive presets and formula-safe CSV', () => {
  for (const [preset,days] of [['24h',1],['7d',7],['30d',30],['90d',90]]) {
    const {from,to} = reportWindow({preset})
    assert.equal(to-from, days*86400000)
  }
  const from = '2024-01-01T00:00:00Z', to = '2025-01-01T00:00:00Z'
  assert.equal(+reportWindow({from,to}).from, Date.parse(from))
  for (const bad of [{from,to:'2025-01-02T00:00:00Z'}, {from,to:from}, {from,to,preset:'7d'},
    {from:'2024-02-30T00:00:00Z',to}, {preset:'1y'}, {preset:'7d',monitorId:'invalid'}]) assert.throws(() => reportWindow(bad))
  for (const name of ['=SUM(1,2)','+1','-1',' @evil','\tformula','\rformula','\u200b=1','＝1']) {
    const csv = [...reportCsv({from,to,rows:[{name}]})].join('')
    assert.ok(csv.includes('"' + "'" + name + '"'))
  }
  assert.ok([...reportCsv({from,to,rows:[{name:'one,"two"'}]})].join('').includes('"one,""two"""'))
})
