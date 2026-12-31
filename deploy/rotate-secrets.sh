#!/bin/bash
# Makes a new secret beside the old one (new-key.sh). Runs in the image of the database, before
# secrets.sh, which gives each program its part.
set -euo pipefail
umask 077
C=/secrets/ca
key() { openssl rand -base64 32; }
case ${1:?} in
  field)
    n=$(tr ',' '\n' < $C/field_keys | sed 's/^v\([0-9]*\):.*/\1/' | sort -n | tail -1)
    printf '%s,v%s:%s' "$(cat $C/field_keys)" $((n + 1)) "$(key)" > $C/field_keys.new
    mv $C/field_keys.new $C/field_keys
    printf 'v%s' $((n + 1)) > $C/field_current
    ;;
  index)
    [ ! -s $C/index_key_previous ] || { echo 'The change before this one is not finished: new-key.sh resume'; exit 1; }
    cp $C/index_key $C/index_key_previous
    printf '%s' "$(key)" > $C/index_key
    ;;
  index-done) rm -f $C/index_key_previous /secrets/rekey/FIELD_INDEX_KEY_PREVIOUS ;;
  login)
    # The first one signs; the rest only read what was written with them (the codes of the phones).
    old=$(cat $C/auth_secrets 2> /dev/null || true)
    n=$(tr ',' '\n' <<< "$old" | sed 's/:.*//' | sort -n | tail -1)
    printf '%s:%s%s' $((${n:-0} + 1)) "$(key)" "${old:+,$old}" > $C/auth_secrets.new
    mv $C/auth_secrets.new $C/auth_secrets
    ;;
  database) rm -f $C/{owner,app,auth,worker,panel,superuser}.password ;;
  *) echo "Unknown: $1"; exit 1 ;;
esac
