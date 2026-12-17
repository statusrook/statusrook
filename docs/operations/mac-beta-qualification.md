# Mac beta qualification, 2026-12-17

Reviewed source revision `77db4e2d589918e6acad65dc59ea9ec56db5a374` for #86, #89 and #92. This is beta evidence. Stable catalog freeze, live vendor-specific acceptance and stable publication retain their separate gates.

|Issue|Result|
|---|---|
|#86 resource and reliability|One-hour test started at 22:46 UTC with 250 simulated sources and ten readers. Final result pending. The maintainer waived the 24-hour test.|
|#89 security review|Negative tests, canary checks, runtime isolation and private reporting route review passed. No security exceptions accepted.|
|#92 public docs|Installation pins and current feature documentation corrected. Fresh automated install and installed browser walkthrough passed. Fresh human walkthrough and actual first-alert receipt pending.|

## Host and runtime

The host is an Apple M1 Max with 32 GiB RAM, running macOS 27.0.1 build 26A434, ARM64. Node is 24.24.0, pnpm 10.28.0 and Playwright 1.63.0. Docker's ARM64 VM reports ten CPUs and 8,321,515,520 bytes of memory. The load-test PostgreSQL 17 container is limited to two CPUs and 1 GiB. App and driver run natively on the Mac. Other application, image and test workloads shared the host during this run.

The persistent manual-test deployment uses local runtime builds from the reviewed source, separate PostgreSQL storage and an HTTPS proxy. The proxy publishes HTTPS on `0.0.0.0:8443` and an HTTP redirect on `0.0.0.0:8080`. The app and database have no published ports. The canonical origin uses the host's LAN address. The local CA was not installed into system trust. Credentials, keys, addresses and screenshots remain in the private installation directory outside the checkout.

App and collector run as UID/GID 65532 with read-only root filesystems, all capabilities dropped and no-new-privileges. The app mounts only its DB URL, signing secret and channel keyring. The collector mounts only its own DB URL. PostgreSQL has writable persistent storage and bootstrap role secrets. The proxy has writable certificate/config volumes. No container has a Docker socket mount.

## Passing checks

|Check|Result|
|---|---|
|Workspace type checks and tests|237 tests, zero failures|
|Provider verifier tests|6 passed|
|Live public providers|101 providers passed, plus catalog-presence assertion, 102 tests total|
|PostgreSQL integration and negative cases|42 passed, all contract operations exercised, canary log filter clean|
|Browser fixture journeys|51 passed across Chromium, Firefox and WebKit, network-isolated Linux container|
|Real installed Mac browser|HTTPS readiness, login/logout, secure HttpOnly session cookie, no-store responses, anonymous and CSRF denial, 101 providers, search, 320/1200 pixel layouts and editors passed|
|Fresh installed browser fixture|Same installed check passed from SMTP onboarding through initial Cloudflare creation, overview redirect and pause/resume. Disposable stack removed|
|Runtime image checks|Non-root, read-only smoke, secret isolation, setup replay denial and collector heartbeat passed|
|External database|TLS, wrong certificate-name denial, role isolation and reconnection passed|
|Upgrade and rollback|Frozen schema 11 upgrade and isolated rollback passed|
|Encrypted restore|13 migration records, one settings row and one channel preserved, tamper rejected, decryption succeeded, two role denials passed. Recovery 2,844 ms|
|Dependency audit|No known vulnerabilities reported by pnpm audit|
|Source secret scan|Trivy 0.74.0, zero findings|
|Local image vulnerability scans|Trivy 0.74.0, zero HIGH/CRITICAL findings in app or collector, no ignored findings|
|Deployed log scan|Ten generated password, URL and key values plus canary prefix checked, zero matches|
|Contracts and release policy|4 contract tests, 8 release tests, 13 qualification tests and 3 observation tests passed. Provider manifest and REUSE checks passed|

The [threat/control map](../security/README.md#qualification-review-89) identifies the negative test suites and operational owners. Local image scans cover ARM64 builds. The [published staging run](https://github.com/statusrook/statusrook/actions/runs/50175462437) independently passed builds/scans and exact-pair acceptance on native AMD64 and ARM64, then signing and publication. Its Linux scanner version is pinned separately in CI.

The repository environment example now pins that run's immutable pair.

|Service|Published staging index|
|---|---|
|App|`sha256:316b8b930fe3646f46432bd1ec719a70f2eb264edb032b1fc46c3b4286029404`|
|Collector|`sha256:bd1de36a33d161c32358a04772bbf41de31df97ee6b25c82da1b4c38176cb3d3`|

Anonymous registry reads reproduced both index digests and their AMD64/ARM64 descriptors against the publication artifact. All artifact file hashes matched its candidate record. Anonymous bundled first-run passed using the new environment pins. Local manual-test builds and registry indexes are recorded separately because their build/provenance bytes differ.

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
python .github/ci/test_release.py
python .github/ci/test_qualification.py
python tests/providers/test_observations.py
node tests/providers/provider-manifest.mjs --check
reuse lint
pnpm audit --audit-level high
```

The workflow's pinned Playwright container runs all three engines with no network. On a Mac with Chromium installed, run the opt-in [installed-instance check](../../tests/acceptance/installed.mjs) with STATUSROOK_TEST_CREDENTIALS pointing to an owner-only JSON file outside the checkout and STATUSROOK_TEST_CA pointing to the local root certificate when applicable. See [test instructions](../../tests/README.md#installed-instance-smoke-check-89-and-92). This may complete SMTP onboarding and leaves a new Cloudflare monitor enabled. It does not modify existing Cloudflare monitors or send an external message.

For the load run, use `bash tests/performance/run.sh hour` on an awake host and retain its exit status and JSON lines. See [measurement definitions and thresholds](qualification.md#load-and-resource-measurements-86). The first-minute checkpoint is preliminary. Record the successful final checkpoint before closing #86. The simulated receiver does not measure upstream or vendor delivery latency.

## Human and release sign-off

The application remains running for manual review. Complete the [fresh tester checklist](support.md#fresh-tester-record-for-92), including real synthetic alert receipt in an authorized test destination. No webhook or mail credential was supplied during the automated check, so external receipt remains unverified. Do not infer it from simulated transport success.

The private reporting setting is enabled and its URL reaches GitHub's authenticated reporting boundary. No report was submitted. No receipt or maintainer response-time claim is made.

A PR to main waits for automated checks, the load result and the maintainer's manual verification. A push to main publishes beta after its gates. Only the separately approved manual stable workflow publishes version tags and latest.
