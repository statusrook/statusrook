# Mac beta qualification, 2026-12-17

Reviewed source revision `77db4e2d589918e6acad65dc59ea9ec56db5a374` for #86, #89 and #92. This is beta evidence. Stable catalog freeze, live vendor-specific acceptance and stable publication retain their separate gates.

|Issue|Result|
|---|---|
|#86 resource and reliability|One-hour baseline passed, 3600 seconds with 250 simulated sources and ten readers. API/UI/first-attempt p95 64.3/2873.2/4735.7 ms. The maintainer waived the 24-hour test.|
|#89 security review|Negative tests, canary checks, runtime isolation and private reporting route review passed. Database dependency findings were resolved with an Alpine base and binary analysis. No security exceptions accepted.|
|#92 public docs|Installation pins and current feature documentation corrected. Fresh automated install and installed browser walkthrough passed. Maintainer reported the requested manual checks complete and approved proceeding, recorded 2026-12-18 UTC. See the sign-off below.|

## Host and runtime

The host is an Apple M1 Max with 32 GiB RAM, running macOS 27.0.1 build 26A434, ARM64. Node is 24.24.0, pnpm 10.28.0 and Playwright 1.63.0. Docker's ARM64 VM reports ten CPUs and 8,321,515,520 bytes of memory. The load-test PostgreSQL 17 container is limited to two CPUs and 1 GiB. App and driver run natively on the Mac. The hour-long baseline uses the original Debian PostgreSQL image from the source revision. The patched Alpine database was measured separately in the regression smoke run below. Other application, image and test workloads shared the host during this run.

The persistent manual-test deployment uses local runtime builds from the reviewed source, separate PostgreSQL storage and an HTTPS proxy. The proxy publishes HTTPS on `0.0.0.0:8443` and an HTTP redirect on `0.0.0.0:8080`. The app and database have no published ports. The canonical origin uses the host's LAN address. The local CA was not installed into system trust. Credentials, keys, addresses and screenshots remain in the private installation directory outside the checkout.

App and collector run as UID/GID 65532 with read-only root filesystems, all capabilities dropped and no-new-privileges. The app mounts only its DB URL, signing secret and channel keyring. The collector mounts only its own DB URL. PostgreSQL has writable persistent storage and bootstrap role secrets. The patched Nginx 1.30.9 proxy runs as UID/GID 65532 with a read-only configuration and certificate/key mount, plus a bounded temporary filesystem. Its private local image uses pinned Alpine 3.25 plus the distribution nginx package and has zero HIGH/CRITICAL findings. It replaces the earlier Caddy image, whose dependency scan did not pass. No system CA trust was installed. The new test leaf certificate lasts 90 days. No container has a Docker socket mount.

## Passing checks

|Check|Result|
|---|---|
|Workspace type checks and tests|237 tests, zero failures|
|Provider verifier tests|6 passed|
|Live public providers|101 providers passed, plus catalog-presence assertion, 102 tests total|
|PostgreSQL integration and negative cases|42 passed, all contract operations exercised, canary log filter clean|
|Browser fixture journeys|51 passed across Chromium, Firefox and WebKit, network-isolated Linux container|
|Real installed Mac browser|HTTPS readiness, login/logout, secure HttpOnly session cookie, no-store responses, anonymous and CSRF denial, 101 providers, search, 320/1200 pixel layouts, editors and live SSE through Nginx passed|
|Fresh installed browser fixture|Same installed check passed from SMTP onboarding through initial Cloudflare creation, overview redirect and pause/resume. Disposable stack removed|
|Runtime image checks|Non-root, read-only smoke, secret isolation, setup replay denial and collector heartbeat passed|
|External database|TLS, wrong certificate-name denial, role isolation and reconnection passed|
|Upgrade and rollback|Frozen schema 11 upgrade and isolated rollback passed|
|Encrypted restore|13 migration records, one settings row and one channel preserved, tamper rejected, decryption succeeded, two role denials passed. Recovery 2,844 ms|
|Dependency audit|No known vulnerabilities reported by pnpm audit|
|Source secret scan|Trivy 0.77.0, zero findings|
|Local image vulnerability scans|Trivy 0.77.0, zero HIGH/CRITICAL findings in app or collector, no ignored findings|
|Deployed log scan|Ten generated password, URL and key values plus canary prefix checked, zero matches|
|Contracts and release policy|4 contract tests, 5 database-scan negative tests, 8 release tests, 13 qualification tests and 3 observation tests passed. Provider manifest and REUSE checks passed|
|Patched database|PostgreSQL 17.12 on pinned Alpine, zero OS HIGH/CRITICAL findings on AMD64/ARM64. All 31 Go-version findings per platform were matched to current Go advisories with no affected symbols in gosu. No blanket ignores|
|Patched-base regression|42 integration tests, restore, image/first-run, external TLS, upgrade/rollback, ARM64 feasibility and development watch/secret-isolation checks passed again|

