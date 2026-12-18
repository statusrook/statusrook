# Operating and troubleshooting a test instance

Start with the [first alert walkthrough](../../README.md#send-your-first-test-alert). Use a private test instance, an authorized destination and synthetic data. Keep credentials and production incident data out of support requests.

|Symptom|Next check|
|---|---|
|Setup token fails|Confirm the configured HTTPS origin. On an unclaimed instance, generate a fresh token from the trusted host as described in [installation](../installation/README.md).|
|Provider list is empty|This beta includes 101 provider configurations. Check the collector heartbeat and migration status, then inspect catalog validation errors. Confirm that both images are from the intended revision.|
|Notifications is missing|Sign in as an operator or administrator. Adding a destination requires an administrator.|
|Test stays queued|Check **Health** for queue age and **Settings** for paused delivery. The host can enforce a pause. Confirm the intended destination before resuming.|
|Destination changes are declined|Use an administrator account and sign out/in to refresh the five-minute authentication window. Destination reads stay redacted.|
|Delivery fails|Check the history reason code, destination status, allowed outbound DNS and TLS connectivity. Check that the webhook is still valid. Avoid resending an uncertain delivery until you check the receiving channel.|
|Data is stale|Inspect the collector heartbeat, last validation and next retry. Treat stale data as unknown until a successful refresh.|

## Recovery and disconnected operation

To recover a local administrator account, obtain its UUID from trusted records. On the host run `docker compose exec app node apps/app/src/cli/host.mjs reset-admin USER_UUID`, substituting that UUID. Enter the one-use token through **Set or reset a passphrase** on the sign-in page. Keep the terminal private. If the application cannot start, check `docker compose ps -a` and the migration exit status first.

Before upgrades, keep an encrypted PostgreSQL backup, both image digests and a separately protected copy of the matching secrets and keyring. For rollback, restore into an isolated database with outbound access blocked and `DELIVERY_PAUSED=true`. Verify the matching image pair, account recovery, historical records and decryption before switching traffic. Preserve the original database. Follow the [backup and restore procedure](../installation/README.md#backups-and-recovery).

For disconnected startup, transfer the reviewed Compose files and all pinned images, including PostgreSQL, using your approved offline process. Verify the image references with `docker compose config --images` and `docker image inspect` on the target. With secrets provisioned and the local TLS origin reachable, use `docker compose up -d --no-build --pull never --wait`. Keep delivery paused until connectivity returns and queued work has been reviewed. Local sign-in and stored history need the app and database. External identity, polling and remote notifications need their upstream services.

## API, support and contribution

Start with the [REST contract](../api/README.md) and [OpenAPI document](../api/openapi.json). For an authenticated same-origin read use `GET /api/v1/overview`. Verify endpoint availability and permissions against the installed revision. Never put credentials in a URL.

For a [public bug report](https://github.com/statusrook/statusrook/issues/new), include the revision, platform, browser, sanitized reproduction steps, expected and observed results and a safe error code. Remove tokens, destination URLs, database details, private names and message bodies. Use [private security reporting](../../SECURITY.md) for vulnerabilities. See [contributing](../../CONTRIBUTING.md), [provider review](../providers/README.md) and [licenses](../../README.md#licensing) before submitting changes.

## Fresh tester record for #92

Ask someone unfamiliar with the project to start at the README on a clean host without coaching. Record revision, architecture, prerequisites, elapsed time, first confusing step, whether the synthetic alert arrived exactly once and whether they could locate recovery and reporting instructions. Record a blocked result if the destination cannot be tested. Keep identifying details private. The automated Mac installation and browser walkthrough passed on revision `77db4e2` on 2026-12-17 UTC, as recorded in [Mac qualification](mac-beta-qualification.md). External delivery was not exercised by that automation. On 2026-12-18 UTC the maintainer reported the requested manual checks complete and approved proceeding. The [qualification record](mac-beta-qualification.md#human-and-release-sign-off) preserves that sign-off. Detailed destination/browser/timing evidence was not supplied, and automated transport fixtures are not external delivery evidence.

Use this checklist for the human result. Post only the sanitized outcome in #92.

- Revision, OS/architecture, browser and whether the tester started from the README.
- Prerequisites and installation/claim result, elapsed time and any confusing step.
- Destination type, test delivery state and whether exactly one synthetic alert arrived in the intended channel. Omit the webhook, recipients and message contents.
- Whether recovery, disconnected operation, API, contribution, licenses and private reporting instructions were easy to find.
- Any failed step and a safe reproduction, or a clear pass with UTC time.
