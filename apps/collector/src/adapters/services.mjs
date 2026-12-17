import { check, id, instant, json, lookup, record } from './common.mjs'

function list(value, limit = 2000) {
  check(Array.isArray(value) && value.length <= limit)
  return value
}
function unique(items, key) {
  check(new Set(items.map(key)).size === items.length)
}

export function postmark(body, headers) {
  const { page } = json(body, headers)
  const state = lookup({ operational: 'operational', degraded: 'unknown', 'under-maintenance': 'unknown' }, page.state)
  return { coverage: 'snapshot', count: 1, impact: state }
}

export function heroku(body, headers) {
  const data = json(body, headers)
  const systems = list(data.status)
  check(systems.length > 0)
  list(data.incidents)
  list(data.scheduled)
  unique(systems, (s) => s.system)
  const component = systems.map((s) => ({ key: id(s.system), label: s.system }))
  const observations = systems.map((s) => ({ key: id(s.system), maintenance: false,
    impact: lookup({ green: 'operational', yellow: 'degraded', red: 'major' }, s.status) }))
  return { coverage: 'snapshot', count: systems.length, dimensions: { component }, observations }
}

// This endpoint cannot supply resolutions. Never turn an empty result into recovery.
export function zendesk(body, headers) {
  const data = json(body, headers)
  list(data.data)
  list(data.included)
  unique(data.data, (i) => i.id)
  unique(data.included, (i) => i.type + ':' + i.id)
  const updates = new Map(data.included.filter((i) => i.type === 'incident_update').map((i) => [id(i.id), i]))
  const incidents = data.data.map((i) => {
    check(i.type === 'incident')
    const a = i.attributes
    const related = list(i.relationships.incident_updates.data)
    const times = related.map((r) => {
      check(r.type === 'incident_update' && updates.has(r.id))
      return instant(updates.get(r.id).attributes.created_at)
    })
    const reported = [instant(a.started_at), ...times].sort().at(-1)
    check(a.resolved_at === null)
    return record({ key: i.id, start: a.started_at, reported,
      phase: lookup({ investigating: 'open', identified: 'identified', monitoring: 'monitoring' }, a.status),
      impact: lookup({ none: 'unknown', minor: 'degraded', major: 'partial', critical: 'major' }, a.impact) })
  })
  return { coverage: 'events', count: incidents.length, incidents }
}

// Bound the nested input independently. Publish one coarse observation per region.
export function oracleCloud(body, headers) {
  const { realm, regionHealthReports } = json(body, headers)
  check(typeof realm === 'string' && realm.length > 0 && realm.length <= 100)
  const regions = list(regionHealthReports)
  check(regions.length > 0)
  unique(regions, (r) => r.regionId)
  const component = [], observations = []
  let total = 0
  for (const region of regions) {
    const key = id(region.regionId)
    check(typeof region.regionName === 'string' && region.regionName.length > 0 && region.regionName.length <= 200)
    const services = list(region.serviceHealthReports)
    check(services.length > 0 && (total += services.length) <= 10000)
    unique(services, (s) => s.serviceId)
    let operational = true
    for (const service of services) {
      id(service.serviceId)
      check(typeof service.serviceStatus === 'string' && service.serviceStatus.length > 0)
      list(service.incidents)
      if (service.serviceStatus !== 'NormalPerformance') operational = false
    }
    component.push({ key, label: region.regionName })
    observations.push({ key, maintenance: false, impact: operational ? 'operational' : 'unknown' })
  }
  return { coverage: 'snapshot', count: regions.length, dimensions: { component }, observations }
}
