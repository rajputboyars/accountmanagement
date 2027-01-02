#!/bin/sh
# Runs once, when the local database volume is first created.
# nexora_owner (POSTGRES_USER) owns the schema and runs migrations.
# nexora_app is what the application connects as: data read/write only, no DDL.
# No default privileges on purpose: `npm run db:migrate` applies db/ops/app-grants.sql (explicit,
# per-table least privilege) after the migrations, so a new table is closed to the app until listed.
set -e

psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" -v app_password="$NEXORA_APP_PASSWORD" <<'EOSQL'
CREATE ROLE nexora_app LOGIN PASSWORD :'app_password';
GRANT CONNECT ON DATABASE nexora TO nexora_app;
GRANT USAGE ON SCHEMA public TO nexora_app;
EOSQL
