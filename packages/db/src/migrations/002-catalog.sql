CREATE SCHEMA catalog;
CREATE SCHEMA watch;

-- Built-in GiST range types let the database enforce overlap without extensions.
-- Two 64-bit integral coordinates represent the whole UUID without hashing.
CREATE FUNCTION watch.uuid_half(key uuid, first_byte integer) RETURNS numrange
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE
SET search_path = pg_catalog
AS $$
  SELECT numrange(value, value, '[]')
  FROM (
    SELECT ('x' || substr(replace(key::text, '-', ''), first_byte, 16))::bit(64)::bigint::numeric AS value
  ) AS coordinate;
$$;

CREATE TABLE catalog.provider (
  id text PRIMARY KEY CHECK (id ~ '^[a-z][a-z0-9-]{1,62}$'),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  category text NOT NULL,
  aliases text[] NOT NULL DEFAULT '{}',
  homepage text NOT NULL CHECK (homepage LIKE 'https://%'),
  definition_hash bytea NOT NULL CHECK (octet_length(definition_hash) = 32),
  capabilities jsonb NOT NULL DEFAULT '[]' CHECK (jsonb_typeof(capabilities) = 'array'),
  retired_at timestamptz,
  successor_id text REFERENCES catalog.provider CHECK (successor_id <> id)
);
CREATE TABLE catalog.source (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id text NOT NULL REFERENCES catalog.provider,
  source_key text NOT NULL,
  adapter text NOT NULL,
  origin text NOT NULL CHECK (origin LIKE 'https://%'),
  interval_s integer NOT NULL CHECK (interval_s BETWEEN 60 AND 86400),
  coverage text NOT NULL CHECK (coverage IN ('snapshot', 'events')),
  UNIQUE (provider_id, source_key), UNIQUE (id, provider_id)
);
CREATE TABLE catalog.dimension (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id text NOT NULL REFERENCES catalog.provider,
  kind text NOT NULL CHECK (kind IN ('component', 'region')),
  upstream_key text NOT NULL,
  label text NOT NULL,
  retired_at timestamptz,
  UNIQUE (provider_id, kind, upstream_key), UNIQUE (id, provider_id), UNIQUE (id, provider_id, kind)
);
CREATE TABLE catalog.scope (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider_id text NOT NULL REFERENCES catalog.provider,
  component_id uuid,
  region_id uuid,
  component_kind text GENERATED ALWAYS AS ('component'::text) STORED,
  region_kind text GENERATED ALWAYS AS ('region'::text) STORED,
  mode text NOT NULL CHECK (mode IN ('specific', 'global', 'unspecified')),
  CHECK ((mode = 'specific') = (component_id IS NOT NULL OR region_id IS NOT NULL)),
  FOREIGN KEY (component_id, provider_id, component_kind) REFERENCES catalog.dimension(id, provider_id, kind),
  FOREIGN KEY (region_id, provider_id, region_kind) REFERENCES catalog.dimension(id, provider_id, kind),
  UNIQUE NULLS NOT DISTINCT (provider_id, component_id, region_id, mode), UNIQUE (id, provider_id)
);
CREATE TABLE watch.monitor (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  provider_id text NOT NULL REFERENCES catalog.provider,
  enabled boolean NOT NULL DEFAULT true,
  interval_s integer CHECK (interval_s BETWEEN 60 AND 86400),
  include_unspecified boolean NOT NULL DEFAULT false,
  retired_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  version bigint NOT NULL DEFAULT 1 CHECK (version > 0),
  CHECK (NOT enabled OR retired_at IS NULL),
  UNIQUE (id, provider_id)
);
CREATE INDEX monitor_provider_idx ON watch.monitor(provider_id) WHERE enabled;
CREATE TABLE watch.selection (
  monitor_id uuid NOT NULL,
  provider_id text NOT NULL,
  dimension_id uuid NOT NULL,
  FOREIGN KEY (monitor_id, provider_id) REFERENCES watch.monitor (id, provider_id),
  FOREIGN KEY (dimension_id, provider_id) REFERENCES catalog.dimension(id, provider_id),
  PRIMARY KEY (monitor_id, dimension_id)
);
CREATE INDEX selection_dimension_idx ON watch.selection(dimension_id);
CREATE TABLE watch.period (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  monitor_id uuid NOT NULL REFERENCES watch.monitor,
  start_at timestamptz NOT NULL,
  end_at timestamptz,
  revision bigint NOT NULL CHECK (revision > 0),
  frozen_selection jsonb NOT NULL CHECK (jsonb_typeof(frozen_selection) = 'object'),
  CHECK (end_at IS NULL OR end_at > start_at),
  UNIQUE (monitor_id, revision),
  EXCLUDE USING gist (
    watch.uuid_half(monitor_id, 1) WITH =, watch.uuid_half(monitor_id, 17) WITH =,
    tstzrange(start_at, end_at, '[)') WITH &&
  )
);
CREATE INDEX period_monitor_start_idx ON watch.period(monitor_id, start_at DESC);
