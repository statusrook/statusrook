#!/bin/sh
set -eu
PGPASSWORD=$(cat /run/secrets/postgres_password)
SR_OWNER_PASSWORD=$(cat /run/secrets/owner_password)
SR_APP_PASSWORD=$(cat /run/secrets/app_password)
SR_COLLECTOR_PASSWORD=$(cat /run/secrets/collector_password)
export PGPASSWORD SR_OWNER_PASSWORD SR_APP_PASSWORD SR_COLLECTOR_PASSWORD
exec psql -X --no-password --quiet --set ON_ERROR_STOP=1 -h postgres -U postgres -d statusrook <<'SQL'
\getenv owner SR_OWNER_PASSWORD
\getenv app SR_APP_PASSWORD
\getenv collector SR_COLLECTOR_PASSWORD
SELECT format('CREATE ROLE statusrook_owner LOGIN PASSWORD %L', :'owner')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='statusrook_owner') \gexec
SELECT format('CREATE ROLE statusrook_app LOGIN PASSWORD %L', :'app')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='statusrook_app') \gexec
SELECT format('CREATE ROLE statusrook_collector LOGIN PASSWORD %L', :'collector')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='statusrook_collector') \gexec
REVOKE CREATE, TEMPORARY ON DATABASE statusrook FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CREATE ON DATABASE statusrook TO statusrook_owner;
SQL
