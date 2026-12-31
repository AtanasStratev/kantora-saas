#!/bin/bash
# A new key (docs/runbooks/keys.md). The site stops for the time of the change.
#   deploy/new-key.sh field|index|login|database [file with the settings]
#     field     the encrypted fields: ЕГН, IBAN, wages; everything is written anew
#     index     the search by IBAN and ЕГН
#     login     the sessions: everyone signs in again, the phones stay
#     database  the passwords of the programs for the database
#   deploy/new-key.sh resume      goes on with a change that was stopped
set -Eeuo pipefail
cd "$(dirname "$0")"
KIND=${1:-}
[[ $KIND =~ ^(field|index|login|database|resume)$ ]] || { sed -n '2,9p' "$0"; exit 2; }
SETTINGS=${2:-/etc/kantora/server.env}
RELEASE=$(cat "${STATE_FILE:-/etc/kantora/release}")
export RELEASE
dc() { docker compose --env-file "$SETTINGS" -f compose.yml ${COMPOSE_EXTRA:+-f "$COMPOSE_EXTRA"} "$@"; }

trap 'echo "NOT FINISHED. The site stays stopped. After the reason is removed: new-key.sh resume"' ERR
dc stop web panel worker
if [ "$KIND" != resume ]; then
  if [ "$KIND" != login ] && ! dc exec -T -u postgres postgres pgbackrest --stanza=kantora --repo=1 --type=incr backup; then
    echo 'Nothing is changed: the copy of the database was not made.'
    dc up -d --wait web panel worker
    exit 1
  fi
  dc run --rm -T secrets /rotate-secrets.sh "$KIND"
fi
dc run --rm -T secrets
case $KIND in
  database | resume)
    # Read inside the container, so that they are not in the list of processes.
    dc exec -T -u postgres postgres bash -c 'psql -XqAt -v ON_ERROR_STOP=1 <<< "ALTER ROLE kantora_owner PASSWORD '"'"'$(cat /run/kantora/owner_password)'"'"'; ALTER ROLE postgres PASSWORD '"'"'$(cat /run/kantora/superuser_password)'"'"';"'
    dc run --rm -T tools
    ;;&
  field | index | resume)
    dc run --rm -T rekey
    dc run --rm -T secrets /rotate-secrets.sh index-done
    ;;
esac
dc up -d --wait --force-recreate web panel worker
echo "The new key ($KIND) works. Now take a new copy of the secrets: secrets-copy.sh save"
