import { check, instant, json, lookup, record, scopes } from './common.mjs'

export function googleCloud(body, headers) {
  const rows = json(body, headers)
  check(Array.isArray(rows) && rows.length <= 2000)
  let count = rows.length
  const incidents = rows.flatMap((row) => {
    check(Array.isArray(row.updates) && (count += row.updates.length) <= 2000)
    const products = scopes(row.affected_products, 'component')
    check(row.begin && (count += products.length * (1 + row.updates.length)) <= 2000)
    const base = { key: row.id, start: row.begin, phase: 'open' }
    const current = record({
      ...base,
      reported: row.modified,
      end: row.end,
      phase: row.end ? 'resolved' : 'open',
      scope: [...products, ...scopes(row.currently_affected_locations, 'region')],
    })
    count += current.scope.length - products.length
    for (const update of row.updates) count += update.affected_locations?.length ?? 0
    check(count <= 2000)
    const history = row.updates
      .map((u) =>
        record({
          ...base,
          reported: u.modified ?? u.when,
          scope: [...products, ...scopes(u.affected_locations ?? [], 'region')],
        }),
      )
      .filter((u) => u.reportedAt < current.reportedAt)
    return [...history, current]
  })
  return { coverage: 'events', count, incidents }
}

const outage = new Map([
  ['MAJOROUTAGE', 'major'],
  ['PARTIALOUTAGE', 'partial'],
  ['DEGRADEDPERFORMANCE', 'degraded'],
])

export function instatusSummary(body, headers) {
  const data = json(body, headers)
  const impact = lookup({ UP: 'operational', HASISSUES: 'unknown', UNDERMAINTENANCE: 'unknown' }, data.page.status)
  // The public summary may contain only the page while operational.
  if (data.page.status === 'UP' && Object.keys(data).length === 1)
    return { coverage: 'snapshot', count: 0, incidents: [], impact }
  const { activeIncidents, activeMaintenances } = data
  check(Array.isArray(activeIncidents) && Array.isArray(activeMaintenances) && !('version' in data))
  const count = activeIncidents.length + activeMaintenances.length
  check(count <= 2000)
  const incidents = activeIncidents.map((i) =>
    record({
      key: i.id,
      start: i.started,
      reported: i.updatedAt,
      phase: lookup(
        { INVESTIGATING: 'open', IDENTIFIED: 'identified', MONITORING: 'monitoring', RESOLVED: 'resolved' },
        i.status,
      ),
      impact: outage.get(i.impact) ?? 'unknown',
    }),
  )
  for (const m of activeMaintenances) {
    const start = instant(m.start)
    check(Number.isSafeInteger(m.duration) && m.duration > 0)
    incidents.push(
      record({
        key: m.id,
        kind: 'maintenance',
        reported: m.updatedAt,
        phase: lookup({ NOTSTARTEDYET: 'planned', INPROGRESS: 'active', COMPLETED: 'completed' }, m.status),
        schedule: { start, end: new Date(Date.parse(start) + m.duration * 60000).toISOString() },
      }),
    )
  }
  return { coverage: 'snapshot', count, incidents, impact }
}
