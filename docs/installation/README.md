# Docker deployment and operator procedures

> Design specification for a future release. Implementation is tracked in the [project milestones](https://github.com/statusrook/statusrook/milestones).

Design contract for future Compose files. Commands below describe the intended release interface. They will become runnable when the images, manifests and CLI exist.

The target release will let operators download the public Compose bundle and pull both public Docker Hub images without a project account or subscription. Document [Docker Hub pull limits](https://docs.docker.com/docker-hub/usage/pulls/) and local caching or offline import for repeated installations. The complete application can also be built from the public repository without any website source, credentials or proprietary build step.

## Deployment files

|Concern|docker-compose.yml|docker-compose-dev.yml|
|---|---|---|
|Images|Pull statusrook/app and statusrook/collector by signed release digest, official pinned PostgreSQL 17. No build sections.|Separate local app and collector build targets with dependency cache and pinned dev Node. Same DB major.|
|Configuration|Use explicit --env-file .env for interpolation. Inject only allowlisted per-service keys and mounted secrets.|Same names with separate project, local volumes, mock endpoints and explicit loopback-only development mode. Never copy production secrets.|
|Services|app, collector, postgres, one-shot migrate using app image. External DB mode omits postgres.|Add hot reload via Vite HMR and TypeScript watch processes, bind source dirs and keep container node_modules in named volumes.|
|Networking|Private DB network shared by dependants, outbound network for app and collector. DNS by service name. No public DB or collector port.|Loopback app and HMR ports. Proxy /api and SSE through Vite to preserve origin. Optional debug DB binding on loopback only.|
|Persistence|Named PG17 volume at /var/lib/postgresql/data, local secrets and optional read-only custom catalog. No app state in writable image layers.|Distinct volumes. Document explicit dev-only reset and data loss warning.|
|Health|DB pg_isready, migration exit 0, app /api/v1/live and /api/v1/ready, collector local heartbeat probe.|Same readiness semantics, watchers report failed compilation.|
|Proxy|Default 127.0.0.1:8080 to app 8080, TLS via operator proxy, exact trusted addresses. Container proxy can join a named ingress network instead.|Document localhost origin, HMR websocket and session-cookie exception. Never allow dev profile on shared network.|

Both files must contain inline comments covering external DB, networks, proxy/SSE, bindings, volumes and backup paths, environment precedence, supported version and digest selection. Validate resolved configs in CI without disclosing values. Use [Compose dependencies](https://docs.docker.com/compose/how-tos/startup-order/) and [official PostgreSQL image behavior](https://hub.docker.com/_/postgres). Keep PG17 path version-specific.

## Configuration contract

|Input in .env or secret path|Default and validation|
|---|---|
|APP_IMAGE, COLLECTOR_IMAGE, POSTGRES_IMAGE|Release-generated full references including sha256 digests. Both StatusRook images must be from one manifest. No floating production upgrade.|
|COMPOSE_PROFILES, DB_HOST, DB_PORT, DB_NAME|bundled, postgres, 5432, statusrook. For external mode unset bundled profile, set DNS name and verified TLS.|
|DB_SSLMODE, DB_CA_FILE|Local isolated network mode documented explicitly. External requires verify-full plus trusted CA. Reject insecure downgrade.|
|APP_DB_URL_FILE, COLLECTOR_DB_URL_FILE, MIGRATION_DB_URL_FILE|Distinct secrets, mounted individually. Initial DBA password file only for database initialization. Never inject all of .env into services.|
|PUBLIC_URL, BIND_ADDRESS, APP_PORT, TRUSTED_PROXIES|Require canonical https origin or localhost setup mode. Loopback and 8080, empty proxy trust by default. Reject wildcard trust.|
|AUTH_SECRET_FILE, KEYRING_FILE|Independent random ≥32-byte secrets mounted only to app. Fail readiness if missing.|
|OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_SECRET_FILE|All absent by default. Require complete set and approved endpoint policy.|
|POLL_FLOOR_SECONDS, POLL_CONCURRENCY, CUSTOM_PROVIDER_DIR|60, 8, absent. Reject below provider limits. Local directory requires separate explicit host policy.|
|LOG_LEVEL, DELIVERY_PAUSED, TZ|info, false, UTC. Host pause always wins over UI during recovery. Display timezone is an app setting.|

Use .env.example with explanatory comments and no working credentials. Init command generates protected files with mode 0600 in a 0700 directory for an appropriate host UID. Verify non-root container readability without world-readable mounts. Provide a documented manual alternative. Exclude files from source, image contexts, diagnostics and backups stored with the DB.

## Fresh installation

1. Check supported Docker Engine with Compose v2, architecture, memory/disk, DNS, clock and chosen HTTPS origin. Download release bundle. Verify signed manifest, source revision, app/collector digests and architecture before running. Offline transfers can import matching images with the checksums and local documentation.
2. Run the documented one-shot init from the verified app image with only a new configuration directory mounted. It writes .env defaults and random role passwords and key files without a Docker socket. Set public URL and proxy. Validate with `docker compose --env-file .env config --quiet`.
3. Bundled DB initialization creates dedicated logins through a reviewed first-boot script mounted only in postgres. Grant no runtime owner rights. Initialization runs only on a fresh volume. External DBA prepares matching roles and database from a documented grant script. Disable the bundled profile. Migrator uses a bounded readiness loop for both modes, avoiding a hard dependency on a missing postgres service.
4. Run `docker compose --env-file .env pull` and `docker compose --env-file .env up -d`. Migration holds a DB advisory lock and exits successfully before runtime services via service_completed_successfully. On failure inspect redacted logs, fix configuration and retry the one-shot operation. Never drop data automatically.
5. Run `docker compose exec app statusrook setup-token` in a trusted console. Visit setup over the configured origin or a loopback tunnel, claim, choose services and send a test. Verify dashboard, health, normal heartbeat and backup. For local development use `docker compose --env-file .env -f docker-compose-dev.yml up --build`.

Set proxy read timeout ≥75 seconds, disable SSE buffering/caching and preserve Last-Event-ID. Health probes every 15 seconds with 5-second timeout, startup grace 60 seconds and three failures. Liveness checks process responsiveness. Readiness checks DB access, migration version and required secrets. Collector heartbeat every 15 seconds, overdue at 60 seconds. App remains ready during provider failures. A Docker unhealthy flag alone does not repair a wedged process. Document restart policy unless-stopped, bounded startup retries and clear operator alerts.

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

The development browser currently supports account setup, sign-in, basic status, settings and user management. Provider polling and a production Compose deployment are separate milestone work.
