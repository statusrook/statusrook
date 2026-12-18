# Test layout

For #85, `python .github/ci/catalog_freeze.py --check` binds the 101-provider inventory to the definitions, schema, approval manifest and review register; `python .github/ci/test_catalog_freeze.py` checks drift and refusal of beta-only stable promotion. For #88, the optional manual stable-workflow rehearsal runs release policy tests and `python tests/release/promotion.py` against a disposable loopback registry on Linux. It verifies both architectures and both tag pairs, interruption, conflict rejection and idempotent resume. See [qualification](../docs/operations/qualification.md#signed-content-and-promotion-87-88) for reproduction and Docker Desktop limits. No public registry credentials are used.

|Directory|Purpose|
|---|---|
|integration|Real PostgreSQL roles, queue, auth and API boundaries|
|providers|Adapter conformance and replay behavior|
|fixtures|Synthetic payloads only|
|e2e|Browser journeys and accessibility checks|
|upgrade|Migration interruption, recovery and historical snapshots|
|performance|Scheduler fairness, resource limits and soak tests|

Keep unit tests near the relevant source. Unit, integration and browser fixtures are deterministic and need no external service accounts. The separate live provider suite intentionally contacts public endpoints during builds and Application CI.

## Coverage, health and catalog verification

From the repository root with dependencies installed and Docker running, run `bash tests/integration/run.sh`. The PostgreSQL suite covers these cases.

- **#31** checks that 60 monitored minutes with 10 unknown and two overlapping disruptions yield 50 known, 20 impacted and 5 overlapping maintenance minutes. It checks scope selection, revalidation, expiry gaps and persisted history.
- **#32** simulates a 61-second-old heartbeat, concurrent sweeps and recovery. The app checks every 15 seconds against a 60-second threshold. A stale source retains its last reported impact while another provider stays operational.
- **#35** exercises filters, pagination, permissions, invalid pairs, creation retries, version conflicts and monitor periods against the API.

For #35, install Chromium with `pnpm exec playwright install chromium --only-shell` and run `pnpm exec playwright test tests/e2e/catalog.spec.mjs`. The browser tests use synthetic API responses at 360 and 1200 pixels to exercise shareable filters, clearing an empty search, disabled entries, keyboard focus, all-scope defaults, pair validation and submission.

