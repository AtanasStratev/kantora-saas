#!/bin/bash
# The copy of every night (setup.sh): whole on Sunday, on other days only what changed since then.
# On the server and, when it is set up (offsite.sh), in the other region; one does not stop the other.
#   deploy/backup.sh [file with the settings]
set -uo pipefail
cd "$(dirname "$0")"
SETTINGS=${1:-/etc/kantora/server.env}
RELEASE=$(cat "${STATE_FILE:-/etc/kantora/release}") || exit 1
export RELEASE
inside() { docker compose --env-file "$SETTINGS" -f compose.yml exec -T -u postgres postgres "$@"; }
TYPE=diff
[ "$(date -u +%u)" != 7 ] || TYPE=full
REPOS=1
! inside test -s /run/kantora/pgbackrest.d/repo2.conf || REPOS='1 2'
FAILED=0
for repo in $REPOS; do
  if inside pgbackrest --stanza=kantora --repo="$repo" --type=$TYPE backup; then
    echo "Copy $repo made: $TYPE."
  else
    echo "Copy $repo FAILED."
    FAILED=1
  fi
done
exit $FAILED
