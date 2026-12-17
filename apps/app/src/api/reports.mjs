import { Readable } from 'node:stream'
import { transaction } from '@statusrook/db'
import { matches, timeline } from './evidence.mjs'
import { invalid, Problem } from './problem.mjs'
import { reportCsv } from '../web/report-csv.js'

const day = 86400000
const presets = new Map([['24h',1],['7d',7],['30d',30],['90d',90]])
const allowed = ['preset','from','to','providerId','monitorId','componentId','regionId']
function utc(value) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(value) || !Number.isFinite(Date.parse(value))) throw invalid()
  const date = new Date(value)
  if (date.getUTCFullYear() < 1 || date.toISOString().slice(0,19) !== value.slice(0,19)) throw invalid()
  return date
}

export function reportWindow(query, now = new Date()) {
  for (const [key,value] of Object.entries(query)) {
    if (!allowed.includes(key) || typeof value !== 'string') throw invalid()
    if (key === 'providerId' && !/^[a-z][a-z0-9-]{1,62}$/.test(value)) throw invalid()
    if (key.endsWith('Id') && key !== 'providerId' && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value)) throw invalid()
  }
  if (query.preset !== undefined) {
    if (!presets.has(query.preset) || query.from !== undefined || query.to !== undefined) throw invalid()
    return { from: new Date(+now - presets.get(query.preset) * day), to: now }
  }
  const from = utc(query.from), to = utc(query.to)
  if (from >= to || to > now || to - from > 366 * day) throw invalid()
  return { from, to }
}

function narrow(period, filters) {
  const selection = { components: [], regions: [], ...period.frozen_selection }
  for (const [field,id] of [['components',filters.componentId],['regions',filters.regionId]]) {
    if (!id) continue
    if (selection[field].length && !selection[field].includes(id)) return null
    selection[field] = [id]
    selection.includeUnspecified = false
  }
  return { ...period, frozen_selection: selection }
}

export function observed({from,to}, periods, sources, segments, incidents, filters = {}) {
  const selected = periods.map(p => narrow(p, filters)).filter(Boolean)
  const totals = timeline(from, to, selected, segments, sources)
  if (!totals.monitored) return null
  const active = new Set(), opened = new Set(), maintenance = new Set()
  for (const row of incidents) {
    for (const period of selected) {
      const left = Math.max(+from, +period.start_at)
      const right = Math.min(+to, +(period.end_at ?? to))
      if (left >= right || !matches(period.frozen_selection, row)) continue
      if (+row.first_seen >= right || (row.closed && +row.last_seen <= left)) continue
      if (row.kind === 'maintenance') maintenance.add(row.id)
      else {
        active.add(row.id)
        if (+row.first_seen >= left) opened.add(row.id)
      }
    }
  }
  const monitoredSeconds = Math.round(totals.monitored / 1000)
  const knownSeconds = Math.round(totals.known / 1000)
  return { monitoredSeconds, knownSeconds, unknownSeconds: monitoredSeconds - knownSeconds,
    impactSeconds: Math.round(totals.impacted / 1000), maintenanceSeconds: Math.round(totals.maintenance / 1000),
    coveragePercent: Math.round(totals.coverage * 1000) / 10,
    incidents: active.size, newIncidents: opened.size, maintenanceEvents: maintenance.size }
}

function group(rows, field) {
  return Map.groupBy(rows, row => row[field])
}

async function generate(db, filters, window, request) {
  await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
  const {from,to} = window
  const { rows: [bounds] } = await db.query('SELECT history_floor FROM facts.counter')
  if (bounds.history_floor && from < bounds.history_floor)
    throw new Problem(422, 'Report starts before retained history')
  const {rows: periods} = await db.query(`SELECT m.id,m.name,m.provider_id,p.start_at,p.end_at,p.frozen_selection
    FROM watch.monitor m JOIN watch.period p ON m.id=p.monitor_id
    WHERE p.start_at<$2 AND (p.end_at IS NULL OR p.end_at>$1)
      AND ($3::uuid IS NULL OR m.id=$3) AND ($4::text IS NULL OR m.provider_id=$4)
      AND ($5::uuid IS NULL OR EXISTS (SELECT FROM catalog.dimension WHERE provider_id=m.provider_id AND kind='component' AND id=$5))
      AND ($6::uuid IS NULL OR EXISTS (SELECT FROM catalog.dimension WHERE provider_id=m.provider_id AND kind='region' AND id=$6))
    ORDER BY m.provider_id,m.name,m.id,p.start_at LIMIT 20001`,
    [from,to,filters.monitorId,filters.providerId,filters.componentId,filters.regionId])
  const tooLarge = () => new Problem(422, 'Narrow the report window or select a monitor')
  if (periods.length > 20000) throw tooLarge()
  const rows = []
  for (const [providerId, history] of group(periods, 'provider_id')) {
    if (request.raw.aborted) throw new Problem(499, 'Client disconnected')
    const {rows: sources} = await db.query(`SELECT id FROM catalog.source WHERE provider_id=$1
      AND (retired_at IS NULL OR retired_at>$2)`, [providerId,from])
    const {rows: segments} = await db.query(`SELECT f.source_id,f.start_at,f.end_at,f.valid_through,f.impact,f.maintenance,
      s.mode,s.component_id,s.region_id FROM facts.segment f JOIN catalog.scope s ON s.id=f.scope_id
      WHERE f.provider_id=$1 AND f.start_at<$3 AND least(f.valid_through,f.end_at)>$2 LIMIT 100001`, [providerId,from,to])
    const {rows: incidents} = await db.query(`SELECT i.id,i.kind,i.first_seen,i.last_seen,
      i.phase IN ('resolved','completed','cancelled') AS closed,s.mode,s.component_id,s.region_id
      FROM facts.incident i JOIN facts.incident_scope x ON i.id=x.incident_id
      JOIN catalog.scope s ON x.scope_id=s.id WHERE i.provider_id=$1 AND i.first_seen<$3
      AND (i.phase NOT IN ('resolved','completed','cancelled') OR i.last_seen>$2) LIMIT 100001`, [providerId,from,to])
    if (segments.length + incidents.length > 100000 || history.length * (segments.length + incidents.length) > 5000000)
      throw tooLarge()
    for (const [monitorId, intervals] of group(history,'id')) {
      const stats = observed(window, intervals, sources.map(s => s.id), segments, incidents, filters)
      if (stats) rows.push({ monitorId, providerId, name: intervals[0].name, ...stats })
    }
  }
  return { from: from.toISOString(), to: to.toISOString(), provenance: 'StatusRook observed history',
    componentId: filters.componentId ?? null, regionId: filters.regionId ?? null, rows }
}

export function reportRoutes(server, pool, guarded) {
  const running = new Map()
  server.get('/api/v1/reports', guarded('read', async (req,reply,actor) => {
    const window = reportWindow(req.query)
    const count = running.get(actor.id) ?? 0
    if (count >= 2) {
      reply.header('retry-after','5')
      throw new Problem(429, 'Two reports already running')
    }
    running.set(actor.id, count + 1)
    try {
      const report = await transaction(pool, db => generate(db, req.query, window, req))
      reply.header('vary','Accept')
      if (req.headers.accept?.split(',').some(type => type.trim().split(';')[0] === 'text/csv')) {
        reply.header('content-disposition','attachment; filename="statusrook-history.csv"')
        return reply.type('text/csv; charset=utf-8').send(Readable.from(reportCsv(report)))
      }
      return report
    } finally {
      const left = running.get(actor.id) - 1
      if (left) running.set(actor.id, left)
      else running.delete(actor.id)
    }
  }))
}
