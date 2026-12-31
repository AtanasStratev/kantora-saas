#!/bin/bash
# Brings up a copy of the database as it was at a minute, beside the real one and without touching
# it (docs/runbooks/restore.md).
#   deploy/restore.sh '2027-01-15 10:42:00+02' [file with the settings]
#   REPO=2   from the copies in the other region, when those on the server are gone
set -euo pipefail
cd "$(dirname "$0")"
export TARGET=${1:?time with its zone} REPO=${REPO:-}
SETTINGS=${2:-/etc/kantora/server.env}
RELEASE=$(cat "${STATE_FILE:-/etc/kantora/release}")
export RELEASE
dc() { docker compose --env-file "$SETTINGS" -f compose.yml --profile tools "$@"; }
dc rm -sf restored
VOLUME="$(dc config --format json | grep -o '"name": "[^"]*_restored"' | head -1 | cut -d'"' -f4)"
[ -z "$(docker volume ls -q --filter "name=^${VOLUME}$")" ] || docker volume rm "$VOLUME" > /dev/null
dc up -d --wait restored
echo "The copy as of $TARGET is in the container \"restored\"."
