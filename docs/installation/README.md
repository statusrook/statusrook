# First installation with Docker Compose

The bundled installation runs the app, collector and PostgreSQL 17. One temporary container applies database migrations. Only the app binds a host port, on loopback. Use Docker Engine and Compose v2 with Linux AMD64 or ARM64 containers. A public pull needs no Docker Hub login, local build or website checkout. [Docker Hub rate limits](https://docs.docker.com/docker-hub/usage/pulls/) may apply.

Use a verified release bundle containing `docker-compose.yml`, `init-roles.sql`, `init-secrets.mjs` and the environment example. Keep the Compose file and initializer together from the same reviewed source or release bundle. The updated source uses Alpine PostgreSQL; the older staging bundle from the run below still contains Debian PostgreSQL and needs the migration procedure below before conversion. The repository example pins **staging revision 77db4e2** for installation testing, including the 101-provider browser and notification editor. The [publication run](https://github.com/statusrook/statusrook/actions/runs/50175462437) passed the exact image pair on native AMD64 and ARM64. Published candidate bundles substitute their own image digests. Do not deploy staging as a stable release. For release verification see the [workflow guide](../../.github/WORKFLOWS.md).

## Start a new bundled instance

1. In an empty installation directory, copy the environment example to `.env` without overwriting existing settings. In a repository checkout use `.env.example`. In a candidate bundle use `env.example`. Set `PUBLIC_URL` to the exact HTTPS origin without a trailing slash. Configure your reverse proxy for loopback port 8080 or your chosen `APP_PORT`. Disable caching and buffering for the event stream, preserve Last-Event-ID and set the proxy read timeout to at least 75 seconds.
2. Confirm the digests match the verified manifest. Exported shell variables take precedence over `.env`. Check for stale image overrides. The following initialization uses a network-isolated app container with only the fresh secret directory mounted. The running app, collector and migrator use their non-root image user.

```sh
set -eu
umask 077
chmod 0644 init-roles.sql
mkdir -p secrets
mkdir secrets/production
docker compose --env-file .env config --quiet
docker compose --env-file .env pull
image=$(docker compose --env-file .env config --images | grep '^statusrook/app@sha256:' | sort -u)
docker run -i --rm --pull never --network none --read-only --user 0 \
  --cap-drop ALL --cap-add CHOWN --cap-add DAC_OVERRIDE -v "$PWD/secrets/production:/output" \
  "$image" node --input-type=module - < init-secrets.mjs
docker compose --env-file .env up -d --no-build --wait --wait-timeout 120
docker compose --env-file .env ps -a
```

3. Confirm that migrate exited with code 0 and the three other services are healthy. PostgreSQL uses the internal data network and the named `pgdata` volume at `/var/lib/postgresql/data`. The app and collector also have outbound access. Restrict outbound destinations with the [host egress policy](../security/README.md#outbound-policy).
4. From a trusted terminal run `docker compose exec app node apps/app/src/cli/host.mjs setup-token`. Use the one-use token at the configured HTTPS origin. Sign in, confirm the zone, skip SMTP and choose a provider. The beta catalog contains 101 providers. Selecting one creates monitoring work using its bundled JSON configuration.

The offline initializer uses DAC_OVERRIDE to access the private host directory on Linux and CHOWN to assign each file to its service. The initializer refuses to overwrite existing secrets. Passwords are independently generated and written with mode 0600 for the pinned Alpine PostgreSQL image user (70) or the runtime user (65532). Only the public SQL script needs mode 0644. For manual provisioning use the same file names, owners and encodings in [init-secrets.mjs](../../init-secrets.mjs). Preserve the password and matching URL for each role. The PostgreSQL entrypoint executes [init-roles.sql](../../init-roles.sql) only on first creation. Replacing a password file does not change an existing database login.

Back up the database with pg_dump and store the keyring and other configuration secrets separately. Never discard an existing volume to address a startup error. Inspect migration logs, verify mounted file ownership and restore the matching credentials. Use `DELIVERY_PAUSED=true` during recovery. Set both verified image digests together when upgrading. External PostgreSQL TLS, role isolation, upgrade and isolated restore have automated fixtures. Repeat recovery drills against your own backups before relying on them.

### Patched Alpine PostgreSQL dependency

The bundled PostgreSQL 17.12 dependency uses the [qualified StatusRook image](../security/database-dependencies.md) with Alpine's BusyBox 1.38.0-r13 fixes. Its PostgreSQL engine, libc, entrypoint, UID/GID 70 and data layout remain identical to the earlier Alpine pin. Existing Alpine PostgreSQL 17 installations can use the updated pinned image with the same volume and secrets after taking a normal backup. No SQL migration is introduced by this package remediation. Keep the previous configuration and backup available for recovery. Follow the separate restore procedure below when moving from a Debian-based database.

### Existing Debian-based beta databases

The bundled PostgreSQL 17 image now uses Alpine to remove vulnerable Debian libraries. Its PostgreSQL user is UID/GID 70. Do not mount an existing Debian-created database volume into this image or change existing secret ownership in place. Preserve the old Compose file, image and volume. Pause sends, stop app/collector writes, take an encrypted logical backup with the matching old client and restore into a new empty Alpine PostgreSQL 17 volume with the same role credentials. Recreate roles first, then restore with `pg_restore --exit-on-error --single-transaction`. Rebuilding indexes through logical restore also avoids carrying indexes across libc/locale implementations. Verify counts, roles, account access, history and keyring decryption before switching the app. Keep the previous volume for rollback. Never run both collectors against live traffic.

Fresh installations use the updated initializer and need no conversion. Match the initializer, Compose file and password file owners from the same bundle. External PostgreSQL deployments retain their administrator-managed server and roles.

## Backups and recovery

- Target RPO 24 hours, RTO two hours for the reference installation. Operator schedules daily `pg_dump -Fc` with a dedicated backup principal and compatible client. Include all application schemas, grants and migration records. Keep role provisioning metadata separately. Check exit status and `pg_restore --list`, encrypt before off-host storage, retain 7 daily and 4 weekly. Separately escrow versioned keys, configuration, custom YAML and release digests. [PostgreSQL dump and restore](https://www.postgresql.org/docs/17/backup-dump.html)
- Quarterly and before risky upgrades restore to a new isolated DB. Recreate roles first, use `pg_restore --exit-on-error` against the empty target, verify owners, counts, constraints and migration checksums. Start matching images with DELIVERY_PAUSED=true, no collector egress and restored keyring. Test local recovery, decryption with a test channel, historical reports and grant boundaries. Discard disposable queue state only using supported library procedures. Reconcile uncertain deliveries before enabling. Record elapsed time, data loss window and evidence.
- Upgrade one supported release edge at a time. Review change notes, check disk, verify new pair, pause sends, drain work, stop app and collector, take a final backup, save previous manifest and run migration once. Start both images, verify readiness, known incident and channel test, then unpause. Do not mix majors or run two live collectors during cutover.
- If failure occurs before incompatible DDL, use previous compatible digest pair. Otherwise restore the pre-upgrade snapshot to a fresh volume with matching keys and old images. Keep failed volume for diagnosis and prevent double sends. Explain potential loss of post-snapshot updates. Never use down -v for rollback. PostgreSQL major upgrades require separate tested dump/restore or pg_upgrade maintenance.

## Run the development foundation

Use Node 24.24.0, Docker and Compose from the repository root. The development command provisions generated local secrets, builds the watch images, runs owner migrations and starts the app and collector. Open [localhost](http://localhost:8080).

```sh
node packages/db/src/develop.mjs up --build --detach
node packages/db/src/develop.mjs exec app node apps/app/src/cli/host.mjs setup-token
```

Make edits under either service's `src/` directory. Each Node watcher restarts its own service. For a schema or dependency change, rebuild the development image and run Compose again. `STATUSROOK_DEV_PORT` changes the loopback port and configured browser origin together. Open the hostname `localhost` for local exact-origin checks. The only published port is the app on loopback. Keep the generated development files in ignored `secrets/development/` and preserve them with the development volume. Use `node packages/db/src/develop.mjs down` to stop. The basic command preserves the local database.

An operator can issue an administrator password reset from the host without SMTP. Run the reset command with the administrator UUID. If the app is inaccessible, use the local database console to list enabled administrators before selecting the account.

```sh
node packages/db/src/develop.mjs exec postgres psql -U postgres -d statusrook -c 'SELECT u.id, u.email FROM auth."user" u JOIN app.principal p ON p.user_id = u.id WHERE p.enabled AND p.role = $$admin$$'
```

Paste the returned token into **Set or reset a passphrase**. Tokens expire after 15 minutes. Use an interactive terminal and keep the value out of logs and URLs.

```sh
node packages/db/src/develop.mjs exec app node apps/app/src/cli/host.mjs reset-admin ADMIN_UUID
```

The browser supports setup, sign-in, provider selection, monitoring scopes, incidents, reports, notifications and administration. Polling begins after a monitor is enabled. Development uses loopback HTTP. For LAN testing, use the bundled deployment behind an HTTPS proxy bound to the desired interfaces, set PUBLIC_URL to its exact reachable origin and keep PostgreSQL unpublished. A locally issued certificate needs explicit browser trust. Do not expose the development HTTP port on the LAN.

### Rehearse the restore offline

From a source checkout with Node 24 and Docker Compose, run `node tests/integration/restore.mjs`. The drill builds the integration harness, then uses a private network and disposable PostgreSQL 17 storage. It creates a disabled synthetic channel, dumps with a separate read principal, encrypts the archive using AES-256-GCM and destroys the source cluster. A new cluster receives the original role grants and an authenticated restore in one transaction. Both the process and database pause delivery during verification. No collector or delivery worker runs.

The timer starts before provisioning the replacement cluster and stops after verification. A local run on 2026-12-16 took 2.59 seconds. All 10 migration checksums matched, with one settings row and one channel before and after. Channel decryption succeeded, a modified archive failed authentication, the collector could not read channel secrets and the app could not delete migration records. No writes occurred after the snapshot.

The fixture buffers up to 32 MiB in memory and deletes its temporary key and archive directories. For production use the separate off-host storage and key escrow procedure above. Measure recovery time and data loss again at installation scale.

## External PostgreSQL 17

Use the standalone `docker-compose-external.yml` from the same verified candidate as your images. Use it by itself. Combining it with the bundled file would also start a local database. The external server must be reachable by its certificate DNS name from the containers. Use a dedicated database with direct, session-capable connections and restrict ingress to your hosts.

1. Have the database administrator provision three separate login roles following [the bundled grants](../../init-roles.sql). Give only `statusrook_owner` database CREATE for migrations. Retain the names `statusrook_app` and `statusrook_collector` for the runtime grants. Keep database administrator credentials off the deployment host.
2. Set the verified image digests and HTTPS origin in `.env`. Prepare the same `signing` and `keyring` files as the bundled deployment. Keep them across upgrades and restores. Place the issuing certificate chain in `secrets/production/db-ca.pem`. Restrict this directory to the installer and grant the image user (65532) read access to its mounted files.
3. Store one connection URL each in `secrets/production/owner`, `app` and `collector`. Substitute the matching login, percent-encoded password, DNS name and database. Keep the TLS query exactly as shown. The CA path is inside the container.

```text
postgresql://statusrook_app:PASSWORD@db.example.org:5432/statusrook?sslmode=verify-full&sslrootcert=/run/secrets/db_ca
```

4. Back up the database before upgrading. Start the deployment and check the migration exit code and both health checks.

```sh
docker compose --env-file .env -f docker-compose-external.yml config --quiet
docker compose --env-file .env -f docker-compose-external.yml up -d --wait
docker compose --env-file .env -f docker-compose-external.yml ps -a
```

Terminate HTTPS at the reverse proxy. Forward the original Origin, Cookie and Last-Event-ID. Disable buffering and caching for `/api/v1/events`. Do not use client-supplied forwarding headers for identity or authorization. Reconnect interrupted streams with the last received ID and refresh the snapshot on a reset event.
