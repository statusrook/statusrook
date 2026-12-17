CREATE INDEX api_token_expiry_idx ON app.api_token(expires_at);
CREATE INDEX idempotency_expiry_idx ON app.idempotency(expires_at);
CREATE INDEX attempt_finish_idx ON app.attempt(finished_at);

-- Each call is one transaction. Separate quotas prevent a backlog in one
-- table from starving the others. No caller-controlled cutoff or table.
CREATE FUNCTION app.prune_expired() RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  removed integer := 0;
  n integer;
BEGIN
  DELETE FROM auth.session WHERE id IN (
    SELECT id FROM auth.session WHERE expires_at <= now()
    ORDER BY expires_at LIMIT 200 FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS removed = ROW_COUNT;

  DELETE FROM app.api_token WHERE id IN (
    SELECT id FROM app.api_token WHERE expires_at <= now()
    ORDER BY expires_at LIMIT 200 FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS n = ROW_COUNT;
  removed := removed + n;

  DELETE FROM app.idempotency WHERE (actor_id,route,key_digest) IN (
    SELECT actor_id,route,key_digest FROM app.idempotency WHERE expires_at <= now()
    ORDER BY expires_at LIMIT 200 FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS n = ROW_COUNT;
  removed := removed + n;

  DELETE FROM app.audit WHERE id IN (
    SELECT id FROM app.audit WHERE occurred_at < now()-interval '90 days'
    ORDER BY occurred_at LIMIT 200 FOR UPDATE SKIP LOCKED);
  GET DIAGNOSTICS n = ROW_COUNT;
  removed := removed + n;

  DELETE FROM app.attempt WHERE (delivery_id,ordinal) IN (
    SELECT a.delivery_id,a.ordinal FROM app.attempt a JOIN app.delivery d ON d.id=a.delivery_id
    WHERE a.finished_at < now()-interval '30 days' AND d.state IN ('dead','accepted','suppressed')
      AND (a.retry_after IS NULL OR a.retry_after <= now())
    ORDER BY a.finished_at LIMIT 200 FOR UPDATE OF a,d SKIP LOCKED);
  GET DIAGNOSTICS n = ROW_COUNT;
  RETURN removed + n;
END
$$;
REVOKE ALL ON FUNCTION app.prune_expired() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.prune_expired() TO statusrook_app;
