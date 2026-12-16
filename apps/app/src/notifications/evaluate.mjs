import { transaction } from '@statusrook/db'
import { matches } from '../api/evidence.mjs'

const levels = ['unknown', 'operational', 'degraded', 'partial', 'major']
function transition(event) {
  const { type, phase, bounded_payload: prior } = event
  if (type === 'health-open') return prior.reason ?? (event.source_id ? 'stale' : 'unavailable')
  if (type === 'health-restored') return 'restored'
  if (type === 'maintenance')
    return phase === prior.priorPhase ? 'updated' : ({ planned: 'scheduled', active: 'started' }[phase] ?? phase)
  if (type === 'opened' && prior.priorPhase === 'resolved') return 'reopened'
  if (type === 'changed')
    return levels.indexOf(prior.priorImpact) > levels.indexOf(event.impact) ? 'deescalated' : 'updated'
  return type
}

async function evaluateOne(db, event) {
  const action = transition(event)
  const health = event.type.startsWith('health-')
  const kind = health ? 'health' : event.kind
  const severity = Math.max(levels.indexOf(event.impact), levels.indexOf(event.bounded_payload.priorImpact))
  const { rows } = await db.query(
    `SELECT r.id,r.severity_floor,m.id AS monitor,w.frozen_selection AS selection,
    c.id AS channel,c.version,
    EXISTS(SELECT FROM app.delivery d JOIN facts.event e ON e.seq=d.event_seq
      WHERE e.incident_id=$5 AND d.channel_id=c.id AND d.state IN ('accepted','leased')
      AND e.seq<$1 AND e.type<>'resolved') AS alerted
    FROM app.rule r JOIN app.rule_channel rc ON rc.rule_id=r.id JOIN app.channel c ON c.id=rc.channel_id
    JOIN app.rule_monitor rm ON rm.rule_id=r.id JOIN watch.monitor m ON m.id=rm.monitor_id
    JOIN watch.period w ON w.monitor_id=m.id AND w.start_at <= $2 AND (w.end_at IS NULL OR w.end_at>$2)
    WHERE r.enabled AND r.active_from_seq<=$1 AND r.disabled_at_seq IS NULL
      AND $3=ANY(r.kinds) AND $4=ANY(r.transitions) AND m.enabled AND c.enabled
      AND ($6::text IS NULL OR m.provider_id=$6)`,
    [event.seq, event.observed_at, kind, action, event.incident_id, event.provider_id],
  )
  const destinations = new Map()
  const matched = new Set()
  for (const row of rows) {
    if (!health) {
      if (!event.scopes?.some((scope) => matches(row.selection, scope))) continue
      if (
        kind === 'incident' &&
        severity < levels.indexOf(row.severity_floor) &&
        !(action === 'resolved' && row.alerted)
      )
        continue
    }
    const target = destinations.get(row.channel) ?? { rules: new Set(), monitors: new Set(), version: row.version }
    target.rules.add(row.id)
    matched.add(row.id)
    target.monitors.add(row.monitor)
    destinations.set(row.channel, target)
  }
  await db.query('INSERT INTO app.receipt(seq,match_count) VALUES($1,$2)', [event.seq, matched.size])
  for (const [channel, target] of destinations) {
    if (action === 'resolved' || action === 'completed' || action === 'cancelled') {
      await db.query(
        `UPDATE app.delivery d SET state='suppressed',last_code='superseded'
        FROM facts.event e WHERE d.event_seq=e.seq AND e.incident_id=$1 AND d.channel_id=$2
        AND d.state='pending' AND d.attempt_count=0 AND e.type='changed' AND d.replay_of IS NULL`,
        [event.incident_id, channel],
      )
    }
    await db.query(
      `INSERT INTO app.delivery(event_seq,channel_id,channel_version,matched_rule_ids,matched_monitor_ids,dedup_key)
      VALUES($1,$2,$3,$4,$5,$6)`,
      [
        event.seq,
        channel,
        target.version,
        [...target.rules],
        [...target.monitors],
        event.event_key + '/' + channel,
      ],
    )
  }
}

// Only one evaluator can advance the receipt ledger at a time. No network
// or queue operations occur inside the transaction.
export function evaluate(pool) {
  return transaction(pool, async (db) => {
    if (!(await db.query('SELECT pg_try_advisory_xact_lock(84040) AS acquired')).rows[0].acquired) return 0
    const { rows } = await db.query(`SELECT e.*,s.provider_id,i.kind,v.phase,v.impact,
      CASE WHEN jsonb_array_length(v.scope_snapshot)=0 THEN '[{"mode":"unspecified"}]'::jsonb
        ELSE (SELECT jsonb_agg(jsonb_build_object('mode','specific',
          'component_id',CASE WHEN d.kind='component' THEN d.id END,
          'region_id',CASE WHEN d.kind='region' THEN d.id END))
          FROM jsonb_to_recordset(v.scope_snapshot) dim(kind text,key text)
          JOIN catalog.dimension d ON d.provider_id=s.provider_id AND d.kind=dim.kind AND d.upstream_key=dim.key)
      END AS scopes
      FROM facts.event e LEFT JOIN facts.revision v ON e.revision_id=v.id
      LEFT JOIN facts.incident i ON i.id=e.incident_id LEFT JOIN catalog.source s ON s.id=e.source_id
      WHERE NOT EXISTS (SELECT FROM app.receipt a WHERE a.seq=e.seq) ORDER BY e.seq LIMIT 100`)
    for (const row of rows) await evaluateOne(db, row)
    return rows.length
  })
}
