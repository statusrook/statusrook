# PostgreSQL schema and relationships

> Design specification for a future release. Implementation is tracked in the [project milestones](https://github.com/statusrook/statusrook/milestones).

Use PostgreSQL 17 for the first supported deployment. Tables below define the logical contract for reviewed Drizzle migrations. Unless specified, IDs are UUID primary keys, references are non-null foreign keys, timestamps are UTC timestamptz, short strings are bounded text with CHECK constraints, and mutable rows have created_at, updated_at and version bigint for optimistic writes. ? means nullable, U means unique and PK denotes an alternate primary key. Store UTC instants and IANA display zones. One organization per database.

## Entities

|Schema.table|Columns, keys and constraints|
|---|---|
|auth.user, session, account, verification|Use pinned Better Auth generator output with UUID user IDs. Unique canonical email, hashed credentials in account, unique provider/account mapping, session expiry and user index. Review generated columns on every upgrade. Never expose through generic CRUD.|
|app.principal|user_id PK → user, role admin/operator/viewer, enabled bool, display_zone?, last_login_at?. Missing principal denies access.|
|app.identity_grant|issuer, subject, user_id → user, bound_at?, U(issuer,subject), U(issuer,user_id). Preapproved by admin.|
|app.bootstrap|singleton PK, token_hash?, expires_at?, consumed_at?, admin_id? → user. Row lock for initial claim.|
|app.settings|singleton PK, name, zone, retention_days, interval_floor_s, delivery_paused. No credentials.|
|app.api_token|owner_id → user, prefix U, digest U, scopes text[], expires_at, last_used_at?, revoked_at?.|
|app.audit|actor_id?, action, target_type, target_id?, occurred_at, request_id, sanitized_diff jsonb. Allow inserts, disallow runtime mutation.|
|catalog.provider|id text PK, name, category, aliases text[], homepage, definition_hash, capabilities jsonb, retired_at?, successor_id? → provider.|
|catalog.source|provider_id → provider, source_key, adapter, origin, interval_s, coverage, mapping_hash?, retired_at?, U(provider_id,source_key). Exact endpoint from immutable definition.|
|catalog.dimension|provider_id → provider, kind component/region, upstream_key, label, retired_at?, U(provider_id,kind,upstream_key).|
|catalog.scope|provider_id → provider, component_id? and region_id? → dimension, mode specific/global/unspecified. U NULLS NOT DISTINCT(provider_id,component_id,region_id,mode). Validate kind and provider using composite FKs or a constraint trigger.|
|watch.monitor|name, provider_id → provider, enabled, interval_s?, include_unspecified bool, retired_at?. App owns writes.|
|watch.selection|monitor_id → monitor, dimension_id → dimension, PK(both). Within-kind OR and across-kind AND. Empty kind means all.|
|watch.period|monitor_id → monitor, start_at, end_at?, revision, frozen selection jsonb, U(monitor_id,revision). Close on disable or edit and open for next enabled revision.|
|ingest.poll|source_id PK → source, due_at, lease_until?, generation bigint, etag?, modified?, last_attempt?, last_valid?, valid_until?, errors int, retry_after?, error_code?, latency_ms?, snapshot_hash?, baseline_hash?, denied, quarantined, suspended.|
|ingest.origin|origin PK, next_allowed, blocked_until?, lease_until?, lease_generation. Shared per-host cooldown.|
|ingest.heartbeat|worker text PK, build, catalog_hash, seen_at, last_cycle_at, pending_count, last_error_code?.|
|ingest.hour|source_id → source, utc_hour, attempts, valid, unchanged, failures, bytes, PK(source_id,utc_hour).|
|facts.state|source_id → source, scope_id → scope, impact, observed_at, since_at, PK(source_id,scope_id). Join poll for current validity.|
|facts.segment|source_id → source, scope_id → scope, start_at, end_at?, impact, evidence_kind, valid_through. One open row per pair. Close at expiry on gaps. Extend valid_through on successful unchanged checks.|
|facts.incident|provider_id → provider, source_id → source, external_key, kind incident/maintenance, phase, impact, title, source_url?, source_start?, source_end?, scheduled_start?, scheduled_end?, first_seen, last_seen, revision int, U(provider_id,external_key).|
|facts.incident_scope|incident_id → incident, scope_id → scope, PK(both). Unspecified scope is explicit.|
|facts.revision|incident_id → incident, upstream_revision, content_hash, reported_at?, observed_at, phase, impact, text?, scope_snapshot jsonb, schedule_snapshot jsonb?, U(incident_id,upstream_revision,content_hash).|
|facts.counter|singleton PK, last_event bigint. Lock and increment in the same commit as event insert.|
|facts.event|seq bigint PK, event_key U, source_id? → source (null only for global health), incident_id? → incident, revision_id? → revision, type, effective_at, observed_at, bounded_payload jsonb. Append-only change facts, no delivery instructions.|
|app.health_episode|subject_key, opened_at, restored_at?, state, U(subject_key,opened_at). Only one active episode per subject. Restricted function emits corresponding facts.|
|app.idempotency|actor_id, route, key_digest, body_hmac, resource_id, status, expires_at, U(actor_id,route,key_digest). No raw request or secret response.|
|ingest.quota|quota_key text PK, limit_per_hour, blocked_until?. Shared across all origins with the same published quota.|
|ingest.request_window|quota_key, permit_id PK, reserved_at, index(quota_key,reserved_at). Acquire under quota row lock and expire after rolling window.|
|app.receipt|seq PK → event, evaluated_at, match_count. Unique even when zero rules match.|
|app.channel|kind, label, config_redacted jsonb, encrypted_config bytea, nonce, key_id, enabled, disabled_at?. Includes destination addresses and signing keys under encryption.|
|app.rule|name, enabled, severity_floor, kinds text[], transitions text[], logical_rule_id, active_from_seq, disabled_at_seq?, U(logical_rule_id,version).|
|app.rule_monitor, app.rule_channel|rule_id → rule and monitor_id → monitor or channel_id → channel, PK(pair). Empty monitor set invalid.|
|app.delivery|event_seq? → event, channel_id → channel, channel_version, matched_rule_ids uuid[], dedup_key U, replay_of? → delivery, test bool, state, attempt_count, next_at, lease_until?, generation, accepted_at?, last_code?.|
|app.attempt|delivery_id → delivery, ordinal, started_at, finished_at?, outcome, http_status?, retry_after?, duration_ms?, safe_reason?, recipient_outcomes jsonb? keyed by opaque recipient slot, U(delivery_id,ordinal).|
|jobs.*|Pinned pg-boss schema, app only. Queue payload contains delivery UUID. Keep library migrations separate from application tables.|

## Relationship map

```mermaid
erDiagram
  USER {
    uuid id PK
  }
  PRINCIPAL {
    uuid user_id PK,FK
    text role
  }
  SESSION {
    uuid user_id FK
    timestamp expires_at
  }
  ACCOUNT {
    uuid user_id FK
    text provider_id
  }
  IDENTITY_GRANT {
    uuid user_id FK
    text issuer
    text subject
  }
  API_TOKEN {
    uuid owner_id FK
    text digest
  }
  PROVIDER {
    text id PK
    text category
  }
  SOURCE {
    uuid id PK
    text provider_id FK
  }
  DIMENSION {
    uuid id PK
    text kind
  }
  SCOPE {
    uuid id PK
    text mode
  }
  MONITOR {
    uuid id PK
    text provider_id FK
  }
  PERIOD {
    uuid monitor_id FK
    timestamp start_at
  }
  SELECTION {
    uuid monitor_id FK
    uuid dimension_id FK
  }
  POLL {
    uuid source_id PK,FK
    timestamp due_at
  }
  STATE {
    uuid source_id FK
    uuid scope_id FK
    text impact
  }
  SEGMENT {
    timestamp start_at
    timestamp valid_through
  }
  INCIDENT {
    uuid id PK
    text external_key
    text phase
  }
  INCIDENT_SCOPE {
    uuid incident_id FK
    uuid scope_id FK
  }
  REVISION {
    uuid incident_id FK
    text content_hash
  }
  EVENT {
    bigint seq PK
    text event_key
  }
  RECEIPT {
    bigint seq PK,FK
  }
  RULE {
    uuid id PK
    text name
  }
  CHANNEL {
    uuid id PK
    text kind
  }
  DELIVERY {
    uuid id PK
    text state
  }
  ATTEMPT {
    uuid delivery_id FK
    int ordinal
  }
  USER ||--|| PRINCIPAL : authorizes
  USER ||--o{ SESSION : opens
  USER ||--o{ ACCOUNT : links
  USER ||--o{ IDENTITY_GRANT : permits
  USER ||--o{ API_TOKEN : owns
  PROVIDER ||--o{ SOURCE : exposes
  PROVIDER ||--o{ DIMENSION : defines
  PROVIDER ||--o{ SCOPE : groups
  DIMENSION o|--o{ SCOPE : component
  DIMENSION o|--o{ SCOPE : region
  PROVIDER ||--o{ MONITOR : watched
  MONITOR ||--o{ PERIOD : tracks
  MONITOR ||--o{ SELECTION : filters
  DIMENSION ||--o{ SELECTION : selected
  SOURCE ||--o| POLL : schedules
  SOURCE ||--o{ STATE : reports
  SCOPE ||--o{ STATE : qualifies
  SCOPE ||--o{ SEGMENT : measures
  SOURCE ||--o{ SEGMENT : observes
  SOURCE ||--o{ INCIDENT : describes
  INCIDENT ||--o{ INCIDENT_SCOPE : affects
  SCOPE ||--o{ INCIDENT_SCOPE : identifies
  INCIDENT ||--|{ REVISION : evolves
  REVISION o|--o{ EVENT : produces
  SOURCE o|--o{ EVENT : emits
  EVENT ||--o| RECEIPT : evaluated
  MONITOR }o--o{ RULE : matches
  RULE }o--o{ CHANNEL : targets
  EVENT o|--o{ DELIVERY : prompts
  CHANNEL ||--o{ DELIVERY : receives
  DELIVERY ||--o{ ATTEMPT : records
```

## Invariants and operations

- Reject cross-provider foreign keys. No incident end before start, overlapping open segments, negative intervals or invalid states. Use partial unique indexes for open periods and segments. Keep catalog identity stable through renames. Restrict deletes on referenced history. Retire monitors, rules, providers, users and channels instead. Zero out retired credentials and revoke tokens immediately.
- Index poll(due_at), incident(provider_id,first_seen DESC,id), open incident(provider_id,phase), revision(incident_id,reported_at,observed_at), segment(scope_id,start_at,end_at), event(observed_at,seq), pending delivery(next_at) and attempt(delivery_id,ordinal). Add reverse lookup indexes on junctions. Use keyset pagination. Measure explain plans before partitioning or adding search infrastructure.
- On monitor and rule changes lock the event counter for the effective boundary. Set new rules to last_event + 1. Edits start a new rule version at that boundary. Recheck current enabled flags before dispatch. Never send old events to a new channel. Monitor terms for prior observations come from watch.period. Maintain the previous immutable rule row until pending events have been evaluated.
- Default keep raw upstream responses **zero**, hourly counters and audit 90 days, attempts and terminal deliveries 30 days, evaluated events/receipts at least 30 days, closed incidents, revisions, segments and watch periods 400 days. Never prune active records, unprocessed facts or referenced ancestors. Trim attempts before deliveries, receipts with events, revisions before incidents. Expire stale sessions/tokens daily. Queue history 7 days. Use bounded 1,000-row maintenance batches with scoped privileges and a watermark rejecting expired SSE replay. Show history coverage when retention changes.
- Migrator acquires a database advisory lock, checks release and catalog compatibility, applies checksummed ordered SQL including library-generated changes, then applies and tests grants. No automatic schema push. Prefer expand, backfill with checkpoint, then contract in a later release. Roll back failed transactional steps or resume declared nontransactional ones. Support only documented upgrade edges in the release manifest.

## Implemented foundation

[Reviewed migrations](../../packages/db/src/migrations/) cover auth, identity, catalog, monitors, observation state, queue and delivery records. The migrator and readiness check compare the ordered checksums rather than accepting a version number by itself. See the [database package](../../packages/db/README.md) for the operator entry point.

Monitor periods and observation segments use half-open ranges and exclusion constraints for every row, including closed history. Each UUID contributes two exact numeric coordinates to the index. The schema needs no extra PostgreSQL extension for range exclusion. Provider membership is enforced by composite foreign keys. Retiring a monitor preserves its periods. The collector appends events through one reviewed function that increments the locked counter and inserts the event in the same transaction. App and collector credentials cannot update or delete event rows.

The initial development deployment creates separate owner, app and collector logins. The app can read upstream facts and append audit records. The collector can read watches and write observations. Auth, encrypted channel settings, queue jobs and notification attempts remain outside collector access. Upgrade verification checks these grants again after a prior schema version has been migrated.

## Monitor evidence and health

An enabled monitor revision freezes its component IDs, region IDs and unspecified-scope choice in a watch period. Editing closes the prior period. Disabling or retiring leaves no open period. Empty dimension lists select all values of that kind. Global observations match every selection. Unspecified observations require explicit inclusion.

A successful poll commits the current impact, maintenance flag and observation segments alongside incident revisions. An unchanged validation extends the evidence horizon. Expiry clips the interval even while the worker is down. The next successful check records the intervening gap. Event silence cannot establish recovery. The overview displays stale severity separately as last reported. Incomplete evidence can prove disruption but cannot establish normal operation.

The timeline intersects segments with each frozen period and the requested UTC window. It sums the union of degraded or worse intervals and measures overlapping maintenance independently. Coverage divides known duration by monitored duration and is null outside monitored periods.

The app checks the collector heartbeat every 15 seconds. A missing heartbeat or one at least 60 seconds old opens a collector health episode. While the collector is overdue the app suspends source transitions. Source failures affect only their own evidence. Health and readiness are independent.

### Incremental cleanup

Migration 012 adds `app.prune_expired()`. The running health watcher attempts one transaction per minute, with independent limits of 200 rows each for expired sessions, expired API tokens, expired idempotency records, audit entries older than 90 days and attempts finished over 30 days ago on terminal deliveries without a live cooldown. Locked rows wait for a later batch. A failed transaction rolls back all five deletions. Only the application role has an execution grant. The function has a fixed search path and no cutoff parameters.

Migration 013 keeps that work in an owner-only helper. The application can execute only the fixed, parameterless sweep. It shares a transaction advisory lock with rule evaluation and skips contested rows. It removes up to 200 fully expired hourly counters after 90 days, terminal deliveries after 30 days and evaluated event and receipt pairs after 30 days. Attempts, active recovery dependencies, unprocessed events, outstanding replay children and idempotency records protect their parents. Pending and leased intents remain intact.

The instance history window (30–400 days) applies to ended coverage segments, closed watch periods and terminal incidents. Periods needed for delayed evaluation remain. Each sweep considers up to 100 unreferenced terminal incidents, retiring at most 200 revisions and 200 scope links before removing empty parents. Open incidents and intervals spanning the boundary remain. A failed transaction rolls back deletions and both watermarks. An old SSE cursor resets to a snapshot. Reports predating pruned history fail explicitly even after a later increase in retention. Back up before reducing retention. Increasing it cannot restore deleted history.
