#!/bin/bash
# Sets up the copies in another region (docs/runbooks/watch.md): asks for the storage and its key, makes
# the first copy there. The key is typed here, on the server, and is not shown.
#   ONLY_SETTINGS=1   no copy now: before rebuild.sh on a new server
#   offsite.sh [file with the settings]        five lines on the input when it is not a terminal
set -euo pipefail
cd "$(dirname "$0")"
. ./stanza.sh
SETTINGS=${1:-/etc/kantora/server.env}
RELEASE=${RELEASE:-$(cat "${STATE_FILE:-/etc/kantora/release}")}
export RELEASE
dc() { docker compose --env-file "$SETTINGS" -f compose.yml ${COMPOSE_EXTRA:+-f "$COMPOSE_EXTRA"} "$@"; }
[ ! -t 0 ] || echo 'Address (s3.nl-ams.scw.cloud), region (nl-ams), name of the bucket, access key, secret key:'
for v in ENDPOINT REGION BUCKET KEY; do read -r "$v"; done
[ ! -t 0 ] || echo '(the secret key stays hidden)'
read -rs SECRET
for v in "$ENDPOINT" "$REGION" "$BUCKET" "$KEY" "$SECRET"; do
  [[ $v =~ ^[A-Za-z0-9._:/+=-]+$ ]] || { echo 'Empty line or a character that is not allowed.'; exit 1; }
done
printf '%s\n' "$ENDPOINT" "$REGION" "$BUCKET" "$KEY" "$SECRET" | dc run --rm -T secrets /offsite-secrets.sh
[ -z "${ONLY_SETTINGS:-}" ] || { echo 'The settings are saved.'; exit 0; }
backrest() { dc exec -T -u postgres postgres pgbackrest --stanza=kantora "$@"; }
stanza_create
backrest --repo=2 --type=full backup
echo 'The copies go to the other region too.'
