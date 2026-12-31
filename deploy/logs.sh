#!/bin/bash
# Sends the log of the last hour to the storage in another region (ADR-0077). What was not sent
# goes with the next one: the mark moves only after success.
#   deploy/logs.sh [file with the settings]
set -euo pipefail
cd "$(dirname "$0")"
SETTINGS=${1:-/etc/kantora/server.env}
STATE=${WATCH_STATE:-/var/lib/kantora}
RELEASE=$(cat "${STATE_FILE:-/etc/kantora/release}")
export RELEASE
dc() { docker compose --env-file "$SETTINGS" -f compose.yml ${COMPOSE_EXTRA:+-f "$COMPOSE_EXTRA"} "$@"; }
mkdir -p "$STATE"
UNTIL=$(date -u +%Y-%m-%dT%H:%M:%SZ)
SINCE=$(cat "$STATE/log-sent" 2> /dev/null || date -u -d '1 hour ago' +%Y-%m-%dT%H:%M:%SZ)
FILE=$(mktemp)
trap 'rm -f "$FILE"' EXIT
dc logs --no-color --timestamps --since "$SINCE" --until "$UNTIL" proxy web panel worker postgres | gzip > "$FILE"
dc run --rm -T offsite deploy/offsite-log.mjs "log/${UNTIL:0:10}/${UNTIL:11:2}${UNTIL:14:2}${UNTIL:17:2}.log.gz" < "$FILE"
echo "$UNTIL" > "$STATE/log-sent"
