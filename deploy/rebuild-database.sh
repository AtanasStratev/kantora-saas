#!/bin/bash
# Inside the container `rebuild` (rebuild.sh), as root: puts the present database aside, restores.
set -euo pipefail
DATA=/var/lib/postgresql/data
if [ -s $DATA/PG_VERSION ]; then
  need=$(du -sm $DATA | cut -f1)
  free=$(df -m --output=avail /before | tail -1)
  [ "$free" -gt $((need * 2)) ] || { echo "Not enough space: ${free} MB free, ${need} MB are the database."; exit 1; }
  aside=/before/$(date -u +%Y%m%dT%H%M%SZ)
  cp -a $DATA "$aside"
  echo "The database until now is in $aside (volume \"before\")."
fi
chown postgres:postgres $DATA
chmod 700 $DATA
WHEN=(--type=default)
[ "$TARGET" = latest ] || WHEN=(--type=time "--target=$TARGET" --target-action=promote)
exec gosu postgres pgbackrest --stanza=kantora "--repo=$REPO" "${WHEN[@]}" --link-all restore
