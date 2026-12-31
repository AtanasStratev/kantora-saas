#!/bin/bash
# The copy of the secrets that stays with the owner of the product (docs/runbooks/keys.md): one file,
# encrypted with a password. Without it the copies of the database cannot be read.
#   deploy/secrets-copy.sh save <file> [file with the settings]
#   deploy/secrets-copy.sh load <file> [file with the settings]     only on a server without secrets
# The password is typed here (one line on the input when it is not a terminal).
set -euo pipefail
cd "$(dirname "$0")"
DO=${1:-}
FILE=${2:-}
SETTINGS=${3:-/etc/kantora/server.env}
[[ $DO =~ ^(save|load)$ && -n $FILE ]] || { sed -n '2,7p' "$0"; exit 2; }
RELEASE=${RELEASE:-$(cat "${STATE_FILE:-/etc/kantora/release}")}
export RELEASE
box() { docker compose --env-file "$SETTINGS" -f compose.yml ${COMPOSE_EXTRA:+-f "$COMPOSE_EXTRA"} run --rm -T secrets -c "set -euo pipefail; umask 077; IFS= read -r P; export P; $1"; }
SSL='-aes-256-cbc -pbkdf2 -iter 600000 -md sha256 -pass env:P'

[ ! -t 0 ] || echo 'Password for the copy (it is not shown):'
IFS= read -rs PASSWORD
if [ "$DO" = save ]; then
  [ ${#PASSWORD} -ge 16 ] || { echo 'At least 16 characters.'; exit 1; }
  if [ -t 0 ]; then
    echo 'Once more:'
    IFS= read -rs AGAIN
    [ "$PASSWORD" = "$AGAIN" ] || { echo 'They differ.'; exit 1; }
  fi
  [ ! -e "$FILE" ] || { echo 'There is already such a file.'; exit 1; }
  umask 077
  echo "$PASSWORD" | box "tar -C /secrets/ca -cz . | openssl enc -e -salt $SSL" > "$FILE"
  # A copy that nobody has opened is not a copy.
  { echo "$PASSWORD"; cat "$FILE"; } | box "mkdir /tmp/c; openssl enc -d $SSL | tar -C /tmp/c -xz; diff -r /tmp/c /secrets/ca"
  echo "The copy is made and was opened: $FILE. Take it away from the server and delete it here."
else
  [ -s "$FILE" ] || { echo 'There is no such file.'; exit 1; }
  { echo "$PASSWORD"; cat "$FILE"; } | box "
    [ ! -s /secrets/ca/backup_key ] || { echo 'This server already has secrets.'; exit 1; }
    mkdir /tmp/c; openssl enc -d $SSL | tar -C /tmp/c -xz || { echo 'Wrong password or a damaged file.'; exit 1; }
    [ -s /tmp/c/backup_key ]; cp -a /tmp/c/. /secrets/ca/" 2> /dev/null || { echo 'The secrets were not loaded: wrong password, damaged file, or the server already has secrets.'; exit 1; }
  docker compose --env-file "$SETTINGS" -f compose.yml ${COMPOSE_EXTRA:+-f "$COMPOSE_EXTRA"} run --rm -T secrets
fi
