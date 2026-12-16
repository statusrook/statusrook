-- Fresh cluster only. Passwords are read locally by psql.
\set owner `cat /run/secrets/owner_password`
\set app `cat /run/secrets/app_password`
\set collector `cat /run/secrets/collector_password`
SELECT format('CREATE ROLE statusrook_owner LOGIN PASSWORD %L', :'owner')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='statusrook_owner') \gexec
SELECT format('CREATE ROLE statusrook_app LOGIN PASSWORD %L', :'app')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='statusrook_app') \gexec
SELECT format('CREATE ROLE statusrook_collector LOGIN PASSWORD %L', :'collector')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname='statusrook_collector') \gexec
REVOKE CREATE, TEMPORARY ON DATABASE statusrook FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CREATE ON DATABASE statusrook TO statusrook_owner;
