#!/bin/bash
# Looks at the server every five minutes and reports to a service outside it, which writes to us when
# a check fails, and also when nothing comes: then the whole server is down (ADR-0077).
#   deploy/watch.sh [file with the settings]
# ALERT_URL (watch.env) is the address without the name of the check. Without it the result is only printed.
set -uo pipefail
cd "$(dirname "$0")"
SETTINGS=${1:-/etc/kantora/server.env}
STATE=${WATCH_STATE:-/var/lib/kantora}
WATCH_ENV=${WATCH_ENV:-/etc/kantora/watch.env}
RELEASE=$(cat "${STATE_FILE:-/etc/kantora/release}") || exit 1
export RELEASE
set -a
. "$SETTINGS"
[ ! -f "$WATCH_ENV" ] || . "$WATCH_ENV"
set +a
dc() { docker compose --env-file "$SETTINGS" -f compose.yml ${COMPOSE_EXTRA:+-f "$COMPOSE_EXTRA"} "$@" 2> /dev/null; }

# Status and days left of the certificate, asked by the public name.
ask() {
  local host=$1 port=${PORT_SUFFIX#:} code end days
  port=${port:-443}
  code=$(curl ${WATCH_CURL:-} -s -m 10 -o /dev/null -w '%{http_code}' "https://$host:$port/health")
  days=-
  if [ -n "${CERT_RESOLVER:-}" ]; then
    end=$(openssl s_client -connect "$host:$port" -servername "$host" < /dev/null 2> /dev/null | openssl x509 -noout -enddate 2> /dev/null | cut -d= -f2)
    [ -n "$end" ] && days=$((($(date -d "$end" +%s) - $(date +%s)) / 86400)) || days='?'
  fi
  echo "$code $days"
}
collect() {
  echo @disk; df --output=pcent "${WATCH_DISK:-/var/lib/docker}" | tail -1 | tr -dc 0-9; echo
  echo @versions; ls -1 /opt/kantora/releases 2> /dev/null | wc -l
  echo @containers; dc ps -a --format json
  echo @site; ask "$PUBLIC_HOST"
  echo @panel; ask "$PANEL_HOST"
  echo @database; dc exec -T -u postgres postgres psql -d kantora -XAt < watch.sql
  echo @copies; dc exec -T -u postgres postgres pgbackrest --stanza=kantora --output=json info; echo
  echo @logsent; cat "$STATE/log-sent" 2> /dev/null
  # The word by itself first: an hour without a line is not the same as a log that cannot be read.
  dc logs --no-color --since 1h web panel worker > "$TMP" && echo @logs && cat "$TMP"
}
TMP=$(mktemp)
trap 'rm -f "$TMP"' EXIT

report() {
  local name=$1 result=$2 text=$3 to
  echo "$name $result: $text"
  [ -n "${ALERT_URL:-}" ] || return 0
  to="$ALERT_URL/$name"
  [ "$result" = ok ] || to="$to/fail"
  curl ${WATCH_CURL:-} -fsS -m 10 --retry 3 -o /dev/null --data-binary @- "$to" <<< "$text" || SENT=1
}
SENT=0
VERDICT=$(collect | dc run --rm -T --no-deps tools deploy/watch.mjs)
if [ "$(echo "$VERDICT" | grep -cE '^[a-z]+ (ok|fail) ')" -ge 5 ]; then
  while read -r name result text; do
    report "$name" "$result" "$(echo "$text" | base64 -d)"
  done <<< "$(echo "$VERDICT" | tr -d '\r' | grep -E '^[a-z]+ (ok|fail) ')"
else
  report server fail 'Самата проверка не може да се пусне.'
fi
exit $SENT
