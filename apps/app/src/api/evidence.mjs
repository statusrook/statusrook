import { transaction } from '@statusrook/db'
import { monitors } from './catalog.mjs'

const rank = ['unknown', 'operational', 'degraded', 'partial', 'major']

export function matches(selection, fact) {
  if (fact.mode === 'global') return true
  if (fact.mode === 'unspecified') return selection.includeUnspecified
  return (
    (!selection.components.length || selection.components.includes(fact.component_id)) &&
    (!selection.regions.length || selection.regions.includes(fact.region_id))
  )
}

export function summarize(selection, sources, facts) {
  const ids = new Set(sources.filter((s) => s.freshness === 'fresh').map((s) => s.id))
  const scoped = facts.filter((f) => matches(selection, f) && ids.has(f.source_id))
  const staleIds = new Set(sources.filter((s) => s.freshness === 'stale').map((s) => s.id))
  const last = facts
    .filter((f) => matches(selection, f) && staleIds.has(f.source_id))
    .reduce((acc, f) => Math.max(acc, rank.indexOf(f.impact)), 0)
  const known = scoped.filter((f) => f.impact !== 'unknown')
  const covered = new Set(known.map((f) => f.source_id))
  const partial =
    covered.size < sources.length ||
    scoped.length !== known.length ||
    selection.components.some((id) => !known.some((f) => f.mode === 'global' || f.component_id === id)) ||
    selection.regions.some((id) => !known.some((f) => f.mode === 'global' || f.region_id === id))
  const worst = known.reduce((acc, f) => Math.max(acc, rank.indexOf(f.impact)), 0)
  const freshness = sources.length
    ? ['unavailable', 'stale', 'pending', 'fresh'].find((value) => sources.some((s) => s.freshness === value))
    : 'unavailable'
  const earliest = (field) =>
    sources.length && sources.every((s) => s[field]) ? new Date(Math.min(...sources.map((s) => +s[field]))) : null
  return {
    monitorId: selection.id,
    name: selection.name,
    nextAt: sources.map(s => s.nextAt).filter(Boolean).sort((a,b)=>a-b)[0] ?? null,
    providerId: selection.providerId,
    lastReportedImpact: last ? rank[last] : null,
    impact: partial && worst === 1 ? 'unknown' : rank[worst],
    freshness,
    lastValidAt: earliest('lastValidAt'),
    validUntil: earliest('validUntil'),
    activeMaintenance: scoped.some((f) => f.maintenance),
    coverage: !known.length ? 'unknown' : partial ? 'partial' : 'complete',
    scope: selection.components.length || selection.regions.length ? 'specific' : 'all',
  }
}

// Half-open sweep. A monitored interval is counted once regardless of overlap.
// The caller supplies all required source IDs and the period's frozen selection.
export function timeline(from, to, periods, segments, sourceIds) {
  const totals = { monitored: 0, known: 0, impacted: 0, maintenance: 0 }
  for (const period of periods) {
    const start = Math.max(+from, +period.start_at)
    const end = Math.min(+to, +(period.end_at ?? to))
    if (start >= end) continue
    const edges = [
      [start, 0],
      [end, 0],
    ]
    for (const row of segments) {
      if (!sourceIds.includes(row.source_id) || !matches(period.frozen_selection, row)) continue
      const left = Math.max(start, +row.start_at)
      const right = Math.min(end, +row.valid_through, +(row.end_at ?? to))
      if (left < right) edges.push([left, 1, row], [right, -1, row])
    }
    const active = new Set()
    const sources = sourceIds.map((id) => ({ id, freshness: 'fresh' }))
    let last = start
    for (const [at, op, row] of edges.sort((a, b) => a[0] - b[0])) {
      if (at > last) {
        const state = summarize(period.frozen_selection, sources, [...active])
        const elapsed = at - last
        totals.monitored += elapsed
        if (state.impact !== 'unknown') totals.known += elapsed
        if (rank.indexOf(state.impact) >= 2) totals.impacted += elapsed
        if (state.activeMaintenance) totals.maintenance += elapsed
      }
      if (op === 1) active.add(row)
      if (op === -1) active.delete(row)
      last = at
    }
  }
  return {
    ...totals,
    unknown: totals.monitored - totals.known,
    coverage: totals.monitored ? totals.known / totals.monitored : null,
  }
}

