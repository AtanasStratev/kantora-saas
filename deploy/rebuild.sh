#!/bin/bash
# The real database again from the copies (docs/runbooks/restore.md): on a new, empty server or in
# place of a damaged one. What is there now is kept aside, in the volume `before`.
#   deploy/rebuild.sh latest|'2027-01-15 10:42:00+02' [file with the settings]
#   REPO=2       from the copies in the other region
#   RELEASE=…    the version, on a server that has none yet (its images are loaded: ship.sh)
set -euo pipefail
cd "$(dirname "$0")"
. ./stanza.sh
export TARGET=${1:?latest, or time with its zone} REPO=${REPO:-1}
SETTINGS=${2:-/etc/kantora/server.env}
STATE=${STATE_FILE:-/etc/kantora/release}
RELEASE=${RELEASE:-$(cat "$STATE")}
export RELEASE
dc() { docker compose --env-file "$SETTINGS" -f compose.yml ${COMPOSE_EXTRA:+-f "$COMPOSE_EXTRA"} "$@"; }
backrest() { dc exec -T -u postgres postgres pgbackrest --stanza=kantora "$@"; }

dc run --rm -T secrets
dc stop web panel worker postgres 2> /dev/null || true
dc run --rm -T rebuild
dc up -d --wait postgres
echo 'The changes after the copy are being applied.'
until [ "$(dc exec -T -u postgres postgres psql -d kantora -XAtc 'SELECT pg_is_in_recovery()' 2> /dev/null)" = f ]; do
  [ -n "$(dc ps -q --status running postgres)" ] || { dc logs --tail 20 postgres; echo 'The database stopped.'; exit 1; }
  sleep 2
done
# From here on the history is a new one: the copies on this server begin with a whole one.
stanza_create || echo 'One of the places for copies does not answer.'
backrest --repo=1 --type=full backup
dc run --rm -T tools
dc up -d --wait --wait-timeout 120 --remove-orphans
mkdir -p "$(dirname "$STATE")"
echo "$RELEASE" > "$STATE"
dc exec -T -u postgres postgres psql -d kantora -XAtc "SELECT 'Offices: ' || (SELECT count(*) FROM app.office) || ', last change: ' || coalesce((SELECT max(at)::text FROM app.audit_log), '-') || ', to be deleted again tonight: ' || (SELECT count(*) FROM app.offices_to_purge())"
echo "Version $RELEASE works with the database as of: $TARGET."
