# REST and event contract

> Development API. Run the PostgreSQL contract tests before upgrading clients.

[OpenAPI 3.1 contract](openapi.json) defines 53 operations across 35 paths, inputs, response types, roles and errors. The integration suite checks JSON responses against the same contract. Base path `/api/v1`, same-origin JSON over HTTPS, UTF-8, RFC 3339 UTC timestamps, UUID internal IDs, opaque provider slugs, durations in seconds and explicit null for missing evidence.

## Rules

- `public` covers minimal setup state, one-time claim and process probes. `viewer` includes all active users. `operator` includes admins. `admin` requires an active administrator. After setup, authenticated browser writes require a valid session, CSRF token, JSON media type and exact Origin. Require recent authentication for privileged actions in [identity plan](../security/identity.md). The initial claim uses a one-use token, canonical Origin and the dedicated bootstrap limit. Bearer tokens are limited to explicitly marked read routes and scopes intersected with current role. Never accept a URL token.
- Mount only allowlisted Better Auth flows under `/api/auth`, separate from the stable API. Browser client owns sign-in/email, sign-out, get-session, social sign-in, callback and password reset if enabled. Pin actual adapter routes in the integration test. Disable public registration, unrestricted linking and unused endpoints. SSE uses a same-origin session.
- Collection results use `{items,nextCursor}`. Limit defaults to 25, max 100. Sort newest time then ID descending, catalog by name then ID ascending. Authenticate and bind opaque cursors to filters, user and sort. Reject tampering with 400 and expired cursors with 410. Combine distinct filters with AND. Dates are half-open. Bound searches to 100 characters. Reject unknown body keys, duplicate singular parameters, unsupported media types and bodies above 64 KiB.
- Mutable detail GET returns a strong ETag based on version. PUT replaces editable fields and DELETE retires. Both need If-Match. Missing is 428, stale is 412. Secrets omitted on edit remain unchanged. Create returns 201 and Location, test/replay returns 202 and a delivery ID. Persist Idempotency-Key for authenticated POSTs for 24 hours per actor, path and request hash. Same key with different body returns 409. For one-time secret responses replay only metadata and require rotation if lost. Never store raw keys or secrets in logs or replay records.
- Default per-user limits 120 reads and 30 writes/minute shared across sessions and read tokens, 5 test sends/minute per installation, two simultaneous reports and three SSE streams per user. Login and claim have tighter limits. Return Retry-After on 429 and retryable 503. Use application/problem+json with safe detail, requestId and field codes. Mask resources outside scope with 404. Return 403 for disallowed actions. Never return upstream raw responses, DB errors or secrets.
- SSE at `/events` uses `id` as decimal event sequence, `event: change` and JSON data containing type and providerId. Treat delivery as at least once. Snapshot includes asOfSeq from the same repeatable-read snapshot. Subscribe with `?after=` on first connect, then Last-Event-ID takes priority. Reauthorize each reconnect and at least every 30 seconds. Return a reset event and close if history expired or client falls >1,000 events behind. Send unnumbered health hints for heartbeat changes. Use periodic refresh for freshness thresholds. [EventSource behavior](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)
- GET `/reports` with `Accept: text/csv` streams the same aggregates as JSON. Escape quoting and formula prefixes. Abort on disconnect. Status and history concern enabled monitors and authorized historical scopes. Catalog includes disabled providers. Health probes outside the API expose pass/fail only.

## Example read

`GET /api/v1/overview` after a feed stops responding. The UI displays “Last reported major outage · data stale” and the last validated timestamp. It must never derive current impact solely from the impact field.

```json
{"asOfSeq":"412","items":[{"providerId":"github","monitorId":"2aabb483-4687-4a54-a31d-f46145c20732","impact":"unknown","coverage":"unknown","lastReportedImpact":"major","freshness":"stale","lastValidAt":"2026-12-14T12:00:00Z","validUntil":"2026-12-14T12:15:00Z","activeMaintenance":false,"scope":"all"}]}
```

## Example mutation

An operator posts `{"name":"Source control","providerId":"github","components":[],"regions":[],"includeUnspecified":true,"enabled":true}` to `/monitors` with CSRF and a fresh idempotency key. Response includes id and version. Unknown dimensions return 422 with a field error. If the operator retires this last monitor, queued polls discard results and the history period closes. Editing the provider requires a new monitor.

