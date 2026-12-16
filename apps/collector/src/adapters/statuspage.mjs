import { check, id, instant, json, lookup, record, scopes } from './common.mjs'

const phases = {
  investigating: 'open',
  identified: 'identified',
  monitoring: 'monitoring',
  resolved: 'resolved',
  postmortem: 'resolved',
}
const maintenance = {
  scheduled: 'planned',
  postponed: 'postponed',
  in_progress: 'active',
  verifying: 'active',
  completed: 'completed',
  cancelled: 'cancelled',
}
const impacts = { none: 'unknown', maintenance: 'unknown', minor: 'degraded', major: 'partial', critical: 'major' }
const components = {
  operational: 'operational',
  degraded_performance: 'degraded',
  partial_outage: 'partial',
  major_outage: 'major',
  under_maintenance: 'unknown',
}

export function summary(body, headers) {
  const data = json(body, headers)
  id(data.page.id)
  lookup(impacts, data.status.indicator)
  const lists = [data.components, data.incidents, data.scheduled_maintenances]
  check(lists.every(Array.isArray))
  let count = lists.reduce((n, list) => n + list.length, 0)
  check(count <= 2000)
  for (const list of lists) check(new Set(list.map((item) => id(item.id))).size === list.length)
  const inventory = new Set(data.components.map((c) => c.id))
  const component = data.components.map(({ id: key, name }) => {
    check(typeof name === 'string' && name.trim() && name.length <= 200 && !/[<>\p{Cc}]/u.test(name))
    return { key, label: name }
  })
  const observations = data.components.map((c) => ({
    key: c.id,
    impact: lookup(components, c.status),
    maintenance: c.status === 'under_maintenance',
  }))
  function parse(item, kind) {
    const work = kind === 'maintenance'
    const states = work ? maintenance : phases
    const scope = scopes(item.components, 'component')
    check(scope.every((s) => inventory.has(s.key)))
    const schedule = work
      ? {
          start: instant(item.scheduled_for),
          end: item.scheduled_until == null ? null : instant(item.scheduled_until),
        }
      : null
    const base = {
      key: item.id,
      kind,
      scope,
      schedule,
      start: item.created_at,
      impact: lookup(impacts, item.impact),
    }
    const updates = item.incident_updates ?? []
    check(item.created_at && Array.isArray(updates))
    count += updates.length + scope.length * (1 + updates.length)
    check(count <= 2000)
    const latest = record({
      ...base,
      phase: lookup(states, item.status),
      reported: item.updated_at,
      end: item.resolved_at,
    })
    const history = updates
      .map((u) =>
        record({
          ...base,
          phase: lookup(states, u.status),
          reported: u.updated_at ?? u.created_at,
          change: id(u.id),
        }),
      )
      .filter((u) => u.reportedAt < latest.reportedAt)
    return [...history, latest]
  }
  const incidents = [
    ...data.incidents.flatMap((i) => parse(i, 'incident')),
    ...data.scheduled_maintenances.flatMap((i) => parse(i, 'maintenance')),
  ]
  return { coverage: 'snapshot', count, dimensions: { component }, observations, incidents }
}
