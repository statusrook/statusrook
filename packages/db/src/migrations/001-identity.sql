CREATE SCHEMA auth;
CREATE SCHEMA app;

-- Reviewed Better Auth 1.7.30 core schema with UUID user and session IDs,
-- canonical email, local timestamps and explicitly named credential keys.
CREATE TABLE auth."user" (
  id uuid PRIMARY KEY,
  email text NOT NULL UNIQUE CHECK (email = lower(btrim(email)) AND length(email) BETWEEN 3 AND 254),
  email_verified boolean NOT NULL DEFAULT false,
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  image text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE auth.session (
  id uuid PRIMARY KEY,
  token text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES auth."user" ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  last_activity_at timestamptz NOT NULL DEFAULT now(),
  ip_address text,
  user_agent text
);
CREATE INDEX session_user_id_idx ON auth.session(user_id);
CREATE INDEX session_expires_at_idx ON auth.session(expires_at);

CREATE TABLE auth.account (
  id uuid PRIMARY KEY,
  account_id text NOT NULL,
  provider_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES auth."user" ON DELETE CASCADE,
  password text,
  access_token text,
  refresh_token text,
  id_token text,
  access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz,
  scope text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_id, account_id)
);
CREATE INDEX account_user_id_idx ON auth.account(user_id);
CREATE UNIQUE INDEX account_credential_user_idx ON auth.account(user_id) WHERE provider_id = 'credential';

CREATE TABLE auth.verification (
  id uuid PRIMARY KEY,
  identifier text NOT NULL,
  value text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX verification_identifier_idx ON auth.verification(identifier);

CREATE TABLE app.principal (
  user_id uuid PRIMARY KEY REFERENCES auth."user",
  role text NOT NULL CHECK (role IN ('viewer', 'operator', 'admin')),
  enabled boolean NOT NULL DEFAULT true,
  display_zone text,
  last_login_at timestamptz,
  version integer NOT NULL DEFAULT 0 CHECK (version >= 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE app.identity_grant (
  issuer text NOT NULL,
  subject text NOT NULL,
  user_id uuid NOT NULL REFERENCES app.principal,
  bound_at timestamptz,
  PRIMARY KEY (issuer, subject),
  UNIQUE (issuer, user_id)
);
CREATE TABLE app.bootstrap (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  token_hash bytea UNIQUE,
  expires_at timestamptz,
  consumed_at timestamptz,
  admin_id uuid REFERENCES app.principal,
  CHECK (token_hash IS NULL OR octet_length(token_hash) = 32),
  CHECK ((token_hash IS NULL) = (expires_at IS NULL)),
  CHECK ((consumed_at IS NULL) = (admin_id IS NULL)),
  CHECK (consumed_at IS NULL OR token_hash IS NULL)
);
INSERT INTO app.bootstrap DEFAULT VALUES;

CREATE TABLE app.password_setup (
  user_id uuid PRIMARY KEY REFERENCES app.principal,
  token_hash bytea NOT NULL UNIQUE CHECK (octet_length(token_hash) = 32),
  expires_at timestamptz NOT NULL
);

CREATE TABLE app.settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  id uuid UNIQUE NOT NULL DEFAULT gen_random_uuid(),
  name text NOT NULL DEFAULT 'StatusRook' CHECK (length(name) BETWEEN 1 AND 120),
  zone text NOT NULL DEFAULT 'UTC' CHECK (length(zone) BETWEEN 1 AND 120),
  retention_days integer NOT NULL DEFAULT 400 CHECK (retention_days BETWEEN 30 AND 400),
  interval_floor_s integer NOT NULL DEFAULT 60 CHECK (interval_floor_s BETWEEN 60 AND 86400),
  delivery_paused boolean NOT NULL DEFAULT false,
  version bigint NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO app.settings DEFAULT VALUES;

CREATE TABLE app.audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  actor_id uuid REFERENCES app.principal,
  action text NOT NULL CHECK (length(action) BETWEEN 1 AND 100),
  target_type text NOT NULL,
  target_id text,
  occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  request_id text,
  sanitized_diff jsonb NOT NULL DEFAULT '{}' CHECK (
    jsonb_typeof(sanitized_diff) = 'object' AND octet_length(sanitized_diff::text) <= 4096
  )
);
CREATE INDEX audit_occurred_idx ON app.audit(occurred_at DESC, id DESC);
CREATE TABLE app.api_token (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL REFERENCES app.principal,
  prefix text NOT NULL UNIQUE,
  digest bytea NOT NULL UNIQUE CHECK (octet_length(digest) = 32),
  scopes text[] NOT NULL CHECK (cardinality(scopes) > 0),
  expires_at timestamptz NOT NULL,
  last_used_at timestamptz,
  revoked_at timestamptz
);
CREATE TABLE app.idempotency (
  actor_id uuid NOT NULL REFERENCES app.principal,
  route text NOT NULL,
  key_digest bytea NOT NULL,
  body_hmac bytea NOT NULL,
  resource_id uuid NOT NULL,
  status smallint NOT NULL CHECK (status BETWEEN 200 AND 599),
  expires_at timestamptz NOT NULL,
  PRIMARY KEY (actor_id, route, key_digest)
);
