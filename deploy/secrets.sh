#!/bin/bash
# Makes the secrets of a new server, each only in the volume of the program that needs it. What is
# already there stays: running it again changes nothing. Runs in the image of the database.
set -euo pipefail
umask 077
S=/secrets
once() { [ -s "$1" ] || printf '%s' "$2" > "$1"; }
hex() { openssl rand -hex 32; }
key() { openssl rand -base64 32; }

if [ ! -s $S/ca/ca.key ]; then
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -days 3650 \
    -subj '/CN=Kantora internal CA' -keyout $S/ca/ca.key -out $S/ca/ca.crt 2>/dev/null
fi
if [ ! -s $S/postgres/server.key ]; then
  openssl req -new -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -subj '/CN=postgres' \
    -keyout $S/postgres/server.key -out /tmp/server.csr 2>/dev/null
  openssl x509 -req -in /tmp/server.csr -CA $S/ca/ca.crt -CAkey $S/ca/ca.key -CAcreateserial \
    -days 3650 -extfile <(echo 'subjectAltName=DNS:postgres') -out $S/postgres/server.crt 2>/dev/null
fi
for who in owner app auth worker panel; do once $S/ca/$who.password "$(hex)"; done
once $S/ca/superuser.password "$(hex)"
once $S/ca/auth_secret "$(key)"
once $S/ca/field_keys "v1:$(key)"
once $S/ca/field_current v1
once $S/ca/index_key "$(key)"
once $S/ca/backup_key "$(key)"

url() { printf 'postgres://kantora_%s:%s@postgres:5432/kantora?sslmode=verify-full&sslrootcert=/run/kantora/ca.crt' "$1" "$(cat $S/ca/$1.password)"; }
cp $S/ca/superuser.password $S/postgres/superuser_password
cp $S/ca/owner.password $S/postgres/owner_password
for v in web panel; do
  url app > $S/$v/APP_DATABASE_URL
  url auth > $S/$v/AUTH_DATABASE_URL
  cp $S/ca/auth_secret $S/$v/BETTER_AUTH_SECRET
  # After a change (new-key.sh); the library reads the old codes with the secret from before.
  [ ! -s $S/ca/auth_secrets ] || cp $S/ca/auth_secrets $S/$v/BETTER_AUTH_SECRETS
  cp $S/ca/field_keys $S/$v/FIELD_ENCRYPTION_KEYS
  cp $S/ca/field_current $S/$v/FIELD_ENCRYPTION_CURRENT
  cp $S/ca/index_key $S/$v/FIELD_INDEX_KEY
  # The mailbox of the trial server, until there is a real one (docs/runbooks/server.md).
  once $S/$v/SMTP_URL 'smtp://mail:1025'
done
url panel > $S/panel/PANEL_DATABASE_URL
url worker > $S/worker/WORKER_DATABASE_URL
url owner > $S/tools/DATABASE_URL
# Only this one, for minutes a year, has both the keys and the whole database.
url owner > $S/rekey/DATABASE_URL
cp $S/ca/field_keys $S/rekey/FIELD_ENCRYPTION_KEYS
cp $S/ca/field_current $S/rekey/FIELD_ENCRYPTION_CURRENT
cp $S/ca/index_key $S/rekey/FIELD_INDEX_KEY
[ ! -s $S/ca/index_key_previous ] || cp $S/ca/index_key_previous $S/rekey/FIELD_INDEX_KEY_PREVIOUS
for who in app auth worker panel; do cp $S/ca/$who.password "$S/tools/${who^^}_PASSWORD"; done

mkdir -p $S/postgres/pgbackrest.d
if [ ! -s $S/postgres/pgbackrest.d/repo.conf ]; then
  {
    echo '[global]'
    echo 'repo1-cipher-type=aes-256-cbc'
    echo "repo1-cipher-pass=$(cat $S/ca/backup_key)"
    echo 'repo1-path=/var/lib/pgbackrest'
  } > $S/postgres/pgbackrest.d/repo.conf
fi

for v in web panel worker tools rekey; do cp $S/ca/ca.crt $S/$v/; chown -R 1000:1000 $S/$v; done
chown -R postgres:postgres $S/postgres
echo 'Secrets are ready.'
