// Persist only transitions. Expiry bounds each open segment even during collector downtime.
export async function recordCoverage(db, job, result, now, until) {
  const args = [job.id, job.provider_id, now, until]
  if (!result.unchanged) {
    const { observations = [], impact } = result.result
    if (impact)
      await db.query("INSERT INTO catalog.scope(provider_id,mode) VALUES($1,'global') ON CONFLICT DO NOTHING", [
        job.provider_id,
      ])
    if (observations.length)
      await db.query(
        `INSERT INTO catalog.scope(provider_id,component_id,mode)
      SELECT provider_id,id,'specific' FROM catalog.dimension
      WHERE provider_id=$1 AND kind='component' AND retired_at IS NULL AND upstream_key=ANY($2)
      ON CONFLICT DO NOTHING`,
        [job.provider_id, observations.map((o) => o.key)],
      )
    // Silence on an events-only feed is never evidence of recovery.
    await db.query(
      `WITH incoming AS (
      SELECT s.id, o.impact::facts.impact, o.maintenance, false AS uncertain
      FROM jsonb_to_recordset($4) o(key text, impact text,maintenance boolean)
      JOIN catalog.dimension d ON d.provider_id=$2 AND d.kind='component' AND d.upstream_key=o.key
      JOIN catalog.scope s ON s.component_id=d.id AND s.region_id IS NULL
      UNION ALL SELECT id,$5::facts.impact,false,false FROM catalog.scope
        WHERE provider_id=$2 AND mode='global' AND $5 IS NOT NULL
      UNION ALL SELECT x.scope_id,CASE WHEN i.kind='incident' THEN i.impact ELSE 'unknown' END,
        i.kind='maintenance' AND i.phase='active', i.kind='incident' AND i.impact='unknown'
      FROM facts.incident i JOIN facts.incident_scope x ON x.incident_id=i.id
      WHERE i.source_id=$1 AND i.phase IN ('open','identified','monitoring','active')
      UNION ALL SELECT scope_id,'unknown',false,false FROM facts.state WHERE source_id=$1
    )
    INSERT INTO facts.state AS prior(source_id,provider_id,scope_id,observed_at,since_at,impact,maintenance)
      SELECT $1,$2,id,$3,$3,
        CASE WHEN max(impact)='operational' AND bool_or(uncertain) THEN 'unknown' ELSE max(impact) END,
        bool_or(maintenance) FROM incoming GROUP BY id
    ON CONFLICT(source_id,scope_id) DO UPDATE SET observed_at=$3,impact=excluded.impact,
      maintenance=excluded.maintenance,since_at=CASE WHEN prior.impact<>excluded.impact
        OR prior.maintenance<>excluded.maintenance OR $6::timestamptz<$3 THEN $3 ELSE prior.since_at END`,
      [...args.slice(0, 3), JSON.stringify(observations), impact ?? null, job.valid_until],
    )
  } else {
    await db.query(
      `UPDATE facts.state SET observed_at=$2,since_at=CASE WHEN $3::timestamptz<$2 THEN $2 ELSE since_at END
      WHERE source_id=$1`,
      [job.id, now, job.valid_until],
    )
  }
  await db.query(
    `WITH closed AS (
    UPDATE facts.segment s SET end_at=least($2,s.valid_through)
    FROM facts.state f WHERE f.source_id=$1 AND s.source_id=$1 AND s.scope_id=f.scope_id AND s.end_at IS NULL
      AND (s.valid_through<$2 OR s.impact<>f.impact OR s.maintenance<>f.maintenance)
    RETURNING s.scope_id,s.provider_id,s.valid_through
  )
  INSERT INTO facts.segment(source_id,provider_id,scope_id,start_at,end_at,impact,evidence_kind,valid_through)
    SELECT $1,provider_id,scope_id,valid_through,$2,'unknown','gap',$2 FROM closed WHERE valid_through<$2`,
    [job.id, now],
  )
  await db.query('UPDATE facts.segment SET valid_through=$2 WHERE source_id=$1 AND end_at IS NULL', [
    job.id,
    until,
  ])
  await db.query(
    `INSERT INTO facts.segment(source_id,provider_id,scope_id,start_at,impact,evidence_kind,valid_through,maintenance)
    SELECT $1,$2,f.scope_id,$3,f.impact,CASE WHEN f.impact='unknown' THEN 'gap' ELSE $5 END,$4,f.maintenance
    FROM facts.state f WHERE f.source_id=$1 AND NOT EXISTS
      (SELECT FROM facts.segment s WHERE s.source_id=$1 AND s.scope_id=f.scope_id AND s.end_at IS NULL)`,
    [...args, job.source.coverage === 'events' ? 'event' : 'snapshot'],
  )
}