Breaking changes require a new major path and documented migration period. Additive fields and new error codes are allowed. Clients render unrecognized status values as unknown. Document OpenAPI differences in release notes. Keep auth implementation internals outside the supported script API.

## Setup and live browser updates

After claiming the instance, sign in at the root URL. The administrator session includes the configured origin, timezone and current setup step. Confirm the origin and zone, or use Settings to change the zone. Select **Skip SMTP and choose a provider** to record the decision with an authenticated POST of `{}` to `/api/v1/setup/skip-smtp`. Sign in again after a restart to resume. The first saved monitor completes onboarding. An empty catalog keeps the provider step available until approved definitions are installed. SMTP configuration is outside this flow.

The overview and health snapshots include a decimal `asOfSeq`. Open `/api/v1/events?after=<asOfSeq>` with a same-origin session. On reconnect the browser supplies Last-Event-ID. A numbered change prompts a new snapshot. An opaque cursor advances over hidden events. An unnumbered health event prompts operators to refresh heartbeat status. On reset, close the old stream, fetch a snapshot and subscribe from its sequence. On revocation, discard the view and sign in again.

The browser also checks REST every 15 seconds. A broken stream is reported separately from an unavailable snapshot. When REST fails the browser labels prior rows as historical and removes the healthy grouping. Local expiry timers downgrade expired observations between checks.

## Incident and maintenance history

Open **Incidents** or **Maintenance** to view records in the scope of an enabled monitor. Expand **Revision history** and choose **Load updates** to see severity and scope changes in publisher order. The observed timestamp records when the collector received each update. A late correction keeps both times. Local display uses the browser timezone alongside UTC. An unknown end remains open until the publisher provides a transition. An elapsed maintenance window alone cannot establish recovery.

Use `GET /api/v1/incidents?kind=maintenance` to list scheduled work, `GET /api/v1/incidents/{id}` for a record and `GET /api/v1/incidents/{id}/revisions` for updates. Date filters use half-open UTC intervals. Results use the existing signed pagination cursors. The status page link uses the reviewed catalog homepage. Overlap labels compare reported windows for the same provider and do not imply causation.

## Notifications and delivery history

Open **Notifications** to create a destination, send a labeled synthetic test or edit a rule. SMTP supports implicit TLS on 465 or mandatory STARTTLS on 587, one fixed sender and up to 20 distinct recipient addresses. For webhooks use a public HTTPS endpoint on 443 and a randomly generated secret of at least 32 bytes. Confirm the destination before testing. Tests create a delivery without an event or incident. Delivery can be paused by the host or in Settings.

- Operators can list redacted destinations, manage rules and inspect deliveries. Destination creation, changes and removal require admin authentication within five minutes. Omit the entire secretConfig field on PUT to keep existing settings. A new version suppresses obsolete queued deliveries.
- Rule preview checks up to 100 recent events against the selected enabled monitors, their scope at observation time, transitions, severity and enabled destinations. Saving a new rule version affects future events. Use the current ETag in If-Match for updates and removal.
- Use `GET /api/v1/deliveries?state=dead` to inspect failures. Add channelId, eventSeq, from and to to narrow by destination, event and the half-open creation interval. The editor converts local date inputs to UTC. The attempts endpoint shows safe outcome codes. Health shows the collector heartbeat and age of the oldest pending or leased intent.
- POST an empty JSON object to `/api/v1/channels/{id}/test` or `/api/v1/deliveries/{id}/replay`. Provide the session CSRF header and a unique Idempotency-Key. Repeat the same key on a network retry. The server returns the same record for 24 hours. Replay creates a linked, audited intent with a new ID for an accepted or permanently failed non-test delivery. A replay can repeat a notification. The destination must still be enabled at the original version and the worker rechecks rule eligibility.

See [notification architecture](../architecture/notifications.md) for retry behavior and receiver verification.

## Optional browser sign-in

The public setup response may include `oidc: true` to display the single sign-on link. The browser follows `GET /api/auth/oidc/start` and returns to `GET /api/auth/oidc/callback` with a bound, single-use code transaction. These browser routes are disabled by default. On success the app sets its ordinary session cookies and redirects to the home page. No script API receives identity-provider tokens.

