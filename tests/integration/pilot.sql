-- Last seven complete UTC days. A monitor must span the entire window.
WITH bounds AS (
  SELECT date_trunc('day', now(), 'UTC') AS stop
), participants AS (
  SELECT DISTINCT p.id, encode(p.definition_hash,'hex') AS digest, b.stop
  FROM catalog.provider p JOIN watch.monitor m ON m.provider_id=p.id
  JOIN watch.period w ON w.monitor_id=m.id CROSS JOIN bounds b
  WHERE p.retired_at IS NULL AND m.enabled AND w.start_at<=b.stop-interval '168 hours'
    AND (w.end_at IS NULL OR w.end_at>=b.stop)
), evidence AS (
  SELECT p.id, p.digest, count(DISTINCT date_trunc('day',h.utc_hour,'UTC'))
    FILTER (WHERE h.valid+h.unchanged>0) AS days,
    sum(h.attempts) AS attempts, sum(h.failures) AS failures
  FROM participants p JOIN catalog.source s ON s.provider_id=p.id AND s.retired_at IS NULL
  JOIN ingest.hour h ON h.source_id=s.id AND h.utc_hour>=p.stop-interval '168 hours' AND h.utc_hour<p.stop
  GROUP BY p.id,p.digest
)
SELECT json_build_object('end',stop,'providers',coalesce((SELECT json_agg(evidence) FROM evidence),'[]'))
FROM bounds;
