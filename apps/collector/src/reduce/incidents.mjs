import { digest } from '../adapters/common.mjs'

const severity = ['unknown', 'operational', 'degraded', 'partial', 'major']
function transition(item, previous) {
  if (item.kind === 'maintenance') return 'maintenance'
  if (item.phase === 'resolved') return 'resolved'
  if (!previous || previous.phase === 'resolved') return 'opened'
  if (severity.indexOf(item.impact) > severity.indexOf(previous.impact)) return 'escalated'
  return 'changed'
}

// Each reported dimension is independent. Never invent product/region pairs.
async function replaceScopes(db, provider, incident, scope) {
  await db.query('DELETE FROM facts.incident_scope WHERE incident_id=$1', [incident])
  if (!scope.length) {
    await db.query("INSERT INTO catalog.scope(provider_id,mode) VALUES($1,'unspecified') ON CONFLICT DO NOTHING", [
      provider,
    ])
    await db.query(
      `INSERT INTO facts.incident_scope(incident_id,scope_id,provider_id)
      SELECT $1,id,provider_id FROM catalog.scope WHERE provider_id=$2 AND mode='unspecified'`,
      [incident, provider],
    )
    return
  }
  const keys = JSON.stringify(scope)
  // Event feeds provide partial inventories. They cannot retire unrelated dimensions.
  await db.query(
    `INSERT INTO catalog.dimension(provider_id,kind,upstream_key,label)
    SELECT $1,kind,key,key FROM jsonb_to_recordset($2) AS d(kind text,key text) ON CONFLICT DO NOTHING`,
    [provider, keys],
  )
  const {
    rows: [dimensions],
  } = await db.query(
    `SELECT array_agg(d.id) AS ids FROM catalog.dimension d
    JOIN jsonb_to_recordset($2) AS s(kind text,key text) ON d.kind=s.kind AND d.upstream_key=s.key
    WHERE d.provider_id=$1`,
    [provider, keys],
  )
  await db.query(
    `INSERT INTO catalog.scope(provider_id,mode,component_id,region_id)
    SELECT provider_id,'specific',CASE WHEN kind='component' THEN id END,CASE WHEN kind='region' THEN id END
    FROM catalog.dimension WHERE id=ANY($1) ON CONFLICT DO NOTHING`,
    [dimensions.ids],
  )
  await db.query(
    `INSERT INTO facts.incident_scope(incident_id,scope_id,provider_id)
    SELECT $1,id,provider_id FROM catalog.scope WHERE provider_id=$2 AND
    ((component_id=ANY($3) AND region_id IS NULL) OR (region_id=ANY($3) AND component_id IS NULL))`,
    [incident, provider, dimensions.ids],
  )
}

// Called inside finish() after checking the lease. No missing item implies recovery.
export async function reduce(db, job, items, now) {
  const warnings = []
  // Store report time separately so a timestamp-only refresh does not alert.
  const ordered = items
    .map(({ reportedAt, ...facts }) => ({
      item: { reportedAt, ...facts },
      hash: digest(facts),
    }))
    .sort((a, b) => a.item.reportedAt.localeCompare(b.item.reportedAt) || a.hash.localeCompare(b.hash))
  for (const { item, hash } of ordered) {
    const key = [job.source.key, item.kind, item.key].join('/')
    const {
      rows: [previous],
    } = await db.query(
      `SELECT i.id,i.phase,i.impact,
      r.reported_at AS latest, encode(r.content_hash,'hex') AS last_hash
      FROM facts.incident i LEFT JOIN LATERAL (
        SELECT reported_at, content_hash FROM facts.revision WHERE incident_id=i.id
        ORDER BY reported_at DESC NULLS LAST,observed_at,content_hash LIMIT 1
      ) r ON true WHERE provider_id=$1 AND external_key=$2 FOR UPDATE OF i`,
      [job.provider_id, key],
    )
    const fields = [item.phase, item.impact, item.from, item.to, item.schedule?.start, item.schedule?.end, now]
    let id = previous?.id
    if (!previous) {
      const {
        rows: [created],
      } = await db.query(
        `INSERT INTO facts.incident(phase,impact,source_start,source_end,
        scheduled_start,scheduled_end,first_seen,last_seen,provider_id,source_id,external_key,kind,title)
        VALUES($1,$2,$3,$4,$5,$6,$7,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [
          ...fields,
          job.provider_id,
          job.id,
          key,
          item.kind,
          item.kind === 'incident' ? 'Service incident' : 'Scheduled maintenance',
        ],
      )
      id = created.id
    }
    const {
      rows: [revision],
    } = await db.query(
      `INSERT INTO facts.revision(incident_id,upstream_revision,content_hash,
      reported_at,observed_at,phase,impact,scope_snapshot,schedule_snapshot)
      VALUES($1,$2,decode($3,'hex'),$4,$5,$6,$7,$8,$9) ON CONFLICT DO NOTHING RETURNING id`,
      [
        id,
        item.reportedAt,
        hash,
        item.reportedAt,
        now,
        item.phase,
        item.impact,
        JSON.stringify(item.scope),
        item.schedule,
      ],
    )
    if (!revision) continue
    if (previous?.latest && Date.parse(item.reportedAt) <= +previous.latest) {
      if (Date.parse(item.reportedAt) === +previous.latest) warnings.push({ code: 'conflicting-revision', id })
      continue
    }
    if (previous) {
      await db.query(
        `UPDATE facts.incident SET phase=$1,impact=$2,source_start=$3,source_end=$4,
        scheduled_start=$5,scheduled_end=$6,last_seen=$7,revision=revision+1 WHERE id=$8`,
        [...fields, id],
      )
    }
    if (previous?.last_hash === hash) continue
    await replaceScopes(db, job.provider_id, id, item.scope)
    if (!job.last_valid) continue
    const type = transition(item, previous)
    const eventKey = digest([job.provider_id, key, item.reportedAt, hash, type])
    await db.query('SELECT facts.append_event($1,$2,$3,$4,$5,$6,$7)', [
      eventKey,
      job.id,
      id,
      revision.id,
      type,
      item.reportedAt,
      { phase: item.phase, impact: item.impact, priorImpact: previous?.impact, priorPhase: previous?.phase },
    ])
  }
  return warnings
}
