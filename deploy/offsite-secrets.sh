#!/bin/bash
# The storage of the other region, only for the two programs that write there (offsite.sh).
set -euo pipefail
umask 077
S=/secrets
for v in ENDPOINT REGION BUCKET KEY SECRET; do read -r "$v"; done
TEST_CA=$S/ca/storage-ca.crt # Only in the rehearsal: a storage with a certificate of its own.
{
  echo '[global]'
  echo 'repo2-type=s3'
  echo 'repo2-path=/db'
  echo "repo2-s3-endpoint=${ENDPOINT%%:*}"
  [ "$ENDPOINT" = "${ENDPOINT%%:*}" ] || echo "repo2-storage-port=${ENDPOINT#*:}"
  echo "repo2-s3-region=$REGION"
  echo "repo2-s3-bucket=$BUCKET"
  echo 'repo2-s3-uri-style=path'
  echo "repo2-s3-key=$KEY"
  echo "repo2-s3-key-secret=$SECRET"
  echo 'repo2-cipher-type=aes-256-cbc'
  echo "repo2-cipher-pass=$(cat $S/ca/backup_key)"
  # Four weeks here and one more as an older version in the bucket: five in all, like repo1.
  echo 'repo2-retention-full=4'
  echo 'repo2-retention-full-type=count'
  [ ! -s "$TEST_CA" ] || echo 'repo2-storage-ca-file=/run/kantora/storage-ca.crt'
} > $S/postgres/pgbackrest.d/repo2.conf.new
if [ -s "$TEST_CA" ]; then
  cp "$TEST_CA" $S/postgres/storage-ca.crt
  cp "$TEST_CA" $S/offsite/S3_CA
fi
mv $S/postgres/pgbackrest.d/repo2.conf.new $S/postgres/pgbackrest.d/repo2.conf
for v in ENDPOINT REGION BUCKET KEY SECRET; do printf '%s' "${!v}" > "$S/offsite/S3_$v"; done
chown -R postgres:postgres $S/postgres
chown -R 1000:1000 $S/offsite
