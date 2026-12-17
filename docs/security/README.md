# Threat model and implementation controls

> Design specification for a future release. Implementation is tracked in the [project milestones](https://github.com/statusrook/statusrook/milestones).

Assume a hostile internet, potentially malicious feed publishers and contributors, stolen sessions, and an untrusted LAN. Protect session authority, endpoints and keys, monitoring integrity, private dependency lists, backups and release provenance. Host root and the PostgreSQL owner are trusted recovery principals. A compromised app can use notification secrets. A compromised collector may falsify provider facts. Neither container should control the host.

|Boundary and threat|Initial risk|Control and required evidence|Residual exposure|
|---|---|---|---|
|Setup race, credential reuse, session theft|High|[Identity plan](identity.md), replay and concurrent claim tests, no public registration|Compromised host console|
|Operator bypass, object access, malicious exports|High|Role tests for every operation, scope checks and CSV formula escaping|Authorized viewer disclosure|
|Feed, YAML or webhook reaches private network|Critical|Outbound policy below, mixed DNS and redirect denial tests, deployment egress filter|Compromised public destination|
|Parser bomb, HTML injection or forged links|High|Bound parser, inert text, scheme and host checks, CSP and synthetic malformed corpus|Vendor misinformation|
|Collector reads credentials or forges commands|Critical|Separate grants, no app mounts, typed facts only, bounded app-side fan-out|False status reports|
|Integration credential in logs or DB copy|Critical|Authenticated encryption, structured allowlist logging, backup key separation and canary secret scans|App runtime compromise|
|Proxy spoofing, cache leakage, cross-site writes|High|Trusted peer allowlist, fixed base URL, no-store private responses, CSRF and proxy tests|Operator proxy error|
|Container escape or dependency compromise|Critical|Read-only runtime, minimal privileges, scans, provenance and signed images|Kernel or upstream zero-day|
|Message replay, runaway spend or mute failure|High|Stable IDs, signatures, quotas, pause switch, redacted audit and dead-letter view|Ambiguous remote acceptance|
|Disk loss or poisoned restore|High|Encrypted, verified backups and isolated restore drill with outbound delivery disabled|Changes since last backup|

## Outbound policy

Follow [OWASP SSRF guidance](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html). Use one transport policy with explicit profiles for feeds, webhooks, SMTP and identity. Validate at save time and at each connection. Never attempt a “test” request before applying the same rules.

- Parse with a single standards-compliant URL parser. Require HTTPS 443 for HTTP destinations, exact normalized host, no credentials, fragment, ambiguous encoding, unapproved port, IP literals, local suffixes or proxy environment inheritance. Reject redirects. Validate provider and vendor-specific webhook paths against reviewed formats. Generic webhooks require an admin-approved hostname. Never resolve links embedded in messages.
- Resolve A and AAAA including alias chains, reject mixed safe/unsafe answers, IPv4-mapped IPv6 and all non-global, metadata, loopback, link-local, multicast and reserved ranges. Connect only to the checked address, verify peer address, original SNI, hostname and certificate. Recheck new connections and DNS expiry, partition socket pools by origin and policy. Apply to discovery, JWKS and token endpoints. Never forward credentials across origins.
- A self-hosted SMTP relay or internal issuer requires a **host-managed** exact destination, approved addresses, port, CA and protocol exception isolated to that integration. No blanket private-network bypass. Never allow provider or webhook access to those exceptions. Block metadata and host management networks at egress. Permit only the PostgreSQL service and required DNS on internal paths. Compose networking alone cannot enforce destination policy. Document host firewall requirements.
- Limit request time, decoded size, redirects, parser depth and concurrency. Enforce URL rules on catalog import, on new public host approval and on every outbound operation. Fail closed on DNS or policy uncertainty. Report safe reason codes without echoing URLs.

## Keys, logs and software

Use AES-256-GCM with random unique 96-bit nonce per write, authentication tag and associated data binding installation, channel, field and key version. Store ciphertext, nonce and key ID separately from the mounted master key. Never reuse auth signing or HMAC keys. Rotation loads old and new keys, writes only under new, rewraps in batches, validates every record and retains old keys offline for backup lifetime. Fail closed on missing keys. [Cryptographic storage](https://cheatsheetseries.owasp.org/cheatsheets/Cryptographic_Storage_Cheat_Sheet.html)

Pino JSON allowlist includes request ID, action, actor ID where needed, response class, timing and safe codes. Drop cookies, bodies, email addresses, URL query and path secrets, authorization headers, SMTP transcripts, OAuth codes and upstream excerpts. Disable ORM parameter logging. Review error serializers and proxy logs with unique canary values. Local retention only. No analytics, external fonts, crash uploads, cloud licensing or update beacons.

Set CSP default-src self, object-src none, base-uri none and frame-ancestors none, exact connect-src, nosniff and no-referrer. Proxy terminates TLS and sets HSTS when HTTPS is enforced. Trust only configured proxy addresses, strip incoming forwarded headers at the edge and reconstruct from the verified peer. Hard-code allowed Host and canonical callback origin. [Fastify trustProxy](https://fastify.dev/docs/latest/Reference/Server/)

## Database and runtime isolation

|Role|Allowed|Denied|
|---|---|---|
|Bootstrap DBA|Create DB, owner and runtime roles once|Never passed to app or collector|
|Migrator|Own schemas, run reviewed DDL, create queue objects and assign grants|No standing runtime use or superuser dependency|
|App|CRUD on auth and app with restricted audit, watch writes, read catalog/ingest/facts, app-only jobs DML, constrained health function|Provider fact edits, general DDL or role changes|
|Collector|Read minimal watch projection, maintain catalog/ingest, write normalized facts and counter|auth, app, jobs, audit, rule recipients, other schemas or credentials|

Revoke PUBLIC create and unnecessary database TEMP, schema usage and function execute rights. Set default privileges by owner, fixed search_path, qualify objects and use parameterized SQL. Harden any privileged function with immutable search path and named grants. No untrusted schema on search path. Use narrowly scoped maintenance procedures for pruning, no shared owner DSN. Test negative grants after upgrades. [PostgreSQL schemas](https://www.postgresql.org/docs/17/ddl-schemas.html)

Non-root app and collector, no privileged mode or Docker socket, drop Linux capabilities, no-new-privileges, default seccomp, read-only filesystem, bounded tmpfs, CPU/memory/PID limits and pinned minimal patched images. Verify effective PostgreSQL process identity and writable data paths separately. Require locked dependency installs, approved build scripts, pinned Actions, secret and dependency scans, SBOMs and image signatures per [release process](../operations/README.md).

## Disclosure

Publish SECURITY.md, private GitHub vulnerability reporting and a tested monitored fallback contact before launch. State supported versions, encrypted contact option and safe reproduction expectations. Target acknowledgment in three business days and triage within seven. Contain exposures, revoke affected credentials, prepare private fix and regression tests, coordinate disclosure, issue advisory with versions and mitigations and publish signed patched artifacts. Track dates and corrective actions without disclosing user data.

### Collector enforcement and verification

The [collector checks](../../apps/collector/README.md) run offline. The worker reads endpoints only from validated, digest-approved bundled definitions. Every GET uses a new DNS resolution and a single TLS connection pinned to a checked address. The worker checks the certificate against the original hostname and verifies the peer before giving the socket to HTTP. It accepts identity or gzip encoding and limits both wire and expanded bodies to 2 MiB. The 20-second deadline covers resolution, connection and reading. Errors recorded in the database contain bounded reason codes. Keep deployment egress restrictions in place.

Migration 007 exposes only the interval floor through the read-only `ingest.policy` view. The collector retains read-only monitor access. Lease generation, mapping, expiry and enabled-monitor checks precede commits of validators and dimension changes. Runtime accounts cannot approve new destination files through the database.

### Feed handling

The collector uses a streaming XML parser with namespace checks, a maximum of 24 nested elements and a 64 KiB entry limit. DTDs, custom entity declarations and invalid UTF-8 invalidate the response. Parsers never follow embedded links. Generic feed text contributes only to change detection. The incident store uses generated titles, normalized state and stable identifiers. The [adapter tests](../../apps/collector/test/adapters.test.mjs) and [transaction tests](../../tests/integration/incidents.test.mjs) use synthetic data.

## Monitoring controls

Authenticated readers can search the catalog and view monitors. Operators can inspect health and change monitors. The server checks write origin, CSRF token, provider membership, selected pairs and retired dimensions. Creation keys are hashed and scoped to an actor. Updates and deletions require the current version. Audit records and monitoring periods commit with the edit. Background dashboard refreshes do not extend session inactivity deadlines.

Migration 008 restricts health transitions to the parameterless app.sweep_health() function. Its fixed search path and qualified relations keep callers from substituting objects. It derives subjects and timestamps from the database, serializes concurrent sweeps and emits only episode identifiers and subjects. The app role cannot write health episodes directly.

## History and alert processing

The read permission and enabled monitor scope apply to incident lists, details and revision history. A hidden record returns 404. Signed cursors include the actor, route, resource and filters. The timeline renders revision text as text nodes and opens the catalog HTTPS link without a referrer.

The collector supplies structured facts. The app matches rules using the saved revision and monitor period. Only the app reads encrypted channel settings. Queue messages carry a delivery UUID. The worker checks the current destination version, rule, monitor and pause state before opening credentials. A changed configuration suppresses the old intent. Only registered transports can receive decrypted settings. The adapter must respect its abort signal, validate its destination and return a bounded outcome. Response bodies, exception messages and credentials stay out of the attempt log.

Migration 010 preserves the restricted health writer and records the cause when the episode opens. The app and collector keep their separate database grants. Treat an ambiguous attempt as potentially accepted. Receivers should deduplicate on delivery ID.

## Destination and replay controls

The same [public address checks](../../packages/shared/src/network.mjs) protect collector and notification connections. Configuration validates the hostname and DNS answers before encryption. Each send resolves again, pins one approved address and verifies the peer and certificate against the intended service. Redirects are terminal. There is no private relay exception in this version. Restrict service egress at the host too.

Only administrators with recent authentication can write destination settings. Operators receive the label, protocol, state, configuration flag and version. Credentials, URLs, recipients and remote response bodies never appear in the read API. SMTP stores outcomes by numeric slot so retries can skip recipients already accepted or permanently refused. Test sends share a five-per-minute process limit. Replay keys are scoped to the actor and route. Audit entries contain internal IDs only.

The installation helper creates independent random credentials in an empty host directory. It runs without network access or a Docker socket. Mount only the specific role secret each service needs. PostgreSQL reads bootstrap passwords from separate files during cluster initialization. Treat the database host and directory owner as trusted.

## Restore, pilot and component evidence

Keep the dump encryption key, versioned channel keys and encrypted backup separately controlled. Verify archive authentication before restore. Use isolated storage, block egress, pause delivery and check role denials before reconnecting. The [private pilot](../operations/private-pilot.md) uses read-only aggregate SQL. Monitor choices, raw reports, credentials and volunteer records stay outside the checkout and CI.

JSON source definitions permit only fixed field paths and literal state maps. No dynamic code, URL extraction or inherited property lookup is allowed. Better Stack uses the approved public index with the shared unauthenticated transport. Treat incomplete inventories as invalid. Keep source approval independent of parser availability.

## Public incident feeds

Keep AWS and Azure public RSS separate from credentialed cloud health APIs. Require approval per definition and withhold AWS until source-specific rights are recorded. Treat GUIDs and free text as untrusted. Store digests, reject unexpected XML structures and never infer affected accounts or recovery from prose.

The [fixed tracker adapter](../providers/adapters.md#fixed-custom-protocol) permits only public GitHub repository issue paths and generated query parameters. It cannot load code from a definition, set authentication headers or follow publisher links. All pages use the standard HTTPS client, cancellation signal, origin lease and shared rolling request budget. Hold incomplete pages in memory and never renew freshness on partial success.

## Optional integrations

Keep [local mounts and HTML sources](../providers/adapters.md#exceptional-html-and-local-files) disabled unless independently reviewed. Mount only inert public definitions read-only. Keep permission records outside untrusted files and restrict collector egress even for allowlisted hosts. Use the [OIDC deployment controls](identity.md#configuring-the-oidc-code-flow) for pinned endpoints, secret handling, subject grants and local sign-in continuity.

## Reporting controls

Reports require a signed-in viewer. Restrict distribution of CSV files because they contain monitor names and dependency information. The exporter quotes text fields, doubles embedded quotes and prefixes spreadsheet formula triggers with an apostrophe, including triggers hidden behind whitespace. The API rejects malformed filters, enforces a 366-day limit and bounds concurrent calculations. The browser and server share one serializer.

### External deployment boundaries

Use the external Compose file only with a trusted CA file and the fixed verify-full connection format in the [installation guide](../installation/README.md). The migrator, app and collector mount distinct URLs. Never copy a database superuser URL to these files. Protect the CA against modification. Keep the app bound to loopback, restrict access to the reverse proxy and preserve the browser Origin. The app ignores forwarding headers for client identity. Disable proxy buffering for the event stream and keep connection and request logs free of cookies and authorization data.

## Qualification review (#89)

Local review on 2026-12-17 UTC covered 71 workspace tests, 39 PostgreSQL integration tests, the restore drill and seven Chromium tests. Reproduce with the locked workspace and CI Python dependencies using the application checks in [ci.yml](../../.github/workflows/ci.yml). The following map identifies negative checks and remaining evidence for the release owner.

|Threat|Negative checks exercised|Remaining evidence|
|---|---|---|
|Account takeover|Integration web and OIDC suites reject claim reuse, replay and identity collisions|Confirm owner recovery on candidate images|
|Authorization and exports|Web scope, ownership and revision failures, reports CSV formula escaping|Complete route and role coverage (#63)|
|Private network access|Collector policy denies mixed DNS, redirects, wrong peer and certificate, app transport rejects invalid endpoints|Deployment firewall and external integration checks|
|Parser and browser injection|Collector policy rejects oversized and overinflated responses, adapter tests exercise malformed inputs|Check rendered corpus on candidate browsers|
|Collector isolation|Storage grants and restore drill deny cross-role access|Verify mounts and grants on release images|
|Secret disclosure|Web tests check rejected bearer responses, encrypted channel storage, redacted configuration and audit output, ciphertext tamper rejection|Scan proxy and deployed service logs with synthetic data, finish Teams verification (#62)|
|Proxy and CSRF|Web tests cover forwarding headers, no-store responses and CSRF denial|Confirm external deployment settings (#65)|
|Supply chain and runtime|Release suites reject changed evidence, bad platforms and conflicting tags. Dependency and filesystem scans covered the checkout|Signed dual-platform image checks and live rehearsal (#87, #88)|
|Message replay and cost|Alert tests exercise duplicate suppression, expired leases, pause, expiry and burst limits|Review sustained queue age (#86)|
|Restore integrity|Isolated restore drill rejects tampering and verifies role denials|Repeat with release backup and recorded recovery time|

The integration runner filters combined Compose output during the test run. A synthetic credential marker causes failure and suppresses the matching line and subsequent output. The scanner test injects a marker to exercise this failure path. Keep raw logs private pending review. This filter cannot detect arbitrary secrets or inspect third-party logs.

GitHub's private vulnerability reporting setting was enabled at review time. The [security policy](../../SECURITY.md) directs reporters to the [private reporting form](https://github.com/statusrook/statusrook/security/advisories/new). No report was submitted. Confirm receipt with a coordinated private exercise before sign-off. No exceptions were accepted. Resolve outstanding findings privately or record an accountable owner, scope, mitigation and expiry for each accepted exception.
