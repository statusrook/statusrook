import { transaction, deliveryQueue, runtimeQueue } from '@statusrook/db'
import { open, readKeyring } from './secrets.mjs'
import { evaluate } from './evaluate.mjs'

const delays = [30, 120, 600, 1800, 7200]
const due = `((d.state='pending' AND d.next_at<=now()) OR (d.state='leased' AND d.lease_until<=now()))`
const pause = 'SELECT delivery_paused FROM app.settings'

// Queue records are disposable wakeups. The delivery and attempt rows own retries.
export async function enqueue(pool, boss, kinds) {
  const { rows } = await pool.query(
    `SELECT DISTINCT ON(d.channel_id) d.id,d.channel_id,d.event_seq
    FROM app.delivery d JOIN app.channel c ON c.id=d.channel_id
    WHERE ${due} AND c.kind=ANY($1) AND NOT (${pause})
      AND NOT EXISTS(SELECT FROM app.delivery x WHERE x.channel_id=d.channel_id AND x.state='leased' AND x.id<>d.id)
      AND NOT EXISTS(SELECT FROM app.attempt a JOIN app.delivery x ON x.id=a.delivery_id
        WHERE x.channel_id=d.channel_id AND a.retry_after>now())
      AND NOT EXISTS(SELECT FROM app.delivery x JOIN facts.event prior ON prior.seq=x.event_seq
        JOIN facts.event current_event ON current_event.seq=d.event_seq
        WHERE x.channel_id=d.channel_id AND x.state='pending' AND x.event_seq<d.event_seq
        AND prior.incident_id IS NOT DISTINCT FROM current_event.incident_id)
    ORDER BY d.channel_id,d.event_seq,d.id LIMIT 100`,
    [kinds],
  )
  for (const { id } of rows)
    await boss.send(
      deliveryQueue,
      { id },
      { singletonKey: id, singletonSeconds: 5, retryLimit: 0, expireInSeconds: 60 },
    )
  return rows.length
}