See [pilot review](../docs/providers/pilot-review.md#offline-validation-for-33-and-34) for the offline checks and outstanding evidence for #33–34.

## Setup, overview and stream verification

Run `bash tests/integration/run.sh` for #36–38. The web tests restart the app after the SMTP skip, verify completion after monitor creation and check the public claim state. They compare the snapshot sequence with committed events, exercise cursor precedence over real HTTP and check reset, role filtering and session revocation.

Run `pnpm exec playwright test tests/e2e/catalog.spec.mjs` for the browser flow using a synthetic provider. The browser resumes at provider selection, opens an empty overview, displays current and stale impact alongside maintenance, loses REST connectivity with streaming disabled and recovers via polling. These fixtures do not require live providers.

## Timeline, rules and dispatch

- For #39, run `pnpm exec playwright test tests/e2e/catalog.spec.mjs` to check the narrow-screen timeline, local and UTC times, cancellation, overlap, unknown ends and plain-text rendering. Run `pnpm --filter @statusrook/collector test` for the parser checks.
- Run `bash tests/integration/run.sh` for #39–41. The web tests exercise ordered late updates and monitor removal. The alert suite forces an insert failure to check receipt rollback, evaluates overlapping rules concurrently and checks seed silence, recovery and source expiry.
- The same suite starts pg-boss against disposable PostgreSQL and uses an in-process receiver with an ephemeral keyring. It exercises lost enqueue, duplicate claims, a simulated crash after acceptance, retry limits, a shared cooldown, pause, changed eligibility, expiry and burst summaries. No publisher, mail server or webhook receives traffic.

## Notification transports and first installation

- For #42–43 run `pnpm --filter @statusrook/app test` with OpenSSL available. Local HTTPS and TLS mail receivers check raw signatures, retry IDs, redirect handling, partial recipient refusal, required TLS, certificate mismatch and header injection. They do not contact real recipients.
- For #44–45 run `bash tests/integration/run.sh` and `pnpm exec playwright test tests/e2e/catalog.spec.mjs`. These cover role separation, version changes, preview, isolated tests, persisted recipient outcomes, filters, concurrent replay, one audit entry and mobile keyboard controls.
- For #46 run `bash tests/images/first-run.sh` on a Docker host with Compose v2 and Python 3. It uses an empty Docker configuration, a fresh project, one temporary migration and no builds. It verifies three running services, no PostgreSQL host port and setup token generation. The test removes only its temporary project and volume. The release workflow passes the candidate digest pair through APP_IMAGE and COLLECTOR_IMAGE.

## Recovery, pilot and component adapters

- Run `bash tests/integration/run.sh` for #47, #48 and #50. It checks pilot data on a synthetic PostgreSQL instance, verifies catalog limitations through the API and runs the [encrypted restore drill](../docs/installation/README.md#rehearse-the-restore-offline). The final JSON line records counts, role denials and recovery time.
- For #48, run `node tests/integration/pilot.mjs` to check readiness. A nonzero result is expected with fewer than ten approvals. Only a [private deployment and volunteer review](../docs/operations/private-pilot.md) can supply pilot evidence.
- For #49–50 run `pnpm --filter @statusrook/collector test`. The synthetic component fixtures exercise strict YAML validation, unknown states, incomplete snapshots, stale third parties and cache revalidation without contacting providers.

## Public event adapters

Run `pnpm --filter @statusrook/collector test` for #51–53. Synthetic RSS fixtures exercise scope, updates, missing items and format drift. The public tracker fixtures cover the fixed endpoint, cancellation, duplicate pages, overflow, schema changes, explicit resolution and replay. No cloud or GitHub requests are made by these fixtures.

Run `bash tests/integration/run.sh` for the PostgreSQL check in `poll.test.mjs`. It verifies that empty AWS and Azure feeds leave incidents open, incomplete tracker pages preserve the prior baseline and replay consumes quota without duplicate events.

## Optional integrations

- For #54 and #55, run `pnpm --filter @statusrook/collector test`. The fixtures cover inert HTML, absent or duplicate selectors, permission validation, local namespace, links, size and count limits, read-only checks and exact hosts. With current runtime images selected by APP_IMAGE and COLLECTOR_IMAGE, run `bash tests/images/smoke.sh` to verify a real read-only mount with networking disabled.
- Run `bash tests/integration/run.sh` for HTML quarantine, reserved names and #56. The simulated issuer verifies the PKCE challenge against the exchanged verifier. PostgreSQL tests cover session creation, nonce, state, replay, issuer, audience, expiry, signature, signing key rotation, unknown subjects, email mismatch and disabled principals. No live identity provider is contacted.

## Identity administration and observed reports

- Run `bash tests/integration/run.sh` for #57–59. The synthetic issuer suite exercises administrator binding, duplicate and stale edits, replacement, session revocation, removal, audit entries and local reset during an outage. The restore drill verifies the updated migration history.
- Run `node --test tests/integration/reports.test.mjs` for the 60-minute reference case, disabled intervals, scope changes, event deduplication, maintenance overlap, range limits and spreadsheet formula escaping. The PostgreSQL web suite compares streamed CSV and JSON for the same UTC window.
- Run `pnpm exec playwright test tests/e2e/catalog.spec.mjs` for the admin controls and the mobile report flow. The latter checks that the downloaded CSV preserves the displayed totals without repeating the request.

### Chat, token and cleanup checks

Run `node --test apps/app/test/transports.test.mjs` with Node 24 and OpenSSL. The local TLS receiver exercises Slack escaping and rejection, Discord wait confirmation and throttling, and Teams signed query preservation and card structure. No vendor credentials are required. For Teams also follow the [authorized workflow verification](../docs/architecture/notifications.md#chat-destinations) before closing #62.

Run `bash tests/integration/run.sh` with Docker. The alerts suite checks independent channel cooldowns and retention of pending attempts. The web suite checks token ownership, scope boundaries, expiry, replay without redisclosing a secret, revocation, pagination and rollback followed by a successful cleanup retry.

### External deployment and first-release rehearsal

Select the two local candidate images in APP_IMAGE and COLLECTOR_IMAGE. Run `pnpm run test:external-db` to create an isolated PostgreSQL 17 server outside the application Compose project. The fixture verifies migration, runtime health, TLS, rejection of a wrong certificate name, restricted collector access and a fresh connection after terminating a test session. Run `bash tests/integration/run.sh` for the loopback HTTP proxy test, including Last-Event-ID replay, untrusted forwarded headers and revocation on a live stream.

Run `pnpm run test:upgrade` for a disposable upgrade and restore from the frozen migration 11 fixture. Run `python3 .github/ci/test_release.py` to test anonymous pull coverage and rejection of missing platform provenance or incomplete SBOMs with mocked registry calls. See [the provider review](../docs/providers/stable-review.md) for network-free B01–B03 checks.

### B04–B07 provider qualification

Follow the [offline review procedure](../docs/providers/b04-b07.md#reproduce-the-offline-checks). The collector suite uses synthetic summaries only. The Python tests exercise a full day of synthetic timestamps and reject missing baselines, extra fields, wrong sources, short windows and invalid spacing. Never use synthetic logs as live acceptance evidence.

### B08–B11 provider qualification

Follow the [mixed-feed checks](../docs/providers/b08-b11.md#reproduce-the-checks) for the 19 primary drafts and the B19 reserve. Railway is represented by a blocked record. The observation tests exercise both five-minute and fifteen-minute budgets using synthetic timestamps. Live provider checks now run in Application CI and on root builds, following the maintainer request. See the [provider testing guide](../docs/providers/adding-providers.md).

### Provider validation and live build checks

Run pnpm test:providers for deterministic verifier tests and pnpm test:providers:live to probe every runtime provider. Root builds and Application CI run the live suite. A provider failure makes the build fail. The [provider guide](../docs/providers/adding-providers.md) documents configuration, output and request limits.

### API and retention (#63 and #64)

Run `bash tests/integration/run.sh` with Docker and Python 3. The web and configured OIDC suites require successful coverage of every OpenAPI operation. They validate JSON input and output examples, error envelopes, required headers, role denials, secret-free retry, scoped cursors and conditional writes. The storage suite checks an interrupted sweep, replay reset, bounded backlog draining, restricted execution, history protection and migration from an earlier schema. Tests use disposable databases and synthetic credentials only.

### Installed-instance smoke check (#89 and #92)

Use `node tests/acceptance/installed.mjs` with Node 24, the locked dependencies and Playwright Chromium installed. This opt-in check targets a trusted test installation over HTTPS. Set STATUSROOK_TEST_CREDENTIALS to an owner-only JSON file outside the checkout containing `url`, `email` and `password` for its administrator. For a local CA, set STATUSROOK_TEST_CA to the root certificate path. The readiness request verifies that CA and hostname before the browser uses a temporary certificate exception. No system trust settings change.

The check signs in and out, verifies secure cookies, cache controls, unauthenticated denial, CSRF denial and live SSE through the installed proxy, loads all 101 providers, searches Cloudflare, checks 320 and 1200 pixel layouts and opens the scope and destination editors. On a fresh instance it skips SMTP, enables a Cloudflare monitor, handles the onboarding redirect and checks pause/resume. It leaves that monitor enabled for manual review. Existing Cloudflare monitors are left untouched. Run only against test data.

This check neither configures a destination nor sends an external alert. Complete the [human first-alert walkthrough](../docs/operations/support.md#fresh-tester-record-for-92) separately. Keep the credentials file and screenshots outside the checkout. Exceptions redact the supplied email and password, but treat all test logs as private until reviewed.

### Bundled database dependency gate (#89)

Run `python .github/ci/test_postgres.py` for negative classification cases, then `python .github/ci/postgres.py` with Docker, Buildx, Trivy and the hashed Python CI dependencies installed. It scans both architectures of the pinned database. OS findings and unassessed Go findings fail. Known Go-version matches pass only when a fresh pinned govulncheck binary-symbol analysis identifies no affected symbol for every matched advisory. It creates and removes inspection-only containers, never starts a database, and mounts only the public gosu binary into the analyzer. See [the assessment and limits](../docs/security/database-dependencies.md). Stable verification uses `--compose evidence/docker-compose.yml` after signature and file-hash verification.

### Browser container checks

Run `bash tests/e2e/run.sh --reporter=line` from the repository root for Chromium, or add `--browser=all --workers=3` for all three engines. The wrapper uses the pinned Playwright image, no network, read-only source/dependency mounts and temporary container output. Application checks, main runtime checks and beta acceptance use this same wrapper, so they do not depend on a browser download or runner browser cache. Native `pnpm test:e2e` remains available with locally installed Playwright browsers.

### Request budgets and database scan platform selection

Run `node --test apps/app/test/rate-limits.test.mjs` for expiry/capacity and pre-authentication peer denials. `bash tests/integration/run.sh` includes default 120-read/30-write windows with real sessions, a read token and concurrent requests. Bulk functional fixtures deliberately use higher internal actor budgets so endpoint coverage is separate from quota testing. Runtime startup does not accept those overrides from environment or HTTP.

The database scanner resolves separate child digests before pulling AMD64 and ARM64. This works with Docker’s classic image store, which cannot attach two platform images to one immutable index reference. The Python tests reject missing, duplicate or invalid platform descriptors.
