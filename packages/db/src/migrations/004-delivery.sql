CREATE TABLE app.receipt (
  seq bigint PRIMARY KEY REFERENCES facts.event,
  evaluated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  match_count integer NOT NULL CHECK (match_count >= 0)
);
CREATE TABLE app.channel (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind text NOT NULL CHECK (kind IN ('smtp','webhook','slack','discord','teams')),
  label text NOT NULL CHECK (length(label) BETWEEN 1 AND 120),
  config_redacted jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(config_redacted) = 'object'),
  encrypted_config bytea,
  nonce bytea,
  key_id text,
  enabled boolean NOT NULL DEFAULT false,
  disabled_at timestamptz,
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK ((encrypted_config IS NULL) = (nonce IS NULL) AND (nonce IS NULL) = (key_id IS NULL)),
  CHECK (encrypted_config IS NULL OR octet_length(encrypted_config) >= 16 AND octet_length(nonce) = 12),
  CHECK (NOT enabled OR encrypted_config IS NOT NULL AND disabled_at IS NULL)
);
CREATE TABLE app.rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  logical_rule_id uuid NOT NULL,
  version bigint NOT NULL CHECK (version > 0),
  name text NOT NULL,
  enabled boolean NOT NULL DEFAULT true,
  severity_floor facts.impact NOT NULL,
  kinds text[] NOT NULL CHECK (cardinality(kinds) > 0),
  transitions text[] NOT NULL CHECK (cardinality(transitions) > 0),
  active_from_seq bigint NOT NULL CHECK (active_from_seq > 0),
  disabled_at_seq bigint CHECK (disabled_at_seq >= active_from_seq),
  UNIQUE(logical_rule_id, version)
);
CREATE TABLE app.rule_monitor (
  rule_id uuid NOT NULL REFERENCES app.rule,
  monitor_id uuid NOT NULL REFERENCES watch.monitor,
  PRIMARY KEY(rule_id, monitor_id)
);
CREATE INDEX rule_monitor_reverse_idx ON app.rule_monitor(monitor_id);
CREATE TABLE app.rule_channel (
  rule_id uuid NOT NULL REFERENCES app.rule,
  channel_id uuid NOT NULL REFERENCES app.channel,
  PRIMARY KEY(rule_id, channel_id)
);
CREATE INDEX rule_channel_reverse_idx ON app.rule_channel(channel_id);
CREATE TABLE app.delivery (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_seq bigint REFERENCES facts.event,
  channel_id uuid NOT NULL REFERENCES app.channel,
  channel_version bigint NOT NULL CHECK (channel_version > 0),
  matched_rule_ids uuid[] NOT NULL DEFAULT '{}',
  dedup_key text NOT NULL UNIQUE,
  replay_of uuid REFERENCES app.delivery CHECK (replay_of <> id),
  test boolean NOT NULL DEFAULT false,
  state text NOT NULL DEFAULT 'pending' CHECK (state IN ('pending','leased','accepted','suppressed','dead')),
  attempt_count integer NOT NULL DEFAULT 0 CHECK (attempt_count BETWEEN 0 AND 6),
  next_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  lease_until timestamptz,
  generation bigint NOT NULL DEFAULT 0 CHECK (generation >= 0),
  accepted_at timestamptz,
  last_code text,
  CHECK ((state = 'leased') = (lease_until IS NOT NULL)),
  CHECK (state <> 'leased' OR generation > 0 AND attempt_count > 0),
  CHECK ((state = 'accepted') = (accepted_at IS NOT NULL)),
  CHECK (test = (event_seq IS NULL)),
  CHECK (NOT test OR replay_of IS NULL)
);
CREATE UNIQUE INDEX delivery_event_channel_idx ON app.delivery(event_seq, channel_id)
  WHERE replay_of IS NULL AND NOT test;
CREATE INDEX delivery_due_idx ON app.delivery(next_at, id) WHERE state = 'pending';
CREATE INDEX delivery_reclaim_idx ON app.delivery(lease_until, id) WHERE state = 'leased';
CREATE TABLE app.attempt (
  delivery_id uuid NOT NULL REFERENCES app.delivery,
  ordinal integer NOT NULL CHECK (ordinal BETWEEN 1 AND 6),
  started_at timestamptz NOT NULL,
  finished_at timestamptz CHECK (finished_at >= started_at),
  outcome text NOT NULL CHECK (outcome IN ('started','accepted','transient','permanent','ambiguous','suppressed')),
  http_status integer CHECK (http_status BETWEEN 100 AND 599),
  retry_after timestamptz,
  duration_ms integer CHECK (duration_ms >= 0),
  safe_reason text CHECK (length(safe_reason) <= 200),
  recipient_outcomes jsonb CHECK (jsonb_typeof(recipient_outcomes) = 'object'),
  CHECK ((outcome = 'started') = (finished_at IS NULL)),
  PRIMARY KEY(delivery_id, ordinal)
);
CREATE UNIQUE INDEX attempt_active_idx ON app.attempt(delivery_id) WHERE outcome = 'started';
