#!/usr/bin/env bash
# The databases of the online service, created once, when PostgreSQL starts on an empty volume (docker-compose.cloud.yml).
# One user per database, so that a flaw in the backend or in Keycloak does not open the other's: each owns its database
# and cannot connect to the other one. The administrator (postgres) only works from inside this container, for the daily
# job (ops/cloud/backup.sh): it has no password, so nobody reaches it over the network.
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname postgres \
  -v service_db="$SERVICE_DB" -v service_user="$SERVICE_DB_USER" -v service_password="$SERVICE_DB_PASSWORD" \
  -v keycloak_password="$KEYCLOAK_DB_PASSWORD" -v administrator="$POSTGRES_USER" <<'SQL'
CREATE ROLE :"service_user" LOGIN PASSWORD :'service_password';
CREATE DATABASE :"service_db" OWNER :"service_user";
REVOKE ALL ON DATABASE :"service_db" FROM PUBLIC;

CREATE ROLE keycloak LOGIN PASSWORD :'keycloak_password';
CREATE DATABASE keycloak_prod OWNER keycloak;
REVOKE ALL ON DATABASE keycloak_prod FROM PUBLIC;

ALTER ROLE :"administrator" PASSWORD NULL;

-- Only an administrator can add this extension; the backend's migrations expect it (`vector` columns).
\connect :"service_db"
CREATE EXTENSION IF NOT EXISTS vector;
SQL
