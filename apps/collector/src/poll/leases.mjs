import { recordCoverage } from '../reduce/coverage.mjs'
import { reduce } from '../reduce/incidents.mjs'
import { transaction } from '@statusrook/db'
import { dimensions, mapping } from '../catalog/sync.mjs'
import { schedule } from './result.mjs'

const after = (now, seconds) => new Date(+now + 1000 * seconds)
const clock = async (db) => (await db.query('SELECT clock_timestamp() AS at')).rows[0].at

export function plan(catalog) {
  const sources = new Map()
  const caps = new Map()
  for (const provider of catalog.providers)
    for (const source of provider.sources) {
      const group = source.quotaGroup ?? new URL(source.endpoint).origin
      sources.set(provider.id + '/' + source.key, source)
      caps.set(group, Math.min(caps.get(group) ?? 3600, source.requestsPerHour))
    }
  return { sources, caps }
}

// Serialize the short reservation section across processes, never network I/O.
export function claim(pool, catalog, { restart = false, random = Math.random, time = clock } = {}) {
  return transaction(pool, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(84021)')
    const now = await time(db)
    await db.query(`UPDATE ingest.poll p SET suspended=true, generation=generation+1
      FROM catalog.source s WHERE s.id=p.source_id AND NOT p.suspended AND
      (s.retired_at IS NOT NULL OR NOT EXISTS
        (SELECT FROM watch.monitor m WHERE m.provider_id=s.provider_id AND m.enabled))`)
    const {
      rows: [capacity],
    } = await db.query('SELECT 8-count(*) AS slots FROM ingest.origin WHERE lease_until>$1', [now])
    if (capacity.slots <= 0) return []
    const { rows } = await db.query(`SELECT s.id,s.provider_id,s.mapping_hash,s.source_key,s.origin,
        m.requested,policy.interval_floor_s,p.*,o.next_allowed,o.blocked_until,o.lease_until AS busy
      FROM catalog.source s JOIN ingest.origin o ON o.origin=s.origin
      JOIN (SELECT provider_id,min(interval_s) requested FROM watch.monitor WHERE enabled GROUP BY provider_id)
        m USING(provider_id)
      CROSS JOIN ingest.policy policy LEFT JOIN ingest.poll p ON p.source_id=s.id
      WHERE s.retired_at IS NULL AND NOT coalesce(p.quarantined,false)
      ORDER BY p.due_at NULLS FIRST,s.id FOR UPDATE OF s,o SKIP LOCKED`)
    const jobs = []
    const used = new Set()
    for (const row of rows) {
      const source = catalog.sources.get(row.provider_id + '/' + row.source_key)
      if (!source || mapping(source) !== row.mapping_hash) continue
      const origin = row.origin
      const group = source.quotaGroup ?? origin
      const cap = catalog.caps.get(group)
      const base = Math.max(
        row.interval_floor_s,
        row.requested ?? source.intervalSeconds,
        source.minimumSeconds,
        Math.ceil(3600 / cap),
      )
      if (!row.source_id || row.suspended) {
        const due = after(now, random() * (restart ? base : 15))
        await db.query(
          `INSERT INTO ingest.poll(source_id,due_at) VALUES($1,$2)
          ON CONFLICT(source_id) DO UPDATE SET suspended=false,due_at=greatest(ingest.poll.due_at,$2)`,
          [row.id, due],
        )
        continue
      }
      if (
        jobs.length >= capacity.slots ||
        used.has(origin) ||
        row.due_at > now ||
        row.busy > now ||
        row.next_allowed > now ||
        row.blocked_until > now ||
        row.lease_until > now ||
        (row.last_attempt && after(row.last_attempt, base) > now)
      )
        continue
      const {
        rows: [quota],
      } = await db.query(
        `INSERT INTO ingest.quota(quota_key,limit_per_hour)
        VALUES($1,$2) ON CONFLICT(quota_key) DO UPDATE SET limit_per_hour=$2 RETURNING blocked_until`,
        [group, cap],
      )
      if (quota.blocked_until > now) continue
      await db.query('DELETE FROM ingest.request_window WHERE quota_key=$1 AND reserved_at<=$2', [
        group,
        after(now, -3600),
      ])
      const permit = await db.query(
        `INSERT INTO ingest.request_window(quota_key,reserved_at)
        SELECT $1,$2 WHERE (SELECT count(*) FROM ingest.request_window WHERE quota_key=$1)<$3`,
        [group, now, cap],
      )
      if (!permit.rowCount) continue
      await db.query('UPDATE ingest.quota SET blocked_until=$2 WHERE quota_key=$1', [
        group,
        after(now, Math.ceil(3600 / cap)),
      ])
      const until = after(now, 60)
      const {
        rows: [host],
      } = await db.query(
        `UPDATE ingest.origin SET next_allowed=$2,
        lease_until=$3,lease_generation=lease_generation+1 WHERE origin=$1 RETURNING lease_generation`,
        [origin, after(now, Math.ceil(3600 / cap)), until],
      )
      const {
        rows: [lease],
      } = await db.query(
        `UPDATE ingest.poll SET lease_until=$2,
        generation=generation+1,last_attempt=$3,due_at=$4 WHERE source_id=$1 RETURNING generation`,
        [row.id, until, now, after(now, base)],
      )
      jobs.push({
        ...row,
        ...host,
        ...lease,
        source,
        base,
        started: now,
        horizon: Math.max(3 * base, source.staleAfterSeconds),
      })
      used.add(origin)
    }
    return jobs
  })
}

