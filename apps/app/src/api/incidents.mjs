import { page } from './catalog.mjs'
import { sourcesSql } from './evidence.mjs'
import { invalid, Problem } from './problem.mjs'

const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i
const filters = ['providerId', 'monitorId', 'componentId', 'regionId', 'from', 'to', 'kind', 'phase', 'impact']
const phase = `CASE phase WHEN 'open' THEN 'investigating' WHEN 'planned' THEN 'scheduled'
  WHEN 'active' THEN 'in_progress' ELSE phase END`

// Use the same scope for both filter dimensions. Independent upstream keys
// must never be combined into a product/region pair that was not reported.
const visible = `EXISTS (
 SELECT FROM watch.monitor m JOIN facts.incident_scope x ON x.provider_id=m.provider_id
 JOIN catalog.scope s ON s.id=x.scope_id
 WHERE m.enabled AND x.incident_id=i.id AND ($3::uuid IS NULL OR m.id=$3)
 AND ($4::uuid IS NULL OR s.component_id=$4) AND ($5::uuid IS NULL OR s.region_id=$5)
 AND (s.mode='global' OR (s.mode='unspecified' AND m.include_unspecified)
 OR (s.mode='specific' AND NOT EXISTS (
   SELECT FROM watch.selection w JOIN catalog.dimension d ON d.id=w.dimension_id
   WHERE w.monitor_id=m.id GROUP BY d.kind
   HAVING NOT coalesce(bool_or(d.id=CASE d.kind WHEN 'component' THEN s.component_id ELSE s.region_id END),false)
 ))))`

async function list(db, id, f = {}, limit = 1, offset = 0) {
  for (const value of [id, f.monitorId, f.componentId, f.regionId])
    if (value != null && !uuid.test(value)) throw invalid()
  for (const value of [f.from, f.to])
    if (value !== undefined && (!/T.*(Z|[+-]\d\d:\d\d)$/.test(value) || !Number.isFinite(Date.parse(value))))
      throw invalid()
  if (Date.parse(f.from) >= Date.parse(f.to)) throw invalid()
  const { rows } = await db.query(
    `SELECT i.id,i.provider_id AS "providerId",kind,title,impact,${phase} AS phase,
    p.homepage AS "sourceUrl",src."sourceKey",src.freshness,first_seen AS "firstSeen",last_seen AS "lastSeen",
    source_start AS "sourceStart",source_end AS "sourceEnd",scheduled_start AS "scheduledStart",scheduled_end AS "scheduledEnd",
    (SELECT jsonb_agg(jsonb_build_object('mode',s.mode,'componentId',s.component_id,'regionId',s.region_id,
       'component',c.label,'region',r.label) ORDER BY s.id)
     FROM facts.incident_scope x JOIN catalog.scope s ON s.id=x.scope_id
     LEFT JOIN catalog.dimension c ON c.id=s.component_id LEFT JOIN catalog.dimension r ON r.id=s.region_id
     WHERE x.incident_id=i.id) scopes
    FROM facts.incident i JOIN catalog.provider p ON p.id=i.provider_id JOIN (${sourcesSql}) src ON src.id=i.source_id
    WHERE ($1::uuid IS NULL OR i.id=$1) AND ($2::text IS NULL OR i.provider_id=$2)
      AND ${visible}
      AND ($6::timestamptz IS NULL OR coalesce(source_end,scheduled_end,'infinity')>$6)
      AND ($7::timestamptz IS NULL OR coalesce(scheduled_start,source_start,first_seen)<$7)
      AND ($8::text IS NULL OR kind=$8) AND ($9::text IS NULL OR ${phase}=$9)
      AND ($10::text IS NULL OR impact::text=$10)
    ORDER BY first_seen DESC,i.id LIMIT $11 OFFSET $12`,
    [id, ...filters.map((key) => f[key]), limit, offset],
  )
  if (id && !rows.length) throw new Problem(404, 'Incident unavailable')
  return rows
}

export function incidentRoutes(server, pool, guarded, config) {
  server.get(
    '/api/v1/incidents',
    guarded('read', (req, _, actor) =>
      page(req, actor, config.secret, (...args) => list(pool, null, ...args), filters),
    ),
  )
  server.get(
    '/api/v1/incidents/:id',
    guarded('read', async (req) => (await list(pool, req.params.id))[0]),
  )
  server.get(
    '/api/v1/incidents/:id/revisions',
    guarded('read', async (req, _, actor) => {
      await list(pool, req.params.id)
      return page(
        req,
        actor,
        config.secret,
        async (_, limit, offset) =>
          (
            await pool.query(
              `SELECT id,${phase} AS phase,impact,observed_at AS "observedAt",reported_at AS "reportedAt",text,
        schedule_snapshot AS schedule,scope_snapshot AS dimensions,
        coalesce(reported_at < max(reported_at) OVER (ORDER BY observed_at GROUPS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING),false) AS late
       FROM facts.revision WHERE incident_id=$1
       ORDER BY coalesce(reported_at,observed_at),observed_at,id LIMIT $2 OFFSET $3`,
              [req.params.id, limit, offset],
            )
          ).rows,
      )
    }),
  )
}
