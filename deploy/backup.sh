#!/bin/bash
# The copy of every night (setup.sh): whole on Sunday, on other days only what changed since then.
#   deploy/backup.sh [file with the settings]
set -euo pipefail
cd "$(dirname "$0")"
SETTINGS=${1:-/etc/kantora/server.env}
RELEASE=$(cat "${STATE_FILE:-/etc/kantora/release}")
export RELEASE
TYPE=diff
[ "$(date -u +%u)" != 7 ] || TYPE=full
docker compose --env-file "$SETTINGS" -f compose.yml exec -T -u postgres postgres \
  pgbackrest --stanza=kantora --type=$TYPE backup
echo "Copy made: $TYPE."
