# Sourced by release.sh, rebuild.sh and offsite.sh, which each say what `backrest` is.
# Prepares the places for copies. pgBackRest refuses it (code 50) at the moment the database is sending
# its changes, which with two regions is often: then it waits for its turn (ADR-0078, 6).
stanza_create() {
  local code out
  for _ in $(seq 1 120); do
    code=0
    out=$(backrest stanza-create 2>&1) || code=$?
    [ "$code" = 50 ] || break
    sleep 1
  done
  [ -z "$out" ] || echo "$out"
  return "$code"
}
