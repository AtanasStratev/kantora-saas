#!/bin/bash
# Puts a version on the server (docs/runbooks/server.md). Its images are already loaded.
#   deploy/release.sh <version> [file with the settings]
# Before the change: a copy of the database. If the new version does not start healthy, the
# previous one comes back; the migrations stay, so each must also work with the version before it.
set -euo pipefail
cd "$(dirname "$0")"
. ./stanza.sh
VERSION=${1:?version}
SETTINGS=${2:-/etc/kantora/server.env}
STATE=${STATE_FILE:-/etc/kantora/release}
PREVIOUS=$(cat "$STATE" 2>/dev/null || true)
# On the server each version keeps its own files (ship.sh), so the previous one returns whole.
dc() {
  local version=$1 files=compose.yml
  shift
  [ ! -f "../$version/compose.yml" ] || files="../$version/compose.yml"
  RELEASE=$version docker compose --env-file "$SETTINGS" -f "$files" ${COMPOSE_EXTRA:+-f "$COMPOSE_EXTRA"} "$@"
}
backrest() { dc "$VERSION" exec -T -u postgres postgres pgbackrest --stanza=kantora "$@"; }

for image in web worker tools postgres; do
  docker image inspect "kantora/$image:$VERSION" > /dev/null || { echo "Missing image: $image"; exit 1; }
done

dc "$VERSION" run --rm -T secrets
# While the database is changed, only it runs: the old program must not meet a half-done change.
if [ -n "$PREVIOUS" ]; then
  dc "$PREVIOUS" stop web panel worker
  # Their log goes with them: what the other region does not have yet is sent now (ADR-0077).
  bash logs.sh "$SETTINGS" || echo 'The log was not sent to the other region.'
fi
# The copy is only the one on this server: a region that does not answer must not stop a version.
copy() {
  dc "$VERSION" up -d --wait postgres || return 1
  [ -n "$PREVIOUS" ] || stanza_create || return 1
  backrest --repo=1 --type=$([ -z "$PREVIOUS" ] && echo full || echo incr) backup
}
start() { dc "$1" up -d --wait --wait-timeout 120 --remove-orphans; }
if copy && dc "$VERSION" run --rm -T tools && start "$VERSION"; then
  echo "$VERSION" > "$STATE"
  echo "Version $VERSION works."
else
  echo "Version $VERSION did not start."
  if [ -n "$PREVIOUS" ]; then
    start "$PREVIOUS" && echo "Version $PREVIOUS is back."
  fi
  exit 1
fi
