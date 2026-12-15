CREATE SCHEMA ingest;
CREATE SCHEMA facts;

CREATE TABLE ingest.poll (
  source_id uuid PRIMARY KEY REFERENCES catalog.source,
  due_at timestamptz NOT NULL,
  lease_until timestamptz,
  generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0),
  etag text,
  modified timestamptz,
  last_attempt timestamptz,
  last_valid timestamptz,
  valid_until timestamptz,
  errors integer NOT NULL DEFAULT 0 CHECK (errors >= 0),
  retry_after timestamptz,
  error_code text,
  latency_ms integer CHECK (latency_ms >= 0),
  snapshot_hash bytea CHECK (octet_length(snapshot_hash) = 32),
  CHECK ((last_valid IS NULL) = (valid_until IS NULL)),
  CHECK (valid_until IS NULL OR valid_until > last_valid)
);
CREATE INDEX poll_due_idx ON ingest.poll(due_at, source_id);
CREATE TABLE ingest.origin (
  origin text PRIMARY KEY,
  next_allowed timestamptz NOT NULL,
  blocked_until timestamptz,
  lease_until timestamptz,
  lease_generation bigint NOT NULL DEFAULT 0 CHECK (lease_generation >= 0)
);
CREATE TABLE ingest.heartbeat (
  worker text PRIMARY KEY,
  build text NOT NULL,
  catalog_hash text NOT NULL,
  seen_at timestamptz NOT NULL,
  last_cycle_at timestamptz,
  pending_count integer NOT NULL DEFAULT 0 CHECK (pending_count >= 0),
  last_error_code text
);
CREATE TABLE ingest.hour (
  source_id uuid NOT NULL REFERENCES catalog.source,
  utc_hour timestamptz NOT NULL CHECK (utc_hour = date_trunc('hour', utc_hour, 'UTC')),
  attempts integer NOT NULL CHECK (attempts >= 0),
  valid integer NOT NULL CHECK (valid >= 0),
  unchanged integer NOT NULL CHECK (unchanged >= 0),
  failures integer NOT NULL CHECK (failures >= 0),
  bytes bigint NOT NULL CHECK (bytes >= 0),
  CHECK (valid + unchanged + failures <= attempts),
  PRIMARY KEY (source_id, utc_hour)
);
CREATE TABLE ingest.quota (
  quota_key text PRIMARY KEY,
  limit_per_hour integer NOT NULL CHECK (limit_per_hour BETWEEN 1 AND 3600),
  blocked_until timestamptz
);
CREATE TABLE ingest.request_window (
  permit_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  quota_key text NOT NULL REFERENCES ingest.quota,
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX request_window_quota_idx ON ingest.request_window(quota_key, reserved_at);

CREATE TYPE facts.impact AS ENUM ('unknown', 'operational', 'degraded', 'partial', 'major');
CREATE TABLE facts.state (
  source_id uuid NOT NULL,
  scope_id uuid NOT NULL,
  provider_id text NOT NULL,
  impact facts.impact NOT NULL,
  observed_at timestamptz NOT NULL,
  since_at timestamptz NOT NULL CHECK (since_at <= observed_at),
  FOREIGN KEY (source_id, provider_id) REFERENCES catalog.source(id, provider_id),
  FOREIGN KEY (scope_id, provider_id) REFERENCES catalog.scope(id, provider_id),
  PRIMARY KEY (source_id, scope_id)
);
CREATE TABLE facts.segment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source_id uuid NOT NULL,
  scope_id uuid NOT NULL,
  provider_id text NOT NULL,
  start_at timestamptz NOT NULL,
  end_at timestamptz,
  impact facts.impact NOT NULL,
  evidence_kind text NOT NULL CHECK (evidence_kind IN ('snapshot', 'event', 'gap')),
  valid_through timestamptz NOT NULL,
  CHECK (valid_through > start_at),
  CHECK (end_at IS NULL OR end_at > start_at AND end_at <= valid_through),
  CHECK ((evidence_kind = 'gap') = (impact = 'unknown')),
  FOREIGN KEY (source_id, provider_id) REFERENCES catalog.source(id, provider_id),
  FOREIGN KEY (scope_id, provider_id) REFERENCES catalog.scope(id, provider_id),
  EXCLUDE USING gist (
    watch.uuid_half(source_id, 1) WITH =, watch.uuid_half(source_id, 17) WITH =,
    watch.uuid_half(scope_id, 1) WITH =, watch.uuid_half(scope_id, 17) WITH =,
    tstzrange(start_at, end_at, '[)') WITH &&
  )
);
CREATE INDEX segment_scope_time_idx ON facts.segment(scope_id, start_at, end_at);
CREATE TABLE facts.incident (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id text NOT NULL,
  source_id uuid NOT NULL,
  external_key text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('incident', 'maintenance')),
  phase text NOT NULL CHECK (phase IN ('open','identified','monitoring','resolved','planned','active','postponed','cancelled','completed')),
  impact facts.impact NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 200),
  source_url text CHECK (source_url LIKE 'https://%'),
  source_start timestamptz,
  source_end timestamptz,
  scheduled_start timestamptz,
  scheduled_end timestamptz,
  first_seen timestamptz NOT NULL,
  last_seen timestamptz NOT NULL CHECK (last_seen >= first_seen),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  CHECK (source_end IS NULL OR source_start IS NOT NULL AND source_end >= source_start),
  CHECK (scheduled_end IS NULL OR scheduled_start IS NOT NULL AND scheduled_end >= scheduled_start),
  FOREIGN KEY (source_id, provider_id) REFERENCES catalog.source(id, provider_id),
  UNIQUE (provider_id, external_key), UNIQUE (id, provider_id), UNIQUE (id, source_id)
);
CREATE INDEX incident_first_seen_idx ON facts.incident(provider_id, first_seen DESC, id);
CREATE INDEX incident_open_idx ON facts.incident(provider_id, phase)
  WHERE phase NOT IN ('resolved', 'completed', 'cancelled');
