-- Synthetic credentials confined to the disposable test network.
CREATE ROLE statusrook_owner LOGIN PASSWORD 'fixture-only';
CREATE ROLE statusrook_app LOGIN PASSWORD 'fixture-only';
CREATE ROLE statusrook_collector LOGIN PASSWORD 'fixture-only';
REVOKE CREATE, TEMPORARY ON DATABASE statusrook FROM PUBLIC;
REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT CREATE ON DATABASE statusrook TO statusrook_owner;

CREATE DATABASE statusrook_web OWNER statusrook_owner;
REVOKE CREATE, TEMPORARY ON DATABASE statusrook_web FROM PUBLIC;

CREATE DATABASE statusrook_upgrade OWNER statusrook_owner;
REVOKE CREATE, TEMPORARY ON DATABASE statusrook_upgrade FROM PUBLIC;

CREATE DATABASE statusrook_poll OWNER statusrook_owner;
REVOKE CREATE, TEMPORARY ON DATABASE statusrook_poll FROM PUBLIC;

CREATE DATABASE statusrook_facts OWNER statusrook_owner;
REVOKE CREATE, TEMPORARY ON DATABASE statusrook_facts FROM PUBLIC;

CREATE DATABASE statusrook_alerts OWNER statusrook_owner;
REVOKE CREATE, TEMPORARY ON DATABASE statusrook_alerts FROM PUBLIC;

CREATE DATABASE statusrook_pilot OWNER statusrook_owner;
REVOKE CREATE, TEMPORARY ON DATABASE statusrook_pilot FROM PUBLIC;

CREATE DATABASE statusrook_oidc OWNER statusrook_owner;
REVOKE CREATE, TEMPORARY ON DATABASE statusrook_oidc FROM PUBLIC;

CREATE DATABASE statusrook_limits OWNER statusrook_owner;
REVOKE CREATE, TEMPORARY ON DATABASE statusrook_limits FROM PUBLIC;
