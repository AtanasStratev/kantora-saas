#!/bin/bash
# Once, for an empty database: the owner of the schema. Its functions must pass row level security
# to check the audit log and to delete an office; it is not a superuser.
set -euo pipefail
psql -v ON_ERROR_STOP=1 -v password="$(cat /run/kantora/owner_password)" -U postgres -d postgres <<'SQL'
CREATE ROLE kantora_owner LOGIN NOSUPERUSER CREATEROLE BYPASSRLS PASSWORD :'password';
CREATE DATABASE kantora OWNER kantora_owner TEMPLATE template0 ENCODING 'UTF8';
REVOKE ALL ON DATABASE kantora FROM PUBLIC;
SQL