export function claim(pool, id, kinds) {
  return transaction(pool, async (db) => {
    await db.query('SELECT pg_advisory_xact_lock(84041)')
    const {
      rows: [row],
    } = await db.query(
      `SELECT d.*,c.kind,c.key_id AS "keyId",c.encrypted_config AS ciphertext,c.nonce,
      e.type,e.incident_id,e.observed_at,s.provider_id,v.phase,v.impact,
      CASE WHEN e.type='health-open' THEN e.bounded_payload->>'reason' END AS reason,
      v.scope_snapshot,v.schedule_snapshot,
      (SELECT recipient_outcomes FROM app.attempt WHERE delivery_id=d.id
        AND recipient_outcomes IS NOT NULL ORDER BY ordinal DESC LIMIT 1) AS previous,
      d.created_at<=now()-interval '24 hours' AS expired,
      c.enabled AND c.version=d.channel_version AND (d.test OR EXISTS(
        SELECT FROM app.rule r JOIN app.rule_monitor rm ON rm.rule_id=r.id JOIN watch.monitor m ON m.id=rm.monitor_id
        JOIN app.rule_channel rc ON rc.rule_id=r.id
        WHERE r.id=ANY(d.matched_rule_ids) AND r.enabled AND r.disabled_at_seq IS NULL
        AND m.id=ANY(d.matched_monitor_ids) AND m.enabled AND rc.channel_id=d.channel_id
        AND m.updated_at<=e.observed_at)) AS eligible
      FROM app.delivery d JOIN app.channel c ON c.id=d.channel_id LEFT JOIN facts.event e ON e.seq=d.event_seq
      LEFT JOIN facts.revision v ON v.id=e.revision_id LEFT JOIN catalog.source s ON s.id=e.source_id
      WHERE d.id=$1 AND ${due} AND c.kind=ANY($2) AND NOT (${pause})
        AND (SELECT count(*) FROM app.delivery WHERE state='leased' AND lease_until>now())<4
        AND NOT EXISTS(SELECT FROM app.delivery x WHERE x.channel_id=d.channel_id AND x.id<>d.id AND
          (x.state='leased' OR (x.state='pending' AND x.event_seq<d.event_seq AND EXISTS(
            SELECT FROM facts.event prior WHERE prior.seq=x.event_seq AND prior.incident_id IS NOT DISTINCT FROM e.incident_id))))
        AND NOT EXISTS(SELECT FROM app.attempt a JOIN app.delivery x ON x.id=a.delivery_id
          WHERE x.channel_id=d.channel_id AND a.retry_after>now())
      FOR UPDATE OF d`,
      [id, kinds],
    )
    if (!row) return
    if (row.state === 'leased')
      await db.query(
        `UPDATE app.attempt SET finished_at=clock_timestamp(),outcome='ambiguous',
      safe_reason='lease-expired' WHERE delivery_id=$1 AND outcome='started'`,
        [id],
      )
    async function stop(state, code) {
      await db.query('UPDATE app.delivery SET state=$2,last_code=$3,lease_until=NULL WHERE id=$1', [
        id,
        state,
        code,
      ])
    }
    if (!row.eligible) return stop('suppressed', 'eligibility-changed')
    if (row.expired || row.attempt_count >= 6) return stop('dead', 'budget-exhausted')
    if (
      !row.attempt_count &&
      !row.test &&
      !row.replay_of &&
      !['resolved', 'health-restored'].includes(row.type) &&
      !['cancelled', 'completed'].includes(row.phase)
    ) {
      const {
        rows: [rate],
      } = await db.query(
        `SELECT count(*)::int AS total,bool_or(x.summary_count>0) AS summarized
        FROM app.attempt a JOIN app.delivery x ON x.id=a.delivery_id
        WHERE x.channel_id=$1 AND a.started_at>now()-interval '1 minute'`,
        [row.channel_id],
      )
      if (rate.total >= 20) {
        if (rate.summarized) return stop('suppressed', 'storm-limit')
        const { rowCount } = await db.query(
          `UPDATE app.delivery x SET state='suppressed',last_code='storm-summary'
          FROM facts.event f WHERE x.channel_id=$1 AND x.id<>$2 AND x.state='pending' AND x.attempt_count=0
          AND x.replay_of IS NULL AND x.next_at<=now() AND f.seq=x.event_seq AND f.type NOT IN ('resolved','health-restored')
          AND f.bounded_payload->>'phase' IS DISTINCT FROM 'completed'
          AND f.bounded_payload->>'phase' IS DISTINCT FROM 'cancelled'`,
          [row.channel_id, id],
        )
        row.summary_count = 1 + rowCount
      }
    }
    const {
      rows: [lease],
    } = await db.query(
      `UPDATE app.delivery SET state='leased',generation=generation+1,
      attempt_count=attempt_count+1,lease_until=clock_timestamp()+interval '45 seconds',summary_count=$2
      WHERE id=$1 RETURNING generation,attempt_count`,
      [id, row.summary_count],
    )
    await db.query(
      "INSERT INTO app.attempt(delivery_id,ordinal,started_at,outcome) VALUES($1,$2,clock_timestamp(),'started')",
      [id, lease.attempt_count],
    )
    return { ...row, ...lease }
  })
}

export function classify(result) {
  const status = result?.status
  if (result?.error === 'certificate' || result?.error === 'unsafe-address' || result?.error === 'configuration')
    return 'permanent'
  if (result?.error) return 'transient'
  if (result?.protocol === 'smtp')
    return status >= 200 && status < 300 ? 'accepted' : status >= 400 && status < 500 ? 'transient' : 'permanent'
  if (status >= 200 && status < 300) return 'accepted'
  return !status || status === 408 || status === 429 || status >= 500 ? 'transient' : 'permanent'
}

