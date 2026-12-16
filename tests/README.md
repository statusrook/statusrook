# Test layout

|Directory|Purpose|
|---|---|
|integration|Real PostgreSQL roles, queue, auth and API boundaries|
|providers|Adapter conformance and replay behavior|
|fixtures|Synthetic payloads only|
|e2e|Browser journeys and accessibility checks|
|upgrade|Migration interruption, recovery and historical snapshots|
|performance|Scheduler fairness, resource limits and soak tests|

Keep unit tests near the relevant source. Pull-request checks must not require external service accounts or contact live providers.

## Coverage, health and catalog verification

From the repository root with dependencies installed and Docker running, run `bash tests/integration/run.sh`. The PostgreSQL suite covers these cases.

- **#31** checks that 60 monitored minutes with 10 unknown and two overlapping disruptions yield 50 known, 20 impacted and 5 overlapping maintenance minutes. It checks scope selection, revalidation, expiry gaps and persisted history.
- **#32** simulates a 61-second-old heartbeat, concurrent sweeps and recovery. The app checks every 15 seconds against a 60-second threshold. A stale source retains its last reported impact while another provider stays operational.
- **#35** exercises filters, pagination, permissions, invalid pairs, creation retries, version conflicts and monitor periods against the API.

For #35, install Chromium with `pnpm exec playwright install chromium --only-shell` and run `pnpm exec playwright test tests/e2e/catalog.spec.mjs`. The browser tests use synthetic API responses at 360 and 1200 pixels to exercise shareable filters, clearing an empty search, disabled entries, keyboard focus, all-scope defaults, pair validation and submission.

See [pilot review](../docs/providers/pilot-review.md#offline-validation-for-33-and-34) for the offline checks and outstanding evidence for #33–34.