## Identity bindings

For the configured issuer, an administrator reads `GET /api/v1/users/{id}/identity`. An empty slot returns a null subject. Send the ETag in If-Match for PUT with the same issuer and exact subject or for DELETE without a body. Writes require recent authentication, same-origin requests and the session CSRF token. Missing versions return 428, stale edits 412 and duplicate assignments 409.

## Observed history and CSV

Open **Reports** or request `GET /api/v1/reports?preset=24h` as a signed-in viewer. Supported presets are 24h, 7d, 30d and 90d. Alternatively supply both `from` and `to` as UTC timestamps ending in Z. The interval includes the start and excludes the end. Windows over 366 days, future end dates, mixed modes and invalid filters fail validation.

Filter by providerId, monitorId, componentId and regionId. Each monitor contributes only the time within its saved monitoring periods and selected scopes. A dimension filter narrows the frozen selection. Global observations apply to all selected scopes. Unspecified scope is omitted when filtering a dimension. A period outside the selection contributes no time. Reports can include past periods of disabled or retired monitors.

Each row reports monitored, known, unknown, impacted and maintenance seconds. Coverage is known time divided by monitored time. Overlapping impacts count once per monitor. Maintenance can overlap impact. Missing or expired evidence remains unknown. Event counts use distinct incident IDs, the recorded scope and first observation through observed closure. New incidents were first seen within the selected monitored time. Maintenance events are counted separately. These measures describe observations and cannot establish an SLA.

Use `Accept: text/csv` for a streamed export. Both formats include UTC bounds, observation provenance, filter IDs and the same per-monitor totals. The UI displays durations in minutes and downloads its existing snapshot to avoid changes between requests. The server allows two concurrent calculations per user per process. A 422 indicates that the selection exceeds processing limits. Narrow the time window or filter by monitor.

### Personal read tokens

Use a recently authenticated HTTPS session, same Origin, CSRF header and fresh Idempotency-Key to POST to `/api/v1/tokens`. Supply a nonempty array of distinct scopes in `scopes` and an explicit RFC 3339 `expiresAt` within 90 days. Prefer 30 days. Store the returned `secret` immediately. Repeating the same key and body within 24 hours returns only the ID. Revoke and replace a lost secret.

Use the Authorization header with the Bearer scheme on GET requests. The overview uses `status:read`, providers use `catalog:read`, incidents and revisions use `history:read` and reports use `reports:read`. A session cookie cannot expand token access. List your own tokens with GET on the collection. Read an individual token by ID and use its ETag in If-Match to DELETE it with session credentials, recent authentication and CSRF protection. Revocation takes effect on the next request.


### Administration and retries

Use a recent administrator session for user changes. Send a unique `Idempotency-Key` of 8–128 letters, digits, underscores or hyphens when creating a user or issuing a password reset. Repeat the key and unchanged JSON on network retry. A replay returns the ID only. If the one-time setup token was lost, issue a new reset with a new key. A conflicting body returns 409. The server stores a keyed digest of the body and the resulting ID for 24 hours.

For updates to users or settings, read the current ETag and pass it unchanged as `If-Match`. Disabling a user with DELETE also requires the ETag. Reload the current representation on 412. A missing condition returns 428.

User and audit listings default to 25 records with a maximum of 100. Keep filters and limit identical across pages. Audit accepts inclusive `from` and exclusive `to` RFC 3339 timestamps. Cursors are signed, scoped to the user and route and expire after 15 minutes. The audit list is ordered newest first and can change during pagination.

After historical cleanup, requests starting before the retained history boundary return 422. Choose a shorter report window. An event stream whose cursor predates pruned events receives a reset and must reload its snapshot.

### Request budget enforcement

A coarse 6,000-request/minute direct-peer limit runs before route authorization and database work. Forwarded IP headers are ignored for peer identity. Authenticated reads and writes then reserve their separate per-user budgets across sessions and tokens. SSE connections reserve a read when opened; periodic authorization checks on an existing stream do not spend additional request quota. A 429 returns the normal problem envelope and a positive Retry-After in seconds. Per-process budgets restart with the app. Existing login/reset/claim and destination-test limits are stricter and still apply.