The [threat/control map](../security/README.md#qualification-review-89) identifies the negative test suites and operational owners. Local image scans cover ARM64 builds. The [published staging run](https://github.com/statusrook/statusrook/actions/runs/50175462437) independently passed builds/scans and exact-pair acceptance on native AMD64 and ARM64, then signing and publication. Its Linux scanner version is pinned separately in CI.

The repository environment example now pins that run's immutable pair.

|Service|Published staging index|
|---|---|
|App|`sha256:316b8b930fe3646f46432bd1ec719a70f2eb264edb032b1fc46c3b4286029404`|
|Collector|`sha256:bd1de36a33d161c32358a04772bbf41de31df97ee6b25c82da1b4c38176cb3d3`|

Anonymous registry reads reproduced both index digests and their AMD64/ARM64 descriptors against the publication artifact. All artifact file hashes matched its candidate record. Anonymous bundled first-run passed using the new environment pins. Local manual-test builds and registry indexes are recorded separately because their build/provenance bytes differ. The older publication bundle retains Debian PostgreSQL. Use the updated Compose/initializer together for the Alpine installation; do not mix bundle provisioning files.

## Database and proxy follow-up

The original Debian database scan found vulnerable system libraries, including libxml2 linked to PostgreSQL. The new pin is `postgres:17-alpine@sha256:84962f84a57fd2e6333de040999ad81cb6497e10bbf428579955fec06c5db325`. The initializer now owns bootstrap password files as UID/GID 70. Both architectures have zero OS HIGH/CRITICAL findings with Trivy 0.77.0. The gosu executable still carries Go 1.24.6 version metadata. Each of its 31 scanner advisories was matched against govulncheck 1.11.0 binary-symbol analysis, with no affected symbol found. [Per-platform evidence](evidence/postgres-2026-12-17.jsonl) preserves executable hashes, advisory IDs and Go database timestamp. See the [classification boundary](../security/database-dependencies.md).

The new CI gate repeats that analysis on every Application run and weekly rescan. Stable verification scans the PostgreSQL reference from the verified signed bundle before approval. Any OS finding, other binary/package, unknown advisory, present affected symbol or failed scan blocks the gate. The earlier staging bundle must be replaced by a newly qualified beta before this stable gate can pass.

For the live Mac conversion, app/collector writes were stopped, the database was dumped and encrypted with AES-256-GCM, and an authenticated logical restore populated a new Alpine volume. Counts matched for one account, one monitor, no destinations, 13 migration records and one settings row. The keyring and signing material were preserved. Migration verification applied zero new migrations. The old volume, original provisioning files and encrypted backup remain private for rollback. The patched instance passed installed-browser and SSE checks with the original login.

The [65-second patched-base regression](evidence/mac-alpine-smoke-2026-12-17.jsonl) passed at 250 simulated sources and ten readers. API p95/p99 were 136.8/198.7 ms, UI 3,162.2/3,162.2 ms, and first attempt 4,954/4,954 ms. Queue-to-lease p95 was 36.6 ms, peak app/driver RSS 366 MiB and database size 12,408,499 bytes. This short regression ran alongside the original hour baseline and other tests. It is not another one-hour result or a minimum production sizing claim.

## Reproduce the checks

From a clean reviewed checkout, install the pinned Node/pnpm tools, locked workspace dependencies and the hashed CI Python requirements. Build both runtime targets with the source revision as STATUSROOK_REVISION. Set APP_IMAGE and COLLECTOR_IMAGE to the resulting local references for the image fixtures. Keep all fixture credentials outside the checkout.

```sh
set -eu
for task in lint typecheck test; do pnpm -r --if-present run "$task"; done
pnpm test:providers
pnpm test:providers:live
bash tests/integration/run.sh
bash tests/images/smoke.sh
bash tests/images/integration.sh
bash tests/images/external-db.sh
bash tests/upgrade/rehearse.sh
bash tests/images/first-run.sh
python .github/ci/contracts.py
python .github/ci/test_contracts.py
python .github/ci/test_postgres.py
python .github/ci/postgres.py
python .github/ci/test_release.py
python .github/ci/test_qualification.py
python tests/providers/test_observations.py
node tests/providers/provider-manifest.mjs --check
reuse lint
pnpm audit --audit-level high
```

The workflow's pinned Playwright container runs all three engines with no network. On a Mac with Chromium installed, run the opt-in [installed-instance check](../../tests/acceptance/installed.mjs) with STATUSROOK_TEST_CREDENTIALS pointing to an owner-only JSON file outside the checkout and STATUSROOK_TEST_CA pointing to the local root certificate when applicable. See [test instructions](../../tests/README.md#installed-instance-smoke-check-89-and-92). This may complete SMTP onboarding and leaves a new Cloudflare monitor enabled. It does not modify existing Cloudflare monitors or send an external message.

For the load run, use `bash tests/performance/run.sh hour` on an awake host and retain its exit status and JSON lines. See [measurement definitions and thresholds](qualification.md#load-and-resource-measurements-86). The [hour checkpoints](evidence/mac-hour-2026-12-17.jsonl) include the successful final record. Only that final record establishes the hour pass. The simulated receiver does not measure upstream or vendor delivery latency.

## Human and release sign-off

The application remains running. On 2026-12-18 UTC the maintainer reported, “Manual checks complete. Good to go, approved,” in response to the requested manual walkthrough and first-alert verification. This records the maintainer’s beta acceptance for #92. Destination type, receiving-channel details, browser, elapsed time and delivery telemetry were not supplied or independently captured. Automated checks did not send an external alert. The [fresh tester checklist](support.md#fresh-tester-record-for-92) remains available for repeat installations.

The private reporting setting is enabled and its URL reaches GitHub's authenticated reporting boundary. No report was submitted. No receipt or maintainer response-time claim is made.

Automated checks, the hour baseline and maintainer manual approval are recorded. The maintainer approved opening the PR to main. A push to main publishes beta after its gates. Only the separately approved manual stable workflow publishes version tags and latest.

## PR #122 CI follow-up, 2026-12-18

GitHub’s classic Docker image store rejected the second architecture pull under the same index reference. The scanner now resolves and validates distinct AMD64/ARM64 child digests before pull, scan and binary inspection. Both scans passed locally, and six negative classification/platform tests passed.

CodeQL also identified API routes without a general request limiter. The app now applies pre-authentication peer limits and the documented per-user read/write budgets, including shared session/token identity and safe Retry-After responses. Three new unit cases and a database-backed quota case passed, bringing workspace tests to 240 and integration tests to 43. The encrypted restore drill still passed. The historical hour baseline above remains attributed to its original source; it is not a measurement of the new limiter.
