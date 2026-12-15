-- Queue creation runs within the owner migration.
SELECT jobs.create_queue('deliver-intent', '{"policy":"standard","retryLimit":0,"retentionSeconds":604800,"deleteAfterSeconds":604800}'::jsonb);
ALTER TABLE jobs.version ALTER COLUMN version SET NOT NULL;

-- Re-apply explicit grants after reviewing every change to these schemas.
REVOKE ALL ON SCHEMA auth, app, catalog, watch, ingest, facts, jobs FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA facts, jobs FROM PUBLIC;

GRANT USAGE ON SCHEMA auth, app, catalog, watch, ingest, facts, jobs TO statusrook_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA auth TO statusrook_app;
GRANT SELECT, INSERT, UPDATE ON app.principal, app.identity_grant, app.channel, app.rule,
  app.delivery, app.attempt, app.health_episode, app.api_token TO statusrook_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.password_setup, app.rule_monitor,
  app.rule_channel, app.idempotency TO statusrook_app;
GRANT SELECT, UPDATE ON app.settings, app.bootstrap TO statusrook_app;
GRANT SELECT, INSERT ON app.audit, app.receipt TO statusrook_app;
GRANT SELECT ON ALL TABLES IN SCHEMA catalog, ingest, facts TO statusrook_app;
GRANT SELECT, INSERT, UPDATE ON watch.monitor, watch.period TO statusrook_app;
GRANT SELECT, INSERT, DELETE ON watch.selection TO statusrook_app;

GRANT SELECT ON jobs.version TO statusrook_app;
GRANT UPDATE (monitor_backoff_on) ON jobs.version TO statusrook_app;
GRANT SELECT, UPDATE ON jobs.queue TO statusrook_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON jobs.job, jobs.job_common, jobs.job_dependency TO statusrook_app;
GRANT SELECT, DELETE ON jobs.instance TO statusrook_app;
GRANT UPDATE (id) ON jobs.instance TO statusrook_app;
GRANT EXECUTE ON FUNCTION jobs.job_now() TO statusrook_app;

GRANT USAGE ON SCHEMA catalog, watch, ingest, facts TO statusrook_collector;
GRANT SELECT, INSERT, UPDATE ON catalog.provider, catalog.source, catalog.dimension, catalog.scope TO statusrook_collector;
GRANT SELECT ON ALL TABLES IN SCHEMA watch TO statusrook_collector;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA ingest TO statusrook_collector;
GRANT DELETE ON ingest.request_window TO statusrook_collector;
GRANT SELECT, INSERT, UPDATE ON facts.state, facts.segment, facts.incident TO statusrook_collector;
GRANT SELECT, INSERT, DELETE ON facts.incident_scope TO statusrook_collector;
GRANT SELECT, INSERT ON facts.revision TO statusrook_collector;
GRANT SELECT ON facts.event TO statusrook_collector;
GRANT EXECUTE ON FUNCTION facts.append_event(text, uuid, uuid, uuid, text, timestamptz, jsonb)
  TO statusrook_collector;
