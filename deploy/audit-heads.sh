#!/bin/bash
# Compares the audit log with what the log of the server said about it on earlier nights (ADR-0077).
# Someone with the whole database could write the audit log anew together with its checks; the lines
# `audit.head` are in another region, where they could not reach.
#   gunzip -c <the files from there> | deploy/audit-heads.sh [file with the settings]
set -euo pipefail
cd "$(dirname "$0")"
SETTINGS=${1:-/etc/kantora/server.env}
RELEASE=$(cat "${STATE_FILE:-/etc/kantora/release}")
export RELEASE
SAID=$({
  echo 'CREATE TEMP TABLE said (line text);'
  echo 'COPY said FROM STDIN;'
  grep -o '{"at":.*"event":"audit\.head".*}' | tr -d '\r\\' || true
  echo '\.'
  cat << 'SQL'
CREATE TEMP TABLE head AS
  SELECT DISTINCT ON (office, row, hash) *, s.hash = h.now AS same,
    EXISTS (SELECT 1 FROM app.purged_office p WHERE p.office_id = s.office) AS purged
  FROM (SELECT j->>'at' AS at, (j->>'officeId')::uuid AS office, (j->>'headId')::bigint AS row, j->>'hash' AS hash
        FROM (SELECT line::jsonb AS j FROM said WHERE line IS JSON) l) s
  LEFT JOIN LATERAL (SELECT encode(a.hash, 'hex') AS now FROM app.audit_log a
                     WHERE a.id = s.row AND a.office_id IS NOT DISTINCT FROM s.office) h ON true
  ORDER BY office, row, hash, at;
SELECT at || '  office ' || coalesce(office::text, '-') || '  row ' || row || CASE WHEN now IS NULL THEN ': missing' ELSE ': changed' END
  FROM head WHERE same IS NOT TRUE AND NOT purged ORDER BY at;
SELECT 'Compared ' || count(*) || ', of deleted offices ' || count(*) FILTER (WHERE purged AND same IS NOT TRUE)
  || ', do not agree ' || count(*) FILTER (WHERE same IS NOT TRUE AND NOT purged) || '.' FROM head;
SQL
} | docker compose --env-file "$SETTINGS" -f compose.yml exec -T -u postgres postgres psql -d kantora -XqAt -v ON_ERROR_STOP=1)
echo "$SAID"
grep -q '^Compared [1-9][0-9]*,.*do not agree 0\.$' <<< "$SAID"