export const sourcesSql = `SELECT s.id,s.provider_id AS "providerId",s.source_key AS "sourceKey",
 p.last_valid AS "lastValidAt",p.valid_until AS "validUntil",p.error_code AS "errorCode",
 CASE WHEN p.source_id IS NOT NULL AND NOT p.quarantined THEN greatest(p.due_at,p.retry_after,o.blocked_until,o.next_allowed,p.lease_until) END AS "nextAt",
 CASE WHEN p.quarantined OR p.suspended OR (p.last_valid IS NULL AND p.errors>0)
        OR (p.last_valid IS NOT NULL AND p.baseline_hash IS DISTINCT FROM s.mapping_hash) THEN 'unavailable'
      WHEN p.last_valid IS NULL THEN 'pending' WHEN p.valid_until<=now() THEN 'stale' ELSE 'fresh' END AS freshness
 FROM catalog.source s LEFT JOIN ingest.poll p ON p.source_id=s.id LEFT JOIN ingest.origin o ON o.origin=s.origin
 WHERE s.retired_at IS NULL AND EXISTS(SELECT FROM watch.monitor m WHERE m.enabled AND m.provider_id=s.provider_id)
 ORDER BY s.provider_id,s.source_key`

export async function monitorTimeline(db, monitorId, from, to) {
  const { rows: periods } = await db.query(
    `SELECT start_at,end_at,frozen_selection FROM watch.period
   WHERE monitor_id=$1 AND start_at<$3 AND (end_at IS NULL OR end_at>$2) ORDER BY start_at`,
    [monitorId, from, to],
  )
  const { rows: sources } = await db.query(
    `SELECT s.id FROM catalog.source s JOIN watch.monitor m USING(provider_id)
   WHERE m.id=$1 AND (s.retired_at IS NULL OR s.retired_at>$2)`,
    [monitorId, from],
  )
  const ids = sources.map((s) => s.id)
  const { rows: segments } = await db.query(
    `SELECT f.source_id,f.start_at,f.end_at,f.valid_through,f.impact,f.maintenance,
    s.mode,s.component_id,s.region_id FROM facts.segment f JOIN catalog.scope s ON s.id=f.scope_id
    WHERE f.source_id=ANY($1) AND f.start_at<$3 AND least(f.valid_through,f.end_at)>$2`,
    [ids, from, to],
  )
  return timeline(from, to, periods, segments, ids)
}

export function overview(pool) {
  return transaction(pool, async (db) => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const {
      rows: [{ sequence }],
    } = await db.query('SELECT last_event::text AS sequence FROM facts.counter')
    const selected = (await monitors(db)).filter((m) => m.enabled)
    const { rows: sources } = await db.query(sourcesSql)
    const { rows: facts } =
      await db.query(`SELECT f.provider_id,f.source_id,f.impact,f.maintenance,s.mode,s.component_id,s.region_id
     FROM facts.state f JOIN catalog.scope s ON s.id=f.scope_id
     LEFT JOIN catalog.dimension c ON c.id=s.component_id LEFT JOIN catalog.dimension r ON r.id=s.region_id
     WHERE c.retired_at IS NULL AND r.retired_at IS NULL AND EXISTS
       (SELECT FROM watch.monitor m WHERE m.enabled AND m.provider_id=f.provider_id)`)
    return {
      asOfSeq: sequence,
      items: selected.map((m) =>
        summarize(
          m,
          sources.filter((s) => s.providerId === m.providerId),
          facts.filter((f) => f.provider_id === m.providerId),
        ),
      ),
    }
  })
}

export function health(pool) {
  return transaction(pool, async (db) => {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    const {
      rows: [summary],
    } = await db.query(`SELECT (SELECT last_event::text FROM facts.counter) AS "asOfSeq",
    coalesce(h.build,'unknown') build,h.seen_at AS "lastHeartbeat",
    coalesce(h.seen_at>now()-interval '60 seconds',false) AS "collectorRunning",
    greatest(0,floor(extract(epoch FROM now()- (SELECT min(created_at) FROM app.delivery WHERE state IN ('pending','leased')))))::int AS "queueAgeSeconds"
    FROM (SELECT 1) seed LEFT JOIN ingest.heartbeat h ON h.worker='collector'`)
    const { rows: sources } = await db.query(
      'SELECT *, "nextAt"<=now() AS overdue FROM (' + sourcesSql + ') source',
    )
    return {
      ...summary,
      overdue: sources.filter((s) => s.overdue).length,
      sources: sources.map(({ id, overdue, ...s }) => s),
    }
  })
}

export function watchHealth(pool) {
  let running = false
  let nextCleanup = 0
  async function sweep() {
    if (running) return
    running = true
    try {
      await pool.query('SELECT app.sweep_health()')
      if (Date.now() >= nextCleanup) {
        nextCleanup = Date.now() + 60000
        try {
          await pool.query('SELECT app.prune_expired()')
        } catch {
          console.error('Retention cleanup unavailable')
        }
      }
    } catch {
      console.error('Health evaluation unavailable')
    } finally {
      running = false
    }
  }
  const timer = setInterval(sweep, 15000)
  timer.unref()
  return () => clearInterval(timer)
}