export function finish(pool, lease, result) {
  return transaction(pool, async (db) => {
    const {
      rows: [current],
    } = await db.query(
      `SELECT attempt_count FROM app.delivery WHERE id=$1 AND generation=$2 AND state='leased'
      AND lease_until>clock_timestamp() FOR UPDATE`,
      [lease.id, lease.generation],
    )
    if (!current) return false
    const outcome = classify(result)
    const retry = outcome === 'transient'
    const delay = delays[current.attempt_count - 1] ?? 0
    const wait = Math.ceil(delay * (1 + Math.random() * 0.2))
    const cooldown =
      (retry || lease.kind === 'discord') && Number.isFinite(result?.retryAfterSeconds)
        ? Math.min(86400, Math.max(0, Math.ceil(result.retryAfterSeconds)))
        : 0
    const status =
      Number.isInteger(result?.status) &&
      result.status >= 100 &&
      result.status <= 599 &&
      result.protocol !== 'smtp'
        ? result.status
        : null
    const partial = result?.slots && Object.values(result.slots).includes('accepted') && outcome !== 'accepted'
    const code = partial
      ? 'smtp-partial'
      : ['unsafe-address', 'configuration', 'certificate', 'timeout', 'network'].includes(result?.error)
        ? result.error
        : status
          ? 'http-' + status
          : result?.protocol === 'smtp'
            ? 'smtp-' + outcome
            : outcome
    await db.query(
      `UPDATE app.attempt SET finished_at=clock_timestamp(),outcome=$3,safe_reason=$4,http_status=$5,
      retry_after=CASE WHEN $6::int>0 THEN now()+make_interval(secs=>$6) END,
      duration_ms=greatest(0,floor(extract(epoch FROM clock_timestamp()-started_at)*1000))::int
      WHERE delivery_id=$1 AND ordinal=$2`,
      [lease.id, current.attempt_count, outcome, code, status, cooldown],
    )
    await db.query(
      `UPDATE app.delivery SET lease_until=NULL,last_code=$2,
      accepted_at=CASE WHEN $3='accepted' THEN now() END,
      state=CASE WHEN $3='accepted' THEN 'accepted' WHEN $3='transient' AND attempt_count<6
        AND now()+make_interval(secs=>$4)<created_at+interval '24 hours' THEN 'pending' ELSE 'dead' END,
      next_at=now()+make_interval(secs=>$4) WHERE id=$1`,
      [lease.id, code, outcome, Math.max(wait, cooldown)],
    )
    return true
  })
}

export async function dispatch(pool, id, transports, ring) {
  const lease = await claim(pool, id, Object.keys(transports))
  if (!lease) return
  let config
  try {
    config = open(lease.channel_id, lease, ring)
  } catch {
    return finish(pool, lease, { error: 'configuration' })
  }
  const signal = AbortSignal.timeout(10000)
  const payload = {
    deliveryId: id,
    seq: lease.event_seq,
    type: lease.type,
    incidentId: lease.incident_id,
    observedAt: lease.observed_at,
    providerId: lease.provider_id,
    phase: lease.phase,
    impact: lease.impact,
    reason: lease.reason,
    scope: lease.scope_snapshot,
    schedule: lease.schedule_snapshot,
    summaryCount: lease.summary_count,
    test: lease.test,
  }
  async function checkpoint(slots) {
    signal.throwIfAborted()
    const saved = await pool.query(
      `UPDATE app.attempt a SET recipient_outcomes=$3 FROM app.delivery d
      WHERE a.delivery_id=$1 AND d.id=a.delivery_id AND d.generation=$2 AND a.outcome='started'
        AND d.state='leased' AND d.lease_until>clock_timestamp()`,
      [id, lease.generation, slots],
    )
    if (!saved.rowCount) throw new Error('lease-expired')
  }
  let result
  try {
    result = await Promise.race([
      transports[lease.kind](config, payload, signal, lease.previous ?? {}, checkpoint),
      new Promise((resolve) =>
        signal.addEventListener('abort', () => resolve({ error: 'timeout' }), { once: true }),
      ),
    ])
  } catch {
    result = { error: 'network' }
  }
  return finish(pool, lease, result)
}

export async function startNotifications(pool, { paused = false, transports = {}, keyringFile } = {}) {
  const kinds = Object.keys(transports)
  const ring = kinds.length && !paused ? await readKeyring(keyringFile) : null
  const boss = ring ? runtimeQueue(pool) : null
  if (boss) {
    boss.on('error', () => console.error('Delivery queue unavailable'))
    await boss.start()
  }
  let running,
    stopping = false
  async function cycle() {
    await evaluate(pool)
    if (!boss) return
    // Drain short bursts between sweeps while bounding work per cycle.
    for (let batch = 0; batch < 25 && !stopping; batch++) {
      await enqueue(pool, boss, kinds)
      const jobs = await boss.fetch(deliveryQueue, { batchSize: 4 })
      if (!jobs.length) break
      const outcomes = await Promise.allSettled(
        jobs.map(async (job) => {
          try {
            await dispatch(pool, job.data.id, transports, ring)
          } finally {
            await boss.complete(deliveryQueue, job.id)
          }
        }),
      )
      if (outcomes.some((o) => o.status === 'rejected')) throw new Error('Delivery processing failed')
    }
  }
  function tick() {
    if (!running)
      running = cycle()
        .catch(() => console.error('Notification evaluation unavailable'))
        .finally(() => {
          running = null
        })
  }
  const timer = setInterval(tick, 5000)
  timer.unref()
  tick()
  return async () => {
    stopping = true
    clearInterval(timer)
    await running
    await boss?.stop()
  }
}
