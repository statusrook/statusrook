ALTER TABLE facts.state ADD COLUMN maintenance boolean NOT NULL DEFAULT false;
ALTER TABLE facts.segment ADD COLUMN maintenance boolean NOT NULL DEFAULT false;
CREATE INDEX segment_current_idx ON facts.segment(source_id,scope_id) WHERE end_at IS NULL;

REVOKE INSERT, UPDATE ON app.health_episode FROM statusrook_app;

-- Only this narrow function can emit instance/source health events. The application
-- supplies no identifiers, timestamps, SQL or payloads to this privileged path.
CREATE FUNCTION app.sweep_health() RETURNS void LANGUAGE plpgsql SECURITY DEFINER
SET search_path = pg_catalog AS $$
DECLARE
  checked timestamptz;
  stopped boolean;
  episode record;
  seq bigint;
BEGIN
  IF NOT pg_try_advisory_xact_lock(84032) THEN RETURN; END IF;
  checked := clock_timestamp();
  SELECT NOT EXISTS (SELECT FROM ingest.heartbeat WHERE worker='collector'
      AND seen_at > checked - interval '60 seconds') INTO stopped;
  FOR episode IN
    WITH subjects AS (
      SELECT 'collector' AS subject, stopped AS failed
      UNION ALL
      SELECT 'source/' || s.id, coalesce(p.quarantined OR p.valid_until<=checked
        OR (p.last_valid IS NULL AND p.errors>0),false)
      FROM catalog.source s LEFT JOIN ingest.poll p ON p.source_id=s.id
      WHERE NOT stopped AND s.retired_at IS NULL
        AND EXISTS (SELECT FROM watch.monitor m WHERE m.provider_id=s.provider_id AND m.enabled)
    ), opened AS (
      INSERT INTO app.health_episode(subject_key,opened_at)
      SELECT subject,checked FROM subjects WHERE failed ON CONFLICT DO NOTHING
      RETURNING id,subject_key,'health-open' AS transition
    ), restored AS (
      UPDATE app.health_episode h SET restored_at=checked FROM subjects s
      WHERE h.subject_key=s.subject AND h.restored_at IS NULL AND NOT s.failed
      RETURNING id,subject_key,'health-restored' AS transition
    )
    SELECT * FROM opened UNION ALL SELECT * FROM restored
  LOOP
    UPDATE facts.counter SET last_event=last_event+1 WHERE singleton RETURNING last_event INTO seq;
    INSERT INTO facts.event(seq,event_key,source_id,type,effective_at,bounded_payload)
      VALUES(seq,episode.transition || '/' || episode.id,
        CASE WHEN episode.subject_key<>'collector' THEN split_part(episode.subject_key,'/',2)::uuid END,
        episode.transition,checked,jsonb_build_object('subject',episode.subject_key));
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION app.sweep_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.sweep_health() TO statusrook_app;