export function finish(pool, job, result, { time = clock, random = Math.random } = {}) {
  return transaction(pool, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(84021)')
    const now = await time(db)
    const active = await db.query(
      `SELECT FROM ingest.poll p JOIN catalog.source s ON s.id=p.source_id
      JOIN ingest.origin o ON s.origin=o.origin JOIN watch.monitor m ON m.provider_id=s.provider_id
      WHERE p.source_id=$1 AND p.generation=$2 AND o.lease_generation=$3 AND s.mapping_hash=$4
      AND p.lease_until>$5 AND o.lease_until>$5 AND s.retired_at IS NULL AND m.enabled LIMIT 1`,
      [job.id, job.generation, job.lease_generation, job.mapping_hash, now],
    )
    if (!active.rowCount) return null
    const { errors, denied, due } = schedule(job, result, now, random)
    const warnings = []
    const complete = !result.error && !result.pending
    if (complete && !result.unchanged) {
      warnings.push(...(result.result.warnings ?? []))
      for (const [kind, items] of Object.entries(result.result.dimensions ?? {})) {
        warnings.push(...(await dimensions(db, job.provider_id, kind, items)))
      }
      warnings.push(...(await reduce(db, job, result.result.incidents ?? [], now)))
    }
    const validUntil = !complete ? job.valid_until : after(now, job.horizon - (result.cacheAge ?? 0))
    if (complete) await recordCoverage(db, job, result, now, validUntil)
    await db.query(
      `UPDATE ingest.origin SET lease_until=NULL,blocked_until=greatest(blocked_until,$2)
      WHERE origin=$1`,
      [job.origin, result.error === 'http-429' ? due : null],
    )
    if (result.error === 'http-429') {
      await db.query('UPDATE ingest.quota SET blocked_until=greatest(blocked_until,$2) WHERE quota_key=$1', [
        job.source.quotaGroup ?? job.origin,
        due,
      ])
    }
    await db.query(
      `UPDATE ingest.poll SET lease_until=NULL,due_at=$2,errors=$3,denied=$4,quarantined=($4>=3 OR $14),
      retry_after=$5,error_code=$6,latency_ms=$7,etag=$8,modified=$9,
      baseline_hash=$10,last_valid=$11,valid_until=$12,snapshot_hash=$13 WHERE source_id=$1`,
      [
        job.id,
        due,
        errors,
        denied,
        result.retryAt,
        result.error,
        +now - job.started,
        result.error === 'invalid-304' ? null : result.error ? job.etag : result.etag,
        result.error === 'invalid-304' ? null : result.error ? job.modified : result.modified,
        !complete ? job.baseline_hash : job.mapping_hash,
        !complete ? job.last_valid : now,
        validUntil,
        !complete ? job.snapshot_hash : result.digest,
        job.source.adapter === 'html' && result.error === 'invalid-payload',
      ],
    )
    await db.query(
      `INSERT INTO ingest.hour AS h(source_id,utc_hour,attempts,valid,unchanged,failures,bytes)
      VALUES($1,date_trunc('hour',$2::timestamptz,'UTC'),1,$3,$4,$5,$6)
      ON CONFLICT(source_id,utc_hour) DO UPDATE SET attempts=h.attempts+1,valid=h.valid+$3,
      unchanged=h.unchanged+$4,failures=h.failures+$5,bytes=h.bytes+$6`,
      [
        job.id,
        job.started,
        Number(complete && !result.unchanged),
        Number(!!result.unchanged),
        Number(!!result.error),
        result.bytes ?? 0,
      ],
    )
    return warnings
  })
}
