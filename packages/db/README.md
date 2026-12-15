# @statusrook/db

PostgreSQL 17 migrations and runtime connection helpers. Use the database owner only for migration and deployment-level maintenance. Mount separate app and collector connection files in their respective processes.

```sh
MIGRATION_DB_URL_FILE=/path/to/owner-url pnpm --filter @statusrook/db migrate
```

The migration command serializes concurrent starts using a transaction-scoped advisory lock. Every SQL file in the ordered directory is hashed. The migrator rejects an unknown version or changed history and rolls back all pending changes if any step fails. App and collector readiness require the exact expected checksums. Repair the underlying failure and rerun. Database rollbacks use the operator's recovery procedure and a verified backup.

The grants assume `statusrook_app` and `statusrook_collector` exist, can connect and lack CREATE and owner privileges. The development provisioner prepares those roles in a local database. The owner installs the reviewed pg-boss schema and delivery queue. A runtime cannot create additional queues and carries no migration credential.

Run `bash tests/integration/run.sh` from the repository root for fresh install, concurrent migration, injected failure, upgrade, authorization, schema and identity evidence. The check runs on a disposable PostgreSQL 17 instance without a published port.
