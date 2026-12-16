ALTER TABLE app.delivery ADD COLUMN created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ADD COLUMN summary_count integer NOT NULL DEFAULT 0 CHECK (summary_count >= 0),
  ADD COLUMN matched_monitor_ids uuid[] NOT NULL DEFAULT '{}';
CREATE INDEX delivery_channel_order ON app.delivery(channel_id,event_seq) WHERE state IN ('leased','pending');
CREATE INDEX attempt_recent ON app.attempt(started_at);
CREATE INDEX event_incident_sequence ON facts.event(incident_id,seq);

-- Freeze the reason at transition time so a delayed evaluation never
-- reclassifies a past outage using the latest poll.
CREATE OR REPLACE FUNCTION app.sweep_health() RETURNS void LANGUAGE plpgsql SECURITY DEFINER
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
      SELECT 'collector' AS subject, stopped AS failed, 'unavailable' AS reason
      UNION ALL
      SELECT 'source/' || s.id, coalesce(p.quarantined OR p.valid_until<=checked
        OR (p.last_valid IS NULL AND p.errors>0),false),
        CASE WHEN p.valid_until<=checked AND NOT p.quarantined THEN 'stale' ELSE 'unavailable' END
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
    SELECT transitions.*,subjects.reason FROM
      (SELECT * FROM opened UNION ALL SELECT * FROM restored) transitions
      JOIN subjects ON subjects.subject=transitions.subject_key
  LOOP
    UPDATE facts.counter SET last_event=last_event+1 WHERE singleton RETURNING last_event INTO seq;
    INSERT INTO facts.event(seq,event_key,source_id,type,effective_at,bounded_payload)
      VALUES(seq,episode.transition || '/' || episode.id,
        CASE WHEN episode.subject_key<>'collector' THEN split_part(episode.subject_key,'/',2)::uuid END,
        episode.transition,checked,jsonb_build_object('subject',episode.subject_key,'reason',episode.reason));
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION app.sweep_health() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.sweep_health() TO statusrook_app;