CREATE TABLE facts.incident_scope (
  incident_id uuid NOT NULL,
  scope_id uuid NOT NULL,
  provider_id text NOT NULL,
  FOREIGN KEY (incident_id, provider_id) REFERENCES facts.incident(id, provider_id),
  FOREIGN KEY (scope_id, provider_id) REFERENCES catalog.scope(id, provider_id),
  PRIMARY KEY (incident_id, scope_id)
);
CREATE INDEX incident_scope_scope_idx ON facts.incident_scope(scope_id);
CREATE TABLE facts.revision (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incident_id uuid NOT NULL REFERENCES facts.incident,
  upstream_revision text NOT NULL,
  content_hash bytea NOT NULL CHECK (octet_length(content_hash) = 32),
  reported_at timestamptz,
  observed_at timestamptz NOT NULL,
  phase text NOT NULL,
  impact facts.impact NOT NULL,
  text text CHECK (length(text) <= 4000),
  scope_snapshot jsonb NOT NULL CHECK (jsonb_typeof(scope_snapshot) = 'array'),
  schedule_snapshot jsonb CHECK (jsonb_typeof(schedule_snapshot) = 'object'),
  UNIQUE (incident_id, upstream_revision, content_hash), UNIQUE (id, incident_id)
);
CREATE INDEX revision_incident_time_idx ON facts.revision(incident_id, reported_at, observed_at);
CREATE TABLE facts.counter (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  last_event bigint NOT NULL DEFAULT 0 CHECK (last_event >= 0)
);
INSERT INTO facts.counter DEFAULT VALUES;

CREATE TABLE facts.event (
  seq bigint PRIMARY KEY,
  event_key text NOT NULL UNIQUE CHECK (length(event_key) BETWEEN 1 AND 240),
  source_id uuid REFERENCES catalog.source,
  incident_id uuid REFERENCES facts.incident,
  revision_id uuid REFERENCES facts.revision,
  type text NOT NULL CHECK (type IN ('opened','changed','escalated','resolved','maintenance','health-open','health-restored')),
  effective_at timestamptz NOT NULL,
  observed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  bounded_payload jsonb NOT NULL CHECK (jsonb_typeof(bounded_payload) = 'object'
    AND octet_length(bounded_payload::text) <= 8192),
  CHECK (source_id IS NOT NULL OR type IN ('health-open', 'health-restored')),
  CHECK (incident_id IS NULL OR source_id IS NOT NULL),
  CHECK (revision_id IS NULL OR incident_id IS NOT NULL),
  FOREIGN KEY (incident_id, source_id) REFERENCES facts.incident(id, source_id),
  FOREIGN KEY (revision_id, incident_id) REFERENCES facts.revision(id, incident_id)
);
CREATE INDEX event_time_seq_idx ON facts.event(observed_at, seq);

CREATE FUNCTION facts.append_event(key text, source uuid, incident uuid, revision uuid,
  event_type text, effective timestamptz, payload jsonb) RETURNS bigint
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog
AS $$
DECLARE event_seq bigint;
BEGIN
  IF source IS NULL OR event_type IN ('health-open', 'health-restored') THEN
    RAISE EXCEPTION 'Invalid source event';
  END IF;
  UPDATE facts.counter SET last_event = last_event + 1 WHERE singleton RETURNING last_event INTO event_seq;
  INSERT INTO facts.event(seq, event_key, source_id, incident_id, revision_id, type, effective_at, bounded_payload)
  VALUES (event_seq, key, source, incident, revision, event_type, effective, payload);
  RETURN event_seq;
END;
$$;

CREATE TABLE app.health_episode (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), subject_key text NOT NULL,
  opened_at timestamptz NOT NULL, restored_at timestamptz CHECK (restored_at >= opened_at),
  UNIQUE (subject_key, opened_at)
);
CREATE UNIQUE INDEX health_episode_active_idx ON app.health_episode(subject_key) WHERE restored_at IS NULL;
