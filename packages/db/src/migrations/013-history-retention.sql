-- Keep the original independent quotas and privileges for identity, audit and attempts.
ALTER FUNCTION app.prune_expired() RENAME TO prune_transient;
REVOKE EXECUTE ON FUNCTION app.prune_transient() FROM statusrook_app;

ALTER TABLE facts.counter ADD COLUMN history_floor timestamptz, ADD COLUMN replay_floor bigint NOT NULL DEFAULT 0
  CHECK (replay_floor BETWEEN 0 AND last_event);
CREATE INDEX hour_retention_idx ON ingest.hour(utc_hour);
CREATE INDEX delivery_retention_idx ON app.delivery(created_at) WHERE state IN ('accepted','dead','suppressed');
CREATE INDEX delivery_replay_idx ON app.delivery(replay_of) WHERE replay_of IS NOT NULL;
CREATE INDEX delivery_sequence_idx ON app.delivery(event_seq);
CREATE INDEX receipt_age_idx ON app.receipt(evaluated_at);
CREATE INDEX segment_retention_idx ON facts.segment(end_at) WHERE end_at IS NOT NULL;
CREATE INDEX period_retention_idx ON watch.period(end_at) WHERE end_at IS NOT NULL;
CREATE INDEX incident_retention_idx ON facts.incident(last_seen) WHERE phase IN ('resolved','completed','cancelled');
CREATE INDEX idempotency_resource_idx ON app.idempotency(resource_id);

CREATE FUNCTION app.prune_expired() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  cutoff timestamptz;
  recent timestamptz := now() - interval '30 days';
  removed integer;
  n integer;
  expired bigint[];
  closed uuid[];
  before_history integer;
BEGIN
  -- Do not run concurrently with the rule evaluator or another sweep.
  IF NOT pg_try_advisory_xact_lock(84040) THEN RETURN 0; END IF;
  SELECT now() - make_interval(days => retention_days) INTO STRICT cutoff FROM app.settings;
  removed := app.prune_transient();

  DELETE FROM ingest.hour WHERE (source_id,utc_hour) IN (
    SELECT source_id,utc_hour FROM ingest.hour WHERE utc_hour + interval '1 hour' < now()-interval '90 days'
    ORDER BY utc_hour LIMIT 200 FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS n = ROW_COUNT;
  removed := removed + n;

  -- Preserve the alert history used to decide whether to send a recovery.
  DELETE FROM app.delivery WHERE id IN (
    SELECT d.id FROM app.delivery d
    WHERE d.state IN ('accepted','dead','suppressed') AND d.created_at < recent
      AND greatest(d.accepted_at,d.next_at) < recent
      AND NOT EXISTS (SELECT FROM app.attempt a WHERE a.delivery_id=d.id)
      AND NOT EXISTS (SELECT FROM app.delivery r WHERE r.replay_of=d.id)
      AND NOT EXISTS (SELECT FROM app.idempotency k WHERE k.resource_id=d.id)
      AND NOT EXISTS (SELECT FROM facts.event e LEFT JOIN facts.incident i ON i.id=e.incident_id
        WHERE e.seq=d.event_seq AND (NOT EXISTS (SELECT FROM app.receipt r WHERE r.seq=e.seq)
          OR i.phase NOT IN ('resolved','completed','cancelled')
          OR EXISTS (SELECT FROM facts.event pending WHERE pending.incident_id=i.id
            AND NOT EXISTS (SELECT FROM app.receipt r WHERE r.seq=pending.seq))))
    ORDER BY d.created_at LIMIT 200 FOR UPDATE OF d SKIP LOCKED);
  GET DIAGNOSTICS n = ROW_COUNT;
  removed := removed + n;

  SELECT array_agg(seq) INTO expired FROM (
    SELECT e.seq FROM facts.event e JOIN app.receipt r USING(seq)
    WHERE e.observed_at < recent AND r.evaluated_at < recent
      AND NOT EXISTS (SELECT FROM app.delivery d WHERE d.event_seq=e.seq)
      AND NOT EXISTS (SELECT FROM facts.incident i WHERE i.id=e.incident_id
        AND i.phase NOT IN ('resolved','completed','cancelled'))
    ORDER BY e.observed_at LIMIT 200 FOR UPDATE OF e,r SKIP LOCKED
  ) batch;
  IF expired IS NOT NULL THEN
    DELETE FROM app.receipt WHERE seq=ANY(expired);
    DELETE FROM facts.event WHERE seq=ANY(expired);
    UPDATE facts.counter SET replay_floor=greatest(replay_floor,(SELECT max(x) FROM unnest(expired) x));
    removed := removed + 2 * cardinality(expired);
  END IF;

  before_history := removed;
  DELETE FROM facts.segment WHERE id IN (
    SELECT id FROM facts.segment WHERE end_at < cutoff ORDER BY end_at LIMIT 200 FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS n = ROW_COUNT;
  removed := removed + n;

  -- A delayed evaluator uses the monitoring selection as of observation time.
  DELETE FROM watch.period WHERE id IN (
    SELECT p.id FROM watch.period p WHERE p.end_at < cutoff
      AND NOT EXISTS (SELECT FROM facts.event e WHERE e.observed_at >= p.start_at AND e.observed_at < p.end_at
        AND NOT EXISTS (SELECT FROM app.receipt r WHERE r.seq=e.seq))
    ORDER BY p.end_at LIMIT 200 FOR UPDATE OF p SKIP LOCKED);
  GET DIAGNOSTICS n = ROW_COUNT;
  removed := removed + n;

  SELECT array_agg(id) INTO closed FROM (
    SELECT i.id FROM facts.incident i WHERE i.phase IN ('resolved','completed','cancelled')
      AND i.last_seen < cutoff AND greatest(i.source_end,i.scheduled_end,i.last_seen) < cutoff
      AND NOT EXISTS (SELECT FROM facts.event e WHERE e.incident_id=i.id)
      AND NOT EXISTS (SELECT FROM facts.revision v WHERE v.incident_id=i.id AND v.observed_at >= cutoff)
    ORDER BY i.last_seen LIMIT 100 FOR UPDATE OF i SKIP LOCKED
  ) batch;
  IF closed IS NOT NULL THEN
    DELETE FROM facts.revision WHERE id IN (SELECT id FROM facts.revision WHERE incident_id=ANY(closed)
      ORDER BY incident_id,observed_at LIMIT 200 FOR UPDATE SKIP LOCKED);
    GET DIAGNOSTICS n = ROW_COUNT;
    removed := removed + n;
    DELETE FROM facts.incident_scope WHERE (incident_id,scope_id) IN (
      SELECT incident_id,scope_id FROM facts.incident_scope WHERE incident_id=ANY(closed)
      LIMIT 200 FOR UPDATE SKIP LOCKED);
    GET DIAGNOSTICS n = ROW_COUNT;
    removed := removed + n;
    DELETE FROM facts.incident i WHERE id=ANY(closed)
      AND NOT EXISTS (SELECT FROM facts.revision v WHERE v.incident_id=i.id)
      AND NOT EXISTS (SELECT FROM facts.incident_scope s WHERE s.incident_id=i.id);
    GET DIAGNOSTICS n = ROW_COUNT;
    removed := removed + n;
  END IF;
  -- Never imply that increasing retention can recover previously pruned coverage.
  IF removed > before_history THEN
    UPDATE facts.counter SET history_floor=greatest(history_floor,cutoff);
  END IF;
  RETURN removed;
END
$$;
REVOKE ALL ON FUNCTION app.prune_expired() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.prune_expired() TO statusrook_app;
